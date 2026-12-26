import { Big } from 'big.js';
import { createHash } from 'node:crypto';

export interface IbkrFlexTrade {
  externalKey: string;
  symbol: string;
  description: string | null;
  isin: string | null;
  cusip: string | null;
  conid: string | null;
  assetCategory: string;
  listingExchange: string | null;
  currency: string;
  multiplier: string | null;
  buySell: 'BUY' | 'SELL';
  quantity: string;
  tradePrice: string;
  proceeds: string;
  commission: string;
  commissionCurrency: string | null;
  netCash: string;
  isoDateTime: string;
  dateOnly: string;
  levelOfDetail: string | null;
}

export interface IbkrFlexCashTransaction {
  externalKey: string;
  type: string;
  symbol: string | null;
  description: string | null;
  isin: string | null;
  cusip: string | null;
  conid: string | null;
  currency: string;
  amount: string;
  isoDateTime: string;
  dateOnly: string;
  levelOfDetail: string | null;
}

export interface IbkrFlexOpenPosition {
  symbol: string;
  description: string | null;
  isin: string | null;
  cusip: string | null;
  assetCategory: string;
  listingExchange: string | null;
  currency: string;
  position: string;
  costBasisMoney: string | null;
  levelOfDetail: string | null;
}

export interface IbkrFlexCashReportCurrency {
  currency: string;
  endingCash: string;
}

export interface ParsedIbkrFlexStatement {
  accountId: string | null;
  fromDate: string | null;
  toDate: string | null;
  trades: IbkrFlexTrade[];
  cashTransactions: IbkrFlexCashTransaction[];
  openPositions: IbkrFlexOpenPosition[];
  cashReportCurrencies: IbkrFlexCashReportCurrency[];
}

export interface FlexSendRequestResponse {
  status: 'Success' | 'Fail';
  referenceCode?: string;
  url?: string;
  errorCode?: string;
  errorMessage?: string;
}

const ENTITY_MAP: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

export function decodeXmlEntities(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_match, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    }
    return ENTITY_MAP[entity] ?? '';
  });
}

function parseAttributes(rawAttrs: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /([A-Za-z_][\w:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(rawAttrs)) !== null) {
    const key = match[1]!;
    const rawVal = match[2] ?? match[3] ?? '';
    attrs[key] = decodeXmlEntities(rawVal).trim();
  }
  return attrs;
}

function extractElements(xml: string, tagName: string): Array<Record<string, string>> {
  const regex = new RegExp(`<${tagName}(?=[\\s/>])((?:[^>"']|"[^"]*"|'[^']*')*?)(?:/>|>)`, 'g');
  const results: Array<Record<string, string>> = [];
  let match: RegExpExecArray | null;
  while ((match = regex.exec(xml)) !== null) {
    results.push(parseAttributes(match[1] ?? ''));
  }
  return results;
}

function extractTextTag(xml: string, tagName: string): string | undefined {
  const regex = new RegExp(`<${tagName}(?=[\\s>])(?:[^>"']|"[^"]*"|'[^']*')*>([\\s\\S]*?)</${tagName}>`, 'i');
  const match = regex.exec(xml);
  return match?.[1] ? decodeXmlEntities(match[1].trim()) : undefined;
}

/**
 * Normalizes IBKR Flex date/datetime formats:
 * - "20261215;143025" or "20261215;14:30:25"
 * - "2026-12-15;14:30:25" or "2026-12-15T14:30:25"
 * - "20261215" or "2026-12-15"
 */
export function normalizeIbkrDateTime(raw: string | undefined, fallbackDate?: string): {
  isoDateTime: string;
  dateOnly: string;
} | null {
  const source = (raw || fallbackDate || '').trim();
  const compactMatch = /^(\d{4})(\d{2})(\d{2})(?:[;T,\s]+(\d{2}):?(\d{2}):?(\d{2}))?/.exec(source);
  if (compactMatch) {
    const [, y, m, d, hh = '00', mm = '00', ss = '00'] = compactMatch;
    const dateOnly = `${y}-${m}-${d}`;
    return { dateOnly, isoDateTime: `${dateOnly}T${hh}:${mm}:${ss}.000Z` };
  }

  const dashedMatch = /^(\d{4})-(\d{2})-(\d{2})(?:[;T,\s]+(\d{2}):(\d{2}):(\d{2}))?/.exec(source);
  if (dashedMatch) {
    const [, y, m, d, hh = '00', mm = '00', ss = '00'] = dashedMatch;
    const dateOnly = `${y}-${m}-${d}`;
    return { dateOnly, isoDateTime: `${dateOnly}T${hh}:${mm}:${ss}.000Z` };
  }

  return null;
}

