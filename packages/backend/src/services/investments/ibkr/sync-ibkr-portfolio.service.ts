import {
  type IbkrSyncConnectionInfo,
  type IbkrSyncResult,
  type IbkrSyncSummary,
  type UpsertIbkrSyncConnectionPayload,
} from '@bt/shared/types';
import { INVESTMENT_TRANSACTION_CATEGORY } from '@bt/shared/types/investments';
import { findOrThrowNotFound } from '@common/utils/find-or-throw-not-found';
import { decryptToken, encryptToken } from '@common/utils/encryption';
import { t } from '@i18n/index';
import { ConflictError, ValidationError } from '@js/errors';
import { logger } from '@js/utils';
import { connection as database } from '@models/connection';
import Holdings from '@models/investments/holdings.model';
import InvestmentTransaction from '@models/investments/investment-transaction.model';
import PortfolioBalances from '@models/investments/portfolio-balances.model';
import PortfolioSyncConnections from '@models/investments/portfolio-sync-connections.model';
import PortfolioSyncEntries from '@models/investments/portfolio-sync-entries.model';
import PortfolioTransfers from '@models/investments/portfolio-transfers.model';
import Portfolios from '@models/investments/portfolios.model';
import Securities from '@models/investments/securities.model';
import { directCashTransaction, exchangeCurrency } from '@services/investments/portfolios/transfers';
import { createInvestmentTransaction } from '@services/investments/transactions/create.service';
import { ensureUserCurrencyConnected } from '@services/sharing/auth/ensure-currency-connected.service';
import { Big } from 'big.js';
import { Op } from 'sequelize';

const activeSyncPortfolios = new Set<string>();

import { fetchIbkrFlexStatementXml } from './flex-web-service';
import {
  type IbkrFlexCashTransaction,
  type IbkrFlexTrade,
  parseIbkrFlexStatementXml,
} from './flex-xml-parser';
import { resolveIbkrSecurityAndHolding } from './ibkr-security-resolver';

function toConnectionInfo(connection: PortfolioSyncConnections): IbkrSyncConnectionInfo {
  return {
    portfolioId: connection.portfolioId,
    queryId: connection.queryId,
    hasToken: Boolean(connection.flexTokenEncrypted),
    autoSyncEnabled: connection.autoSyncEnabled,
    lastSyncAt: connection.lastSyncAt ? connection.lastSyncAt.toISOString() : null,
    lastSyncStatus: connection.lastSyncStatus,
    lastSyncError: connection.lastSyncError,
    lastSyncSummary: connection.lastSyncSummary,
  };
}

export async function getIbkrSyncConnection({
  userId,
  portfolioId,
}: {
  userId: number;
  portfolioId: string;
}): Promise<IbkrSyncConnectionInfo | null> {
  await findOrThrowNotFound({
    query: Portfolios.findOne({ where: { id: portfolioId, userId } }),
    message: t({ key: 'investments.portfolioNotFound' }),
  });

  const connection = await PortfolioSyncConnections.findOne({ where: { portfolioId, userId } });
  return connection ? toConnectionInfo(connection) : null;
}

export async function upsertIbkrSyncConnection({
  userId,
  portfolioId,
  payload,
}: {
  userId: number;
  portfolioId: string;
  payload: UpsertIbkrSyncConnectionPayload;
}): Promise<IbkrSyncConnectionInfo> {
  await findOrThrowNotFound({
    query: Portfolios.findOne({ where: { id: portfolioId, userId } }),
    message: t({ key: 'investments.portfolioNotFound' }),
  });

  const existing = await PortfolioSyncConnections.findOne({ where: { portfolioId, userId } });
  if (!existing && !payload.flexToken?.trim()) {
    throw new ValidationError({ message: 'Flex Web Service token is required when connecting IBKR sync.' });
  }

  const flexTokenEncrypted = payload.flexToken?.trim()
    ? encryptToken(payload.flexToken.trim())
    : existing!.flexTokenEncrypted;

  if (existing) {
    existing.queryId = payload.queryId.trim();
    existing.flexTokenEncrypted = flexTokenEncrypted;
    if (payload.autoSyncEnabled !== undefined) {
      existing.autoSyncEnabled = payload.autoSyncEnabled;
    }
    await existing.save();
    return toConnectionInfo(existing);
  }

  const created = await PortfolioSyncConnections.create({
    portfolioId,
    userId,
    provider: 'ibkr_flex',
    queryId: payload.queryId.trim(),
    flexTokenEncrypted,
    autoSyncEnabled: payload.autoSyncEnabled ?? true,
  });

  return toConnectionInfo(created);
}

