import {
  TRANSACTION_TYPES,
  type WrappedInvestmentInsights,
  type WrappedMonthlyPoint,
  type WrappedReceiptInsights,
  type WrappedResponse,
  type WrappedTopCategory,
  type WrappedTopPayee,
} from '@bt/shared/types';
import { INVESTMENT_TRANSACTION_CATEGORY } from '@bt/shared/types/investments';
import { getReportBaseCurrencyPrecision } from '@common/lib/currency-precision';
import { toZonedDateString, zonedDayEnd, zonedDayStart } from '@common/utils/date';
import Categories from '@models/categories.model';
import InvestmentTransaction from '@models/investments/investment-transaction.model';
import PortfolioTransfers from '@models/investments/portfolio-transfers.model';
import Portfolios from '@models/investments/portfolios.model';
import Securities from '@models/investments/securities.model';
import Payees from '@models/payees.model';
import Products from '@models/products.model';
import ReceiptItems from '@models/receipt-items.model';
import TransactionSplits from '@models/transaction-splits.model';
import Transactions from '@models/transactions.model';
import { getBaseCurrency } from '@models/users-currencies.model';
import { statsTransactions } from '@services/stats/stats-transactions';
import { Op } from 'sequelize';

interface GetWrappedParams {
  userId: number;
  year: number;
  timezone?: string;
}

const roundAmount = (value: number, decimals: number): number => {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
};

const isLeapYear = (year: number): boolean => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;

/**
 * Generates an annual year-in-review summary ("MoneyMatter Wrapped") covering
 * cash flow, spending rhythm, top categories & payees, receipt line items, and investments.
 */
