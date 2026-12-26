import { describe, expect, it } from '@jest/globals';

import {
  decodeXmlEntities,
  normalizeIbkrDateTime,
  parseFlexSendRequestXml,
  parseIbkrFlexStatementXml,
} from './flex-xml-parser';

describe('IBKR Flex XML parser', () => {
  it('decodes XML entities including numeric entities', () => {
    expect(decodeXmlEntities('AT&amp;T &quot;Inc&quot; &#39;A&#39; &#x26;')).toBe('AT&T "Inc" \'A\' &');
  });

  it('normalizes IBKR compact and dashed datetimes', () => {
    expect(normalizeIbkrDateTime('20261215;143025')).toEqual({
      dateOnly: '2026-12-15',
      isoDateTime: '2026-12-15T14:30:25.000Z',
    });
    expect(normalizeIbkrDateTime('2026-12-15;09:15:00')).toEqual({
      dateOnly: '2026-12-15',
      isoDateTime: '2026-12-15T09:15:00.000Z',
    });
    expect(normalizeIbkrDateTime('20261201')).toEqual({
      dateOnly: '2026-12-01',
      isoDateTime: '2026-12-01T00:00:00.000Z',
    });
  });

  it('parses SendRequest success and failure responses', () => {
    const ok = parseFlexSendRequestXml(`
      <FlexStatementResponse timestamp='20 December, 2026 09:00 AM EST'>
        <Status>Success</Status>
        <ReferenceCode>9876543210</ReferenceCode>
        <Url>https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/GetStatement</Url>
      </FlexStatementResponse>
    `);
    expect(ok).toEqual({
      status: 'Success',
      referenceCode: '9876543210',
      url: 'https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/GetStatement',
      errorCode: undefined,
      errorMessage: undefined,
    });

    const fail = parseFlexSendRequestXml(`
      <FlexStatementResponse>
        <Status>Fail</Status>
        <ErrorCode>1012</ErrorCode>
        <ErrorMessage>Token has expired.</ErrorMessage>
      </FlexStatementResponse>
    `);
    expect(fail).toEqual({
      status: 'Fail',
      referenceCode: undefined,
      url: undefined,
      errorCode: '1012',
      errorMessage: 'Token has expired.',
    });
  });

  it('parses trades, FX conversions, cash transactions, open positions and cash report while skipping summaries', () => {
    const xml = `
      <FlexQueryResponse queryName="Activity" type="AF">
        <FlexStatements count="1">
          <FlexStatement accountId="U1234567" fromDate="20260101" toDate="20261220">
            <OpenPositions>
              <OpenPosition symbol="VWCE" description="VANGUARD FTSE ALL-WORLD &amp; CO" isin="IE00BK5BQT80" assetCategory="STK" currency="EUR" listingExchange="IBIS2" position="10" costBasisMoney="1200" levelOfDetail="SUMMARY" />
              <OpenPosition symbol="VWCE" description="VANGUARD FTSE ALL-WORLD" isin="IE00BK5BQT80" assetCategory="STK" currency="EUR" listingExchange="IBIS2" position="10" costBasisMoney="1200" levelOfDetail="TOTAL" />
            </OpenPositions>
            <Trades>
              <Trade tradeID="1001" symbol="VWCE" description="VANGUARD FTSE ALL-WORLD" isin="IE00BK5BQT80" assetCategory="STK" currency="EUR" buySell="BUY" quantity="5" tradePrice="120.5" proceeds="-602.5" ibCommission="-1.25" ibCommissionCurrency="EUR" netCash="-603.75" dateTime="20261210;101500" levelOfDetail="EXECUTION" />
              <Trade tradeID="1001-order" symbol="VWCE" assetCategory="STK" currency="EUR" buySell="BUY" quantity="5" tradePrice="120.5" dateTime="20261210;101500" levelOfDetail="ORDER" />
              <Trade tradeID="1002" symbol="EUR.USD" assetCategory="CASH" currency="USD" buySell="BUY" quantity="1000" tradePrice="1.05" proceeds="-1050" ibCommission="-2" ibCommissionCurrency="USD" dateTime="20261209;090000" levelOfDetail="EXECUTION" />
            </Trades>
            <CashTransactions>
              <CashTransaction transactionID="2001" type="Deposits/Withdrawals" currency="USD" amount="2000" dateTime="20261201;080000" description="Electronic Fund Transfer" levelOfDetail="DETAIL" />
              <CashTransaction transactionID="2002" type="Dividends" symbol="AAPL" isin="US0378331005" currency="USD" amount="15.40" reportDate="20261212" description="AAPL CASH DIVIDEND" levelOfDetail="DETAIL" />
              <CashTransaction transactionID="2003" type="Withholding Tax" symbol="AAPL" isin="US0378331005" currency="USD" amount="-2.31" reportDate="20261212" description="AAPL US TAX" levelOfDetail="DETAIL" />
              <CashTransaction transactionID="sum" type="Dividends" currency="USD" amount="15.40" reportDate="20261212" levelOfDetail="SUMMARY" />
            </CashTransactions>
            <CashReport>
              <CashReportCurrency currency="BASE_SUMMARY" endingCash="1500" />
              <CashReportCurrency currency="EUR" endingCash="396.25" />
              <CashReportCurrency currency="USD" endingCash="961.09" />
            </CashReport>
          </FlexStatement>
        </FlexStatements>
      </FlexQueryResponse>
    `;

    const parsed = parseIbkrFlexStatementXml(xml);
    expect(parsed.accountId).toBe('U1234567');
    expect(parsed.fromDate).toBe('2026-01-01');
    expect(parsed.toDate).toBe('2026-12-20');

    expect(parsed.openPositions).toHaveLength(1);
    expect(parsed.openPositions[0]).toMatchObject({
      symbol: 'VWCE',
      isin: 'IE00BK5BQT80',
      currency: 'EUR',
      position: '10',
    });

    expect(parsed.trades).toHaveLength(2);
    expect(parsed.trades[0]).toMatchObject({
      externalKey: 'trade:1001',
      symbol: 'VWCE',
      buySell: 'BUY',
      quantity: '5',
      tradePrice: '120.5',
      commission: '-1.25',
    });
    expect(parsed.trades[1]).toMatchObject({
      externalKey: 'trade:1002',
      symbol: 'EUR.USD',
      assetCategory: 'CASH',
      buySell: 'BUY',
      quantity: '1000',
      proceeds: '-1050',
    });

    expect(parsed.cashTransactions).toHaveLength(3);
    expect(parsed.cashTransactions[0]).toMatchObject({
      externalKey: 'cash:2001',
      type: 'Deposits/Withdrawals',
      amount: '2000',
    });
    expect(parsed.cashTransactions[1]).toMatchObject({
      externalKey: 'cash:2002',
      type: 'Dividends',
      symbol: 'AAPL',
      amount: '15.40',
    });
    expect(parsed.cashTransactions[2]).toMatchObject({
      externalKey: 'cash:2003',
      type: 'Withholding Tax',
      amount: '-2.31',
    });

    expect(parsed.cashReportCurrencies).toEqual([
      { currency: 'EUR', endingCash: '396.25' },
      { currency: 'USD', endingCash: '961.09' },
    ]);
  });

  it('excludes CLOSED_LOT and WASH_SALE trades and scales OPT/FOP tradePrice by multiplier', () => {
    const xml = `
      <FlexQueryResponse queryName="Activity" type="AF">
        <FlexStatements count="1">
          <FlexStatement accountId="U1234567" fromDate="20260101" toDate="20261220">
            <Trades>
              <Trade tradeID="3001" symbol="AAPL 261218C00200000" assetCategory="OPT" currency="USD" multiplier="100" buySell="BUY" quantity="2" tradePrice="3.5" proceeds="-700" ibCommission="-1.3" ibCommissionCurrency="USD" dateTime="20261210;101500" levelOfDetail="EXECUTION" />
              <Trade tradeID="3002" symbol="ESZ6 C5000" assetCategory="FOP" currency="USD" multiplier="50" buySell="SELL" quantity="-1" tradePrice="12.25" proceeds="612.5" ibCommission="-2.1" ibCommissionCurrency="USD" dateTime="20261211;110000" />
              <Trade tradeID="3003" symbol="AAPL" assetCategory="STK" currency="USD" buySell="SELL" quantity="-10" tradePrice="190" dateTime="20261212;120000" levelOfDetail="CLOSED_LOT" />
              <Trade tradeID="3004" symbol="AAPL" assetCategory="STK" currency="USD" buySell="BUY" quantity="10" tradePrice="185" dateTime="20261213;120000" levelOfDetail="WASH_SALE" />
            </Trades>
          </FlexStatement>
        </FlexStatements>
      </FlexQueryResponse>
    `;

    const parsed = parseIbkrFlexStatementXml(xml);
    expect(parsed.trades).toHaveLength(2);
    expect(parsed.trades[0]).toMatchObject({
      externalKey: 'trade:3001',
      assetCategory: 'OPT',
      multiplier: '100',
      tradePrice: '350',
    });
    expect(parsed.trades[1]).toMatchObject({
      externalKey: 'trade:3002',
      assetCategory: 'FOP',
      multiplier: '50',
      tradePrice: '612.5',
    });
  });
});