function isSummaryLevel(levelOfDetail: string | null | undefined): boolean {
  if (!levelOfDetail) return false;
  const upper = levelOfDetail.toUpperCase();
  return upper === 'SYMBOL_SUMMARY' || upper === 'SUMMARY' || upper === 'SUBTOTAL' || upper === 'TOTAL';
}

export function parseFlexSendRequestXml(xml: string): FlexSendRequestResponse {
  const statusRaw = extractTextTag(xml, 'Status');
  const status = statusRaw === 'Success' ? 'Success' : 'Fail';
  return {
    status,
    referenceCode: extractTextTag(xml, 'ReferenceCode'),
    url: extractTextTag(xml, 'Url'),
    errorCode: extractTextTag(xml, 'ErrorCode'),
    errorMessage: extractTextTag(xml, 'ErrorMessage'),
  };
}

export function parseIbkrFlexStatementXml(xml: string): ParsedIbkrFlexStatement {
  const statements = extractElements(xml, 'FlexStatement');
  const firstStatement = statements[0];

  const rawTrades = extractElements(xml, 'Trade');

  const trades: IbkrFlexTrade[] = [];
  for (let i = 0; i < rawTrades.length; i++) {
    const attrs = rawTrades[i]!;
    const levelOfDetail = attrs.levelOfDetail || null;
    const upperLevel = levelOfDetail?.toUpperCase() ?? null;
    // Only accept EXECUTION or omitted levelOfDetail; exclude ORDER, CLOSED_LOT, WASH_SALE, and summaries.
    if (upperLevel !== null && upperLevel !== 'EXECUTION') continue;

    const buySellRaw = (attrs.buySell || '').toUpperCase();
    const buySell: 'BUY' | 'SELL' | null =
      buySellRaw === 'BUY' || buySellRaw === 'BOT'
        ? 'BUY'
        : buySellRaw === 'SELL' || buySellRaw === 'SLD'
          ? 'SELL'
          : null;
    if (!buySell) continue;

    const symbol = attrs.symbol || '';
    if (!symbol) continue;

    const normalizedDate = normalizeIbkrDateTime(
      attrs.dateTime || (attrs.tradeDate && attrs.tradeTime ? `${attrs.tradeDate};${attrs.tradeTime}` : attrs.tradeDate),
      attrs.reportDate,
    );
    if (!normalizedDate) continue;
    const { isoDateTime, dateOnly } = normalizedDate;

    const uniqueId =
      attrs.tradeID ||
      attrs.ibExecID ||
      attrs.transactionID ||
      createHash('sha256')
        .update(
          [
            isoDateTime,
            symbol,
            buySell,
            attrs.quantity || '',
            attrs.tradePrice || '',
            attrs.proceeds || '',
            attrs.ibCommission || '',
            attrs.currency || '',
          ].join('|'),
        )
        .digest('hex')
        .slice(0, 24);
    const rawAssetCategory = (attrs.assetCategory || attrs.assetClass || '').toUpperCase();
    const looksLikeFxPair = /^[A-Z]{3}\.[A-Z]{3}$/.test(symbol) && !attrs.isin && !attrs.cusip;
    const assetCategory = rawAssetCategory || (looksLikeFxPair ? 'CASH' : 'STK');
    const multiplier = attrs.multiplier || null;

    let tradePrice = attrs.tradePrice || '0';
    if ((assetCategory === 'OPT' || assetCategory === 'FOP') && multiplier) {
      try {
        const mult = new Big(multiplier);
        if (mult.gt(0)) {
          tradePrice = new Big(tradePrice).times(mult).toFixed();
        }
      } catch {
        // Keep unscaled tradePrice if multiplier is not a valid decimal.
      }
    }

    trades.push({
      externalKey: `trade:${uniqueId}`,
      symbol,
      description: attrs.description || null,
      isin: attrs.isin || null,
      cusip: attrs.cusip || null,
      conid: attrs.conid || null,
      assetCategory,
      listingExchange: attrs.listingExchange || null,
      currency: (attrs.currency || 'USD').toUpperCase(),
      multiplier,
      buySell,
      quantity: attrs.quantity || '0',
      tradePrice,
      proceeds: attrs.proceeds || '0',
      commission: attrs.ibCommission || '0',
      commissionCurrency: attrs.ibCommissionCurrency ? attrs.ibCommissionCurrency.toUpperCase() : null,
      netCash: attrs.netCash || '0',
      isoDateTime,
      dateOnly,
      levelOfDetail,
    });
  }

  const rawCashTx = extractElements(xml, 'CashTransaction');
  const cashTransactions: IbkrFlexCashTransaction[] = [];
  for (let i = 0; i < rawCashTx.length; i++) {
    const attrs = rawCashTx[i]!;
    const levelOfDetail = attrs.levelOfDetail || null;
    if (isSummaryLevel(levelOfDetail)) continue;

    const type = attrs.type || '';
    if (!type) continue;

    const normalizedDate = normalizeIbkrDateTime(attrs.dateTime || attrs.reportDate, attrs.settleDate);
    if (!normalizedDate) continue;
    const { isoDateTime, dateOnly } = normalizedDate;
    const uniqueId =
      attrs.transactionID ||
      createHash('sha256')
        .update(
          [
            isoDateTime,
            type,
            attrs.currency || '',
            attrs.amount || '0',
            attrs.symbol || '',
            attrs.description || '',
          ].join('|'),
        )
        .digest('hex')
        .slice(0, 24);

    cashTransactions.push({
      externalKey: `cash:${uniqueId}`,
      type,
      symbol: attrs.symbol || null,
      description: attrs.description || null,
      isin: attrs.isin || null,
      cusip: attrs.cusip || null,
      conid: attrs.conid || null,
      currency: (attrs.currency || 'USD').toUpperCase(),
      amount: attrs.amount || '0',
      isoDateTime,
      dateOnly,
      levelOfDetail,
    });
  }

  const openPositions: IbkrFlexOpenPosition[] = extractElements(xml, 'OpenPosition')
    .filter((attrs) => {
      const level = attrs.levelOfDetail?.toUpperCase();
      return level !== 'SUBTOTAL' && level !== 'TOTAL' && Boolean(attrs.symbol);
    })
    .map((attrs) => ({
      symbol: attrs.symbol!,
      description: attrs.description || null,
      isin: attrs.isin || null,
      cusip: attrs.cusip || null,
      assetCategory: (attrs.assetCategory || attrs.assetClass || 'STK').toUpperCase(),
      listingExchange: attrs.listingExchange || null,
      currency: (attrs.currency || 'USD').toUpperCase(),
      position: attrs.position || attrs.quantity || '0',
      costBasisMoney: attrs.costBasisMoney || null,
      levelOfDetail: attrs.levelOfDetail || null,
    }));

  const cashReportCurrencies: IbkrFlexCashReportCurrency[] = extractElements(xml, 'CashReportCurrency')
    .filter((attrs) => Boolean(attrs.currency) && attrs.currency !== 'BASE_SUMMARY' && attrs.endingCash !== undefined)
    .map((attrs) => ({
      currency: attrs.currency!.toUpperCase(),
      endingCash: attrs.endingCash!,
    }));

  return {
    accountId: firstStatement?.accountId || null,
    fromDate: firstStatement?.fromDate ? (normalizeIbkrDateTime(firstStatement.fromDate)?.dateOnly ?? null) : null,
    toDate: firstStatement?.toDate ? (normalizeIbkrDateTime(firstStatement.toDate)?.dateOnly ?? null) : null,
    trades,
    cashTransactions,
    openPositions,
    cashReportCurrencies,
  };
}