export const getWrappedReport = async ({
  userId,
  year,
  timezone = 'UTC',
}: GetWrappedParams): Promise<WrappedResponse> => {
  const [{ decimals }, baseCurrency] = await Promise.all([
    getReportBaseCurrencyPrecision({ userId }),
    getBaseCurrency({ userId }),
  ]);

  const currencyCode = baseCurrency?.currencyCode ?? 'EUR';
  const from = `${year}-01-01`;
  const to = `${year}-12-31`;
  const startInstant = zonedDayStart({ day: from, timezone });
  const endInstant = zonedDayEnd({ day: to, timezone });

  const todayStr = toZonedDateString({ date: new Date(), timezone });
  const currentYear = Number(todayStr.slice(0, 4));
  const totalYearDays = isLeapYear(year) ? 366 : 365;
  let daysInPeriod = totalYearDays;
  if (year === currentYear) {
    const startMs = Date.parse(`${year}-01-01T00:00:00Z`);
    const todayMs = Date.parse(`${todayStr}T00:00:00Z`);
    daysInPeriod = Math.max(1, Math.min(totalYearDays, Math.floor((todayMs - startMs) / 86_400_000) + 1));
  }

  const [{ rows }, receiptRows, portfolios] = await Promise.all([
    statsTransactions({
      access: { accessibleTo: userId },
      planned: 'exclude',
      refunds: 'ignore',
      loanPrincipal: 'gross',
      transfers: 'exclude',
      window: { from, to, timezone },
      where: {
        transactionType: {
          [Op.in]: [TRANSACTION_TYPES.income, TRANSACTION_TYPES.expense],
        },
      },
      attributes: ['id', 'time', 'refAmount', 'transactionType', 'note', 'categoryId', 'payeeId'],
      include: [
        { model: Categories, attributes: ['id', 'name', 'color'], required: false },
        { model: Payees, attributes: ['id', 'name'], required: false },
      ],
    }),
    ReceiptItems.findAll({
      where: { userId },
      include: [
        {
          model: Transactions,
          required: true,
          attributes: ['id', 'time', 'amount', 'refAmount'],
          where: {
            time: { [Op.gte]: startInstant, [Op.lte]: endInstant },
            isPlanned: false,
            excludeFromStats: false,
            isBalanceAdjustment: false,
          },
        },
        {
          model: Products,
          required: false,
          attributes: ['id', 'name', 'defaultUnit'],
        },
      ],
      attributes: ['id', 'transactionId', 'rawName', 'brand', 'normalizedBrand', 'quantity', 'unit', 'normalizedQuantity', 'totalPrice', 'discountAmount', 'productId'],
    }),
    Portfolios.findAll({
      where: { userId },
      attributes: ['id'],
    }),
  ]);

  const expenseIds = rows
    .filter((r) => r.transactionType === TRANSACTION_TYPES.expense)
    .map((r) => r.id);
  const splitRows =
    expenseIds.length > 0
      ? await TransactionSplits.findAll({
          where: { transactionId: { [Op.in]: expenseIds } },
          include: [{ model: Categories, attributes: ['id', 'name', 'color'], required: false }],
          attributes: ['transactionId', 'categoryId', 'refAmount'],
        })
      : [];
  const splitsByTxId = new Map<string, TransactionSplits[]>();
  for (const sp of splitRows) {
    const list = splitsByTxId.get(sp.transactionId) ?? [];
    list.push(sp);
    splitsByTxId.set(sp.transactionId, list);
  }

  let totalIncome = 0;
  let totalExpense = 0;
  const activeDaySet = new Set<string>();
  const spendingByDay = new Map<string, { total: number; count: number }>();
  const categoryMap = new Map<string, { categoryId: string | null; name: string; color: string | null; total: number; count: number }>();
  const payeeMap = new Map<string, { payeeId: string | null; name: string; total: number; count: number }>();
  const monthly: WrappedMonthlyPoint[] = Array.from({ length: 12 }, (_, idx) => ({
    month: idx + 1,
    income: 0,
    expense: 0,
    net: 0,
    count: 0,
  }));

  let largestExpense: WrappedResponse['largestExpense'] = null;

  for (const row of rows) {
    const dateStr = toZonedDateString({ date: new Date(row.time), timezone });
    const monthIdx = Math.max(0, Math.min(11, Number(dateStr.slice(5, 7)) - 1));
    const amount = Math.abs(row.refAmount.toNumber());
    const bucket = monthly[monthIdx]!;
    bucket.count += 1;

    if (row.transactionType === TRANSACTION_TYPES.income) {
      totalIncome += amount;
      bucket.income += amount;
      continue;
    }

    totalExpense += amount;
    bucket.expense += amount;
    activeDaySet.add(dateStr);

    const dayEntry = spendingByDay.get(dateStr) ?? { total: 0, count: 0 };
    dayEntry.total += amount;
    dayEntry.count += 1;
    spendingByDay.set(dateStr, dayEntry);

    const addCategoryAmount = (
      categoryId: string | null,
      name: string,
      color: string | null,
      val: number,
    ) => {
      const catKey = categoryId ?? 'uncategorized';
      const catEntry = categoryMap.get(catKey) ?? {
        categoryId,
        name,
        color,
        total: 0,
        count: 0,
      };
      catEntry.total += val;
      catEntry.count += 1;
      categoryMap.set(catKey, catEntry);
    };

    const catName = row.category?.name ?? 'Uncategorized';
    const txSplits = splitsByTxId.get(row.id);
    if (txSplits && txSplits.length > 0) {
      let splitSum = 0;
      for (const sp of txSplits) {
        const spAmt = Math.abs(sp.refAmount.toNumber());
        splitSum += spAmt;
        addCategoryAmount(
          sp.categoryId,
          sp.category?.name ?? 'Uncategorized',
          sp.category?.color ?? null,
          spAmt,
        );
      }
      const remainder = Math.max(0, amount - splitSum);
      if (remainder > 1e-6) {
        addCategoryAmount(row.categoryId ?? null, catName, row.category?.color ?? null, remainder);
      }
    } else {
      addCategoryAmount(row.categoryId ?? null, catName, row.category?.color ?? null, amount);
    }

    const payeeName = row.payee?.name ?? (row.note?.trim() || null);
    if (payeeName) {
      const payeeKey = row.payeeId ?? `note:${payeeName.toLowerCase()}`;
      const payeeEntry = payeeMap.get(payeeKey) ?? {
        payeeId: row.payeeId ?? null,
        name: payeeName,
        total: 0,
        count: 0,
      };
      payeeEntry.total += amount;
      payeeEntry.count += 1;
      payeeMap.set(payeeKey, payeeEntry);
    }

    if (!largestExpense || amount > largestExpense.amount) {
      largestExpense = {
        date: dateStr,
        amount: roundAmount(amount, decimals),
        label: row.payee?.name || row.note?.trim() || catName,
        categoryName: row.category?.name ?? null,
      };
    }
  }

  for (const m of monthly) {
    m.income = roundAmount(m.income, decimals);
    m.expense = roundAmount(m.expense, decimals);
    m.net = roundAmount(m.income - m.expense, decimals);
  }

  const rIncome = roundAmount(totalIncome, decimals);
  const rExpense = roundAmount(totalExpense, decimals);
  const netSavings = roundAmount(rIncome - rExpense, decimals);
  const savingsRate = rIncome > 0 ? Math.round((netSavings / rIncome) * 1000) / 10 : 0;

  let biggestSpendingDay: WrappedResponse['biggestSpendingDay'] = null;
  for (const [date, entry] of spendingByDay.entries()) {
    if (!biggestSpendingDay || entry.total > biggestSpendingDay.total) {
      biggestSpendingDay = {
        date,
        total: roundAmount(entry.total, decimals),
        count: entry.count,
      };
    }
  }

  const activeMonths = monthly.filter((m) => m.count > 0);
  const bestSavingMonth = activeMonths.length
    ? [...activeMonths].sort((a, b) => b.net - a.net)[0] ?? null
    : null;
  const highestSpendingMonth = activeMonths.length
    ? [...activeMonths].sort((a, b) => b.expense - a.expense)[0] ?? null
    : null;

  const topCategories: WrappedTopCategory[] = [...categoryMap.values()]
    .sort((a, b) => b.total - a.total)
    .slice(0, 5)
    .map((c) => ({
      categoryId: c.categoryId,
      name: c.name,
      color: c.color,
      total: roundAmount(c.total, decimals),
      percentage: rExpense > 0 ? Math.round((c.total / rExpense) * 1000) / 10 : 0,
      count: c.count,
    }));

  const topPayees: WrappedTopPayee[] = [...payeeMap.values()]
    .sort((a, b) => b.total - a.total)
    .slice(0, 5)
    .map((p) => ({
      payeeId: p.payeeId,
      name: p.name,
      total: roundAmount(p.total, decimals),
      count: p.count,
    }));

  // Receipt items aggregation
  const receiptTxIds = new Set<string>();
  let totalDiscountsSaved = 0;
  const productAgg = new Map<
    string,
    { name: string; totalSpent: number; itemCount: number; totalQuantity: number; unit: string | null; unitMismatch: boolean }
  >();
  const brandAgg = new Map<string, { name: string; totalSpent: number; itemCount: number }>();

  for (const item of receiptRows) {
    receiptTxIds.add(item.transactionId);
    const txAmt = Math.abs(item.transaction?.amount?.toNumber() ?? 0);
    const txRef = Math.abs(item.transaction?.refAmount?.toNumber() ?? 0);
    const fxRatio = txAmt > 0 ? txRef / txAmt : 1;
    const spent = Math.max(0, item.totalPrice.toNumber()) * fxRatio;
    const discount = item.discountAmount ? Math.max(0, item.discountAmount.toNumber()) * fxRatio : 0;
    totalDiscountsSaved += discount;

    const productName = item.product?.name ?? item.rawName;
    const productKey = item.productId ?? `raw:${item.rawName.toLowerCase()}`;
    const itemUnit = item.product?.defaultUnit ?? item.unit ?? null;
    const itemQty = item.normalizedQuantity ?? item.quantity ?? 1;
    const existing = productAgg.get(productKey);
    if (!existing) {
      productAgg.set(productKey, {
        name: productName,
        totalSpent: spent,
        itemCount: 1,
        totalQuantity: itemQty,
        unit: itemUnit,
        unitMismatch: false,
      });
    } else {
      existing.totalSpent += spent;
      existing.itemCount += 1;
      if (!existing.unitMismatch) {
        if (itemUnit !== existing.unit) {
          existing.unitMismatch = true;
          existing.totalQuantity = 0;
          existing.unit = null;
        } else {
          existing.totalQuantity += itemQty;
        }
      }
    }

    if (item.brand?.trim()) {
      const bKey = item.normalizedBrand || item.brand.trim().toLowerCase();
      const bEntry = brandAgg.get(bKey) ?? { name: item.brand.trim(), totalSpent: 0, itemCount: 0 };
      bEntry.totalSpent += spent;
      bEntry.itemCount += 1;
      brandAgg.set(bKey, bEntry);
    }
  }

  const topProductRaw = [...productAgg.values()].sort((a, b) => b.itemCount - a.itemCount || b.totalSpent - a.totalSpent)[0] ?? null;
  const topBrandRaw = [...brandAgg.values()].sort((a, b) => b.totalSpent - a.totalSpent || b.itemCount - a.itemCount)[0] ?? null;

  const receipts: WrappedReceiptInsights = {
    totalItems: receiptRows.length,
    totalReceipts: receiptTxIds.size,
    totalDiscountsSaved: roundAmount(totalDiscountsSaved, decimals),
    topProduct: topProductRaw
      ? {
          name: topProductRaw.name,
          totalSpent: roundAmount(topProductRaw.totalSpent, decimals),
          itemCount: topProductRaw.itemCount,
          totalQuantity: Math.round(topProductRaw.totalQuantity * 100) / 100,
          unit: topProductRaw.unit,
        }
      : null,
    topBrand: topBrandRaw
      ? {
          name: topBrandRaw.name,
          totalSpent: roundAmount(topBrandRaw.totalSpent, decimals),
          itemCount: topBrandRaw.itemCount,
        }
      : null,
  };

  // Investments aggregation
  const portfolioIds = portfolios.map((p) => p.id);
  const investments: WrappedInvestmentInsights = {
    deposits: 0,
    withdrawals: 0,
    netDeposits: 0,
    dividends: 0,
    tradeCount: 0,
    topSecurity: null,
  };

  if (portfolioIds.length > 0) {
    const [transfers, invTxRows] = await Promise.all([
      PortfolioTransfers.findAll({
        where: {
          userId,
          isAdjustment: false,
          date: { [Op.gte]: from, [Op.lte]: to },
          [Op.or]: [
            { toPortfolioId: { [Op.in]: portfolioIds }, fromPortfolioId: null },
            { fromPortfolioId: { [Op.in]: portfolioIds }, toPortfolioId: null },
          ],
        },
        attributes: ['fromPortfolioId', 'toPortfolioId', 'refAmount'],
      }),
      InvestmentTransaction.findAll({
        where: {
          portfolioId: { [Op.in]: portfolioIds },
          date: { [Op.gte]: startInstant, [Op.lte]: endInstant },
        },
        include: [{ model: Securities, attributes: ['symbol', 'name'], required: false }],
        attributes: ['category', 'refAmount', 'securityId'],
      }),
    ]);

    let deposits = 0;
    let withdrawals = 0;
    for (const tr of transfers) {
      const val = Math.abs(tr.refAmount.toNumber());
      if (tr.toPortfolioId && !tr.fromPortfolioId) deposits += val;
      if (tr.fromPortfolioId && !tr.toPortfolioId) withdrawals += val;
    }

    let dividends = 0;
    let tradeCount = 0;
    const secAgg = new Map<string, { symbol: string; name: string; tradeCount: number }>();
    for (const tx of invTxRows) {
      if (tx.category === INVESTMENT_TRANSACTION_CATEGORY.dividend) {
        dividends += Math.abs(tx.refAmount.toNumber());
      } else if (
        tx.category === INVESTMENT_TRANSACTION_CATEGORY.buy ||
        tx.category === INVESTMENT_TRANSACTION_CATEGORY.sell
      ) {
        tradeCount += 1;
        const symbol = tx.security?.symbol ?? 'UNKNOWN';
        const name = tx.security?.name ?? symbol;
        const entry = secAgg.get(tx.securityId) ?? { symbol, name, tradeCount: 0 };
        entry.tradeCount += 1;
        secAgg.set(tx.securityId, entry);
      }
    }

    investments.deposits = roundAmount(deposits, decimals);
    investments.withdrawals = roundAmount(withdrawals, decimals);
    investments.netDeposits = roundAmount(deposits - withdrawals, decimals);
    investments.dividends = roundAmount(dividends, decimals);
    investments.tradeCount = tradeCount;
    investments.topSecurity = [...secAgg.values()].sort((a, b) => b.tradeCount - a.tradeCount)[0] ?? null;
  }

  const activeDays = activeDaySet.size;
  const noSpendDays = Math.max(0, daysInPeriod - activeDays);

  return {
    year,
    currencyCode,
    totalIncome: rIncome,
    totalExpense: rExpense,
    netSavings,
    savingsRate,
    transactionCount: rows.length,
    activeDays,
    noSpendDays,
    daysInPeriod,
    averageDailyExpense: roundAmount(rExpense / daysInPeriod, decimals),
    biggestSpendingDay,
    largestExpense,
    bestSavingMonth,
    highestSpendingMonth,
    monthly,
    topCategories,
    topPayees,
    receipts,
    investments,
  };
};