export async function deleteIbkrSyncConnection({
  userId,
  portfolioId,
}: {
  userId: number;
  portfolioId: string;
}): Promise<void> {
  const connection = await findOrThrowNotFound({
    query: PortfolioSyncConnections.findOne({ where: { portfolioId, userId } }),
    message: 'IBKR sync connection not found.',
  });
  await connection.destroy();
}

function parseFxPair(symbol: string): { base: string; quote: string } | null {
  const parts = symbol.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  return { base: parts[0].toUpperCase(), quote: parts[1].toUpperCase() };
}

async function recordSyncEntry({
  connectionId,
  portfolioId,
  externalKey,
  entryKind,
  targetId,
}: {
  connectionId: string;
  portfolioId: string;
  externalKey: string;
  entryKind: string;
  targetId: string | null;
}) {
  await PortfolioSyncEntries.create({
    connectionId,
    portfolioId,
    externalKey,
    entryKind,
    targetId,
    syncedAt: new Date(),
  });
}

async function applyFxTrade({
  userId,
  portfolioId,
  trade,
}: {
  userId: number;
  portfolioId: string;
  trade: IbkrFlexTrade;
}): Promise<string | null> {
  const pair = parseFxPair(trade.symbol);
  if (!pair) return null;

  const qty = new Big(trade.quantity).abs();
  const proceeds = new Big(trade.proceeds).abs();
  if (qty.lte(0) || proceeds.lte(0)) return null;

  // BUY EUR.USD -> receive base (EUR), pay quote (USD); SELL EUR.USD -> pay base (EUR), receive quote (USD).
  const isBuy = trade.buySell === 'BUY';
  const fromCurrencyCode = isBuy ? pair.quote : pair.base;
  const toCurrencyCode = isBuy ? pair.base : pair.quote;
  const fromAmount = (isBuy ? proceeds : qty).toFixed(10);
  const toAmount = (isBuy ? qty : proceeds).toFixed(10);

  await ensureUserCurrencyConnected({ userId, currencyCode: fromCurrencyCode });
  await ensureUserCurrencyConnected({ userId, currencyCode: toCurrencyCode });

  const transfer = await exchangeCurrency({
    userId,
    portfolioId,
    fromCurrencyCode,
    toCurrencyCode,
    fromAmount,
    toAmount,
    date: trade.dateOnly,
    description: `IBKR FX: ${trade.symbol} (${trade.buySell})`,
  });

  // Record FX commission separately if non-zero.
  const commissionAbs = new Big(trade.commission).abs();
  if (commissionAbs.gt(0)) {
    const feeCurrency = trade.commissionCurrency || trade.currency;
    await ensureUserCurrencyConnected({ userId, currencyCode: feeCurrency });
    await directCashTransaction({
      userId,
      portfolioId,
      type: 'withdrawal',
      amount: commissionAbs.toFixed(10),
      currencyCode: feeCurrency,
      date: trade.dateOnly,
      description: `IBKR FX fee (${trade.symbol})`,
      isAdjustment: false,
    });
  }

  return transfer.id;
}

