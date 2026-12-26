import { ValidationError } from '@js/errors';

import { parseFlexSendRequestXml } from './flex-xml-parser';

const FLEX_SEND_REQUEST_URL = 'https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/SendRequest';
const FLEX_DEFAULT_GET_URL = 'https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/GetStatement';

const MAX_STATEMENT_POLL_ATTEMPTS = 5;
const STATEMENT_POLL_DELAY_MS = 2000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Fetches an IBKR Activity Flex Query XML document using the two-step Flex Web Service v3 flow:
 * 1. SendRequest(token, queryId) -> ReferenceCode + Url
 * 2. GetStatement(token, referenceCode) -> XML payload (retrying briefly if IBKR is still generating it).
 */
export async function fetchIbkrFlexStatementXml({
  flexToken,
  queryId,
}: {
  flexToken: string;
  queryId: string;
}): Promise<string> {
  const sendUrl = new URL(FLEX_SEND_REQUEST_URL);
  sendUrl.searchParams.set('t', flexToken.trim());
  sendUrl.searchParams.set('q', queryId.trim());
  sendUrl.searchParams.set('v', '3');

  const sendRes = await fetch(sendUrl.toString(), {
    method: 'GET',
    headers: { 'User-Agent': 'MoneyMatter/1.0' },
    signal: AbortSignal.timeout(30_000),
  });
  if (!sendRes.ok) {
    throw new ValidationError({
      message: `IBKR Flex Web Service SendRequest failed with HTTP ${sendRes.status}.`,
    });
  }

  const sendXml = await sendRes.text();
  const sendParsed = parseFlexSendRequestXml(sendXml);
  if (sendParsed.status !== 'Success' || !sendParsed.referenceCode) {
    const code = sendParsed.errorCode ? ` (code ${sendParsed.errorCode})` : '';
    throw new ValidationError({
      message: `IBKR Flex Web Service rejected the request${code}: ${sendParsed.errorMessage || 'Unknown error'}.`,
    });
  }

  const baseGetUrl = sendParsed.url || FLEX_DEFAULT_GET_URL;
  let getUrl: URL;
  try {
    getUrl = new URL(baseGetUrl);
  } catch {
    throw new ValidationError({
      message: 'IBKR Flex Web Service returned an invalid GetStatement URL.',
    });
  }
  const hostname = getUrl.hostname.toLowerCase();
  if (getUrl.protocol !== 'https:' || (hostname !== 'interactivebrokers.com' && !hostname.endsWith('.interactivebrokers.com'))) {
    throw new ValidationError({
      message: `IBKR Flex Web Service returned an untrusted GetStatement URL host: ${getUrl.hostname}.`,
    });
  }
  getUrl.searchParams.set('q', sendParsed.referenceCode);
  getUrl.searchParams.set('t', flexToken.trim());
  getUrl.searchParams.set('v', '3');

  for (let attempt = 1; attempt <= MAX_STATEMENT_POLL_ATTEMPTS; attempt++) {
    const getRes = await fetch(getUrl.toString(), {
      method: 'GET',
      headers: { 'User-Agent': 'MoneyMatter/1.0' },
      signal: AbortSignal.timeout(30_000),
    });
    if (!getRes.ok) {
      throw new ValidationError({
        message: `IBKR Flex Web Service GetStatement failed with HTTP ${getRes.status}.`,
      });
    }

    const body = await getRes.text();
    if (body.includes('<FlexQueryResponse') || body.includes('<FlexStatement')) {
      return body;
    }

    const errParsed = parseFlexSendRequestXml(body);
    // IBKR returns ErrorCode 1019 ("Statement generation in progress") while building large queries.
    if (errParsed.errorCode === '1019' && attempt < MAX_STATEMENT_POLL_ATTEMPTS) {
      await sleep(STATEMENT_POLL_DELAY_MS);
      continue;
    }

    const code = errParsed.errorCode ? ` (code ${errParsed.errorCode})` : '';
    throw new ValidationError({
      message: `IBKR Flex Web Service GetStatement failed${code}: ${errParsed.errorMessage || 'Statement was not returned.'}`,
    });
  }

  throw new ValidationError({
    message: 'IBKR Flex Web Service timed out waiting for statement generation.',
  });
}