async function applySecurityTrade({
  userId,
  portfolioId,
  trade,
}: {
  userId: number;
  portfolioId: string;
  trade: IbkrFlexTrade;
}): Promise<string> {
  await ensureUserCurrencyConnected({ userId, currencyCode: trade.currency });
  const { security } = await resolveIbkrSecurityAndHolding({
    userId,
    portfolioId,
    hint: {
      symbol: trade.symbol,
      description: trade.description,
      isin: trade.isin,
      cusip: trade.cusip,
      assetCategory: trade.assetCategory,
      listingExchange: trade.listingExchange,
      currency: trade.currency,
    },
  });

  const qtyAbs = new Big(trade.quantity).abs().toFixed(10);
  const priceAbs = new Big(trade.tradePrice).abs().toFixed(10);
  const rawCommission = new Big(trade.commission);
  const isRebate = rawCommission.gt(0);
  const commissionAbs = rawCommission.abs();
  const feeCurrency = trade.commissionCurrency || trade.currency;
  const hasSeparateFeeCurrency =
    !isRebate &&
    commissionAbs.gt(0) &&
    Boolean(trade.commissionCurrency) &&
    trade.commissionCurrency !== trade.currency;
  const feesAbs = isRebate || hasSeparateFeeCurrency ? '0' : commissionAbs.toFixed(10);
  const category = trade.buySell === 'BUY' ? INVESTMENT_TRANSACTION_CATEGORY.buy : INVESTMENT_TRANSACTION_CATEGORY.sell;

  const created = await createInvestmentTransaction({
    userId,
    portfolioId,
    securityId: security.id,
    category,
    date: trade.isoDateTime,
    quantity: qtyAbs,
    price: priceAbs,
    fees: feesAbs,
    name: trade.description ? `IBKR: ${trade.description}` : `IBKR: ${trade.symbol}`,
    settlementCurrencyCode: trade.currency,
  });

  if (isRebate) {
    await ensureUserCurrencyConnected({ userId, currencyCode: feeCurrency });
    await directCashTransaction({
      userId,
      portfolioId,
      type: 'deposit',
      amount: commissionAbs.toFixed(10),
      currencyCode: feeCurrency,
      date: trade.dateOnly,
      description: `IBKR fee rebate (${trade.symbol})`,
      isAdjustment: false,
    });
  } else if (hasSeparateFeeCurrency && trade.commissionCurrency) {
    await ensureUserCurrencyConnected({ userId, currencyCode: trade.commissionCurrency });
    await directCashTransaction({
      userId,
      portfolioId,
      type: 'withdrawal',
      amount: commissionAbs.toFixed(10),
      currencyCode: trade.commissionCurrency,
      date: trade.dateOnly,
      description: `IBKR fee (${trade.symbol})`,
      isAdjustment: false,
    });
  }

  return created.id;
}

async function applyCashTransaction({
  userId,
  portfolioId,
  cashTx,
}: {
  userId: number;
  portfolioId: string;
  cashTx: IbkrFlexCashTransaction;
}): Promise<string | null> {
  const rawAmount = new Big(cashTx.amount);
  if (rawAmount.eq(0)) return null;

  await ensureUserCurrencyConnected({ userId, currencyCode: cashTx.currency });
  const absAmount = rawAmount.abs().toFixed(10);
  const lowerType = cashTx.type.toLowerCase();

  // Security-linked dividend / withholding tax / fee
  if (
    cashTx.symbol &&
    (lowerType.includes('dividend') || lowerType.includes('withholding tax') || lowerType.includes('fee'))
  ) {
    // Positive tax/fee refunds are cash inflows, not tax/fee deductions.
    if ((lowerType.includes('withholding tax') || lowerType.includes('fee')) && rawAmount.gt(0)) {
      const transfer = await directCashTransaction({
        userId,
        portfolioId,
        type: 'deposit',
        amount: absAmount,
        currencyCode: cashTx.currency,
        date: cashTx.dateOnly,
        description: cashTx.description ? `IBKR (${cashTx.type}): ${cashTx.description}` : `IBKR: ${cashTx.type}`,
        isAdjustment: false,
      });
      return transfer.id;
    }

    // For cross-currency dividends/taxes/fees, match an existing portfolio holding security
    // by ISIN/CUSIP/symbol first before falling back to cashTx.currency.
    let existingHolding: Holdings | null = null;
    if (cashTx.isin) {
      existingHolding = await Holdings.findOne({
        where: { portfolioId },
        include: [{ model: Securities, as: 'security', where: { isin: cashTx.isin }, required: true }],
      });
    }
    if (!existingHolding && cashTx.cusip) {
      existingHolding = await Holdings.findOne({
        where: { portfolioId },
        include: [{ model: Securities, as: 'security', where: { cusip: cashTx.cusip }, required: true }],
      });
    }
    if (!existingHolding) {
      existingHolding = await Holdings.findOne({
        where: { portfolioId },
        include: [
          {
            model: Securities,
            as: 'security',
            where: { [Op.or]: [{ symbol: cashTx.symbol }, { providerSymbol: cashTx.symbol }] },
            required: true,
          },
        ],
      });
    }

    const security =
      existingHolding?.security ??
      (
        await resolveIbkrSecurityAndHolding({
          userId,
          portfolioId,
          hint: {
            symbol: cashTx.symbol,
            description: cashTx.description,
            isin: cashTx.isin,
            cusip: cashTx.cusip,
            assetCategory: 'STK',
            listingExchange: null,
            currency: cashTx.currency,
          },
        })
      ).security;

    const category = lowerType.includes('withholding tax')
      ? INVESTMENT_TRANSACTION_CATEGORY.tax
      : lowerType.includes('fee')
        ? INVESTMENT_TRANSACTION_CATEGORY.fee
        : rawAmount.gt(0)
          ? INVESTMENT_TRANSACTION_CATEGORY.dividend
          : INVESTMENT_TRANSACTION_CATEGORY.fee;

    const created = await createInvestmentTransaction({
      userId,
      portfolioId,
      securityId: security.id,
      category,
      date: cashTx.isoDateTime,
      quantity: '1',
      price: absAmount,
      fees: '0',
      name: cashTx.description ? `IBKR: ${cashTx.description}` : `IBKR: ${cashTx.type}`,
      settlementCurrencyCode: cashTx.currency,
    });
    return created.id;
  }

  // Portfolio-level cash movements (deposits, withdrawals, interest, general fees, tax refunds)
  const transfer = await directCashTransaction({
    userId,
    portfolioId,
    type: rawAmount.gt(0) ? 'deposit' : 'withdrawal',
    amount: absAmount,
    currencyCode: cashTx.currency,
    date: cashTx.dateOnly,
    description: cashTx.description ? `IBKR (${cashTx.type}): ${cashTx.description}` : `IBKR: ${cashTx.type}`,
    isAdjustment: false,
  });

  return transfer.id;
}

export async function syncIbkrPortfolio({
  userId,
  portfolioId,
}: {
  userId: number;
  portfolioId: string;
}): Promise<IbkrSyncResult> {
  if (activeSyncPortfolios.has(portfolioId)) {
    throw new ConflictError({ message: 'IBKR sync is already in progress for this portfolio.' });
  }
  activeSyncPortfolios.add(portfolioId);

  try {
    await findOrThrowNotFound({
      query: Portfolios.findOne({ where: { id: portfolioId, userId } }),
      message: t({ key: 'investments.portfolioNotFound' }),
    });

    const connection = await findOrThrowNotFound({
      query: PortfolioSyncConnections.findOne({ where: { portfolioId, userId } }),
      message: 'IBKR sync connection not found.',
    });

    const summary: IbkrSyncSummary = {
      tradesImported: 0,
      cashTransactionsImported: 0,
      fxImported: 0,
      cashBalancesReconciled: 0,
      skippedAlreadySynced: 0,
      warnings: [],
    };

    try {
      const flexToken = decryptToken(connection.flexTokenEncrypted);
      const xml = await fetchIbkrFlexStatementXml({ flexToken, queryId: connection.queryId });
      const parsed = parseIbkrFlexStatementXml(xml);

      const existingEntries = await PortfolioSyncEntries.findAll({
        where: { connectionId: connection.id },
        attributes: ['externalKey'],
      });
      const seenKeys = new Set(existingEntries.map((entry) => entry.externalKey));

      // Ensure open position securities exist so holdings & prices are tracked even for older positions.
      for (const pos of parsed.openPositions) {
        if (pos.assetCategory === 'CASH') continue;
        try {
          await ensureUserCurrencyConnected({ userId, currencyCode: pos.currency });
          await resolveIbkrSecurityAndHolding({
            userId,
            portfolioId,
            hint: {
              symbol: pos.symbol,
              description: pos.description,
              isin: pos.isin,
              cusip: pos.cusip,
              assetCategory: pos.assetCategory,
              listingExchange: pos.listingExchange,
              currency: pos.currency,
            },
          });
        } catch (error) {
          summary.warnings.push(
            `OpenPosition ${pos.symbol}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }

      // Combine trades and cash transactions chronologically so cash & sell checks stay ordered.
      type TimelineItem =
        | { kind: 'trade'; isoDateTime: string; data: IbkrFlexTrade }
        | { kind: 'cash'; isoDateTime: string; data: IbkrFlexCashTransaction };

      const timeline: TimelineItem[] = [
        ...parsed.trades.map((data) => ({ kind: 'trade' as const, isoDateTime: data.isoDateTime, data })),
        ...parsed.cashTransactions.map((data) => ({ kind: 'cash' as const, isoDateTime: data.isoDateTime, data })),
      ].toSorted((a, b) => a.isoDateTime.localeCompare(b.isoDateTime));

      for (const item of timeline) {
        const key = item.data.externalKey;
        if (seenKeys.has(key)) {
          summary.skippedAlreadySynced++;
          continue;
        }

        try {
          let importedKind: 'fx' | 'trade' | 'cash' | null = null;
          await database.sequelize.transaction(async () => {
            if (item.kind === 'trade') {
              if (item.data.assetCategory === 'CASH') {
                const targetId = await applyFxTrade({ userId, portfolioId, trade: item.data });
                await recordSyncEntry({
                  connectionId: connection.id,
                  portfolioId,
                  externalKey: key,
                  entryKind: 'fx',
                  targetId,
                });
                if (targetId) importedKind = 'fx';
              } else {
                const targetId = await applySecurityTrade({ userId, portfolioId, trade: item.data });
                await recordSyncEntry({
                  connectionId: connection.id,
                  portfolioId,
                  externalKey: key,
                  entryKind: 'trade',
                  targetId,
                });
                importedKind = 'trade';
              }
            } else {
              const targetId = await applyCashTransaction({ userId, portfolioId, cashTx: item.data });
              await recordSyncEntry({
                connectionId: connection.id,
                portfolioId,
                externalKey: key,
                entryKind: 'cash',
                targetId,
              });
              if (targetId) importedKind = 'cash';
            }
          });
          seenKeys.add(key);
          if (importedKind === 'fx') summary.fxImported++;
          else if (importedKind === 'trade') summary.tradesImported++;
          else if (importedKind === 'cash') summary.cashTransactionsImported++;
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          summary.warnings.push(`${key}: ${msg}`);
          logger.warn(`[IBKR Sync] Skipped entry ${key} for portfolio ${portfolioId}: ${msg}`);
        }
      }

      // Reconcile ending cash balances against IBKR's CashReportCurrency only when all entries
      // succeeded and only for currencies with no transactions recorded after parsed.toDate.
      if (summary.warnings.length === 0 && parsed.toDate && parsed.cashReportCurrencies.length > 0) {
        const reportDate = parsed.toDate;
        const cutoffEnd = new Date(`${reportDate}T23:59:59.999Z`);
        const [laterInvTx, laterTransfers] = await Promise.all([
          InvestmentTransaction.findAll({
            where: { portfolioId, date: { [Op.gt]: cutoffEnd } },
            attributes: ['settlementCurrencyCode'],
          }),
          PortfolioTransfers.findAll({
            where: {
              [Op.or]: [{ fromPortfolioId: portfolioId }, { toPortfolioId: portfolioId }],
              date: { [Op.gt]: reportDate },
            },
            attributes: ['currencyCode', 'toCurrencyCode'],
          }),
        ]);

        const currenciesWithLaterActivity = new Set<string>();
        for (const tx of laterInvTx) {
          if (tx.settlementCurrencyCode) currenciesWithLaterActivity.add(tx.settlementCurrencyCode);
        }
        for (const tr of laterTransfers) {
          if (tr.currencyCode) currenciesWithLaterActivity.add(tr.currencyCode);
          if (tr.toCurrencyCode) currenciesWithLaterActivity.add(tr.toCurrencyCode);
        }

        for (const cashReport of parsed.cashReportCurrencies) {
          if (currenciesWithLaterActivity.has(cashReport.currency)) continue;
          try {
            await ensureUserCurrencyConnected({ userId, currencyCode: cashReport.currency });
            const expected = new Big(cashReport.endingCash);
            const existingBalance = await PortfolioBalances.findOne({
              where: { portfolioId, currencyCode: cashReport.currency },
            });
            const current = existingBalance ? new Big(existingBalance.availableCash.toDecimalString(10)) : new Big(0);
            const diff = expected.minus(current);

            if (diff.abs().gt('0.01')) {
              await directCashTransaction({
                userId,
                portfolioId,
                type: diff.gt(0) ? 'deposit' : 'withdrawal',
                amount: diff.abs().toFixed(10),
                currencyCode: cashReport.currency,
                date: reportDate,
                description: 'IBKR cash balance reconciliation',
                isAdjustment: true,
              });
              summary.cashBalancesReconciled++;
            }
          } catch (error) {
            summary.warnings.push(
              `CashReport ${cashReport.currency}: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
      }

      connection.lastSyncAt = new Date();
      connection.lastSyncStatus = 'success';
      connection.lastSyncError = null;
      connection.lastSyncSummary = summary;
      await connection.save();

      return {
        connection: toConnectionInfo(connection),
        summary,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      connection.lastSyncAt = new Date();
      connection.lastSyncStatus = 'error';
      connection.lastSyncError = message;
      await connection.save();
      throw error;
    }
  } finally {
    activeSyncPortfolios.delete(portfolioId);
  }
}
