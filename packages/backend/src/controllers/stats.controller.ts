import {
  CASH_FLOW_GRANULARITIES,
  CUMULATIVE_METRICS,
  INVESTMENT_CONTRIBUTIONS_GRANULARITIES,
  NET_WORTH_DRIVERS_GRANULARITIES,
  NET_WORTH_HISTORY_GRANULARITIES,
  PIVOT_GRANULARITIES,
  PIVOT_MEASURES,
  PIVOT_ROW_DIMENSIONS,
  TRANSACTION_TYPES,
} from '@bt/shared/types';
import {
  booleanQuery,
  dateRange,
  optionalCommaSeparatedIds,
  recordId,
  withDateOrder,
} from '@common/lib/zod/custom-types';
import { requestTimezone } from '@controllers/helpers/request-timezone';
import { CacheClient } from '@js/utils/cache';
import { getBalanceHistoryReport } from '@services/stats/reports/balance-history.report';
import { getCashFlowReport } from '@services/stats/reports/cash-flow.report';
import { getCombinedBalanceHistoryReport } from '@services/stats/reports/combined-balance-history.report';
import { getCumulativeDataReport } from '@services/stats/reports/cumulative-data.report';
import { getDailyCalendarReport } from '@services/stats/reports/daily-calendar.report';
import { getDataQualityReport } from '@services/stats/reports/data-quality.report';
import { getEarliestTransactionDateReport } from '@services/stats/reports/earliest-transaction-date.report';
import { getWrappedReport } from '@services/stats/reports/wrapped.report';
import { getExpensesAmountForPeriodReport } from '@services/stats/reports/expenses-amount-for-period.report';
import { getInvestmentContributionsReport } from '@services/stats/reports/investment-contributions.report';
import { getLoanPrincipalOutOfSpendingReport } from '@services/stats/reports/loan-principal-out-of-spending.report';
import { getNetWorthDriversReport } from '@services/stats/reports/net-worth-drivers.report';
import { getNetWorthHistoryReport } from '@services/stats/reports/net-worth-history.report';
import { getPivotTableReport } from '@services/stats/reports/pivot.report';
import {
  getMonthlySpendingsByCategoriesReport,
  getSpendingsByCategoriesByTypeReport,
  getSpendingsByCategoriesReport,
} from '@services/stats/reports/spendings-by-categories.report';
import { getTotalBalanceReport } from '@services/stats/reports/total-balance.report';
import { getVentureContributionsReport } from '@services/stats/reports/venture-contributions.report';
import { createHash } from 'node:crypto';
import { z } from 'zod';

import { createController } from './helpers/controller-factory';

const STATS_CACHE_TTL_SECONDS = 30;
const statsCache = new CacheClient({ logPrefix: 'StatsCache', ttl: STATS_CACHE_TTL_SECONDS });

const cachedStatsReport = async <T>({
  report,
  userId,
  params,
  load,
}: {
  report: string;
  userId: number;
  params: unknown;
  load: () => Promise<T>;
}): Promise<T> => {
  if (process.env.NODE_ENV === 'test') {
    return load();
  }
  const digest = createHash('sha1').update(JSON.stringify(params)).digest('hex').slice(0, 16);
  const key = `stats:${report}:${userId}:${digest}`;
  const cached = await statsCache.read(key);
  if (cached !== null) {
    return cached as T;
  }
  const result = await load();
  await statsCache.write({ key, value: result });
  return result;
};

const statsScopeQuery = {
  accountIds: optionalCommaSeparatedIds(),
  payeeIds: optionalCommaSeparatedIds(),
  excludedPayeeIds: optionalCommaSeparatedIds(),
  tagIds: optionalCommaSeparatedIds(),
  excludedTagIds: optionalCommaSeparatedIds(),
};

const balanceHistorySchema = z.object({
  query: withDateOrder(z.object({ ...dateRange(), accountId: recordId().optional() })),
});

export const getBalanceHistory = createController(balanceHistorySchema, async ({ user, query, req }) => ({
  data: await getBalanceHistoryReport({ userId: user.id, ...query, timezone: await requestTimezone({ req }) }),
}));

const totalBalanceSchema = z.object({
  query: z.object({
    date: z.string(),
  }),
});

export const getTotalBalance = createController(totalBalanceSchema, async ({ user, query, req }) => ({
  data: await getTotalBalanceReport({ userId: user.id, date: query.date, timezone: await requestTimezone({ req }) }),
}));

const spendingsByCategoriesSchema = z.object({
  query: withDateOrder(
    z.object({
      ...dateRange(),
      accountId: z.string().optional(),
      ...statsScopeQuery,
      type: z.enum(Object.values(TRANSACTION_TYPES)).optional(),
      categoryIds: optionalCommaSeparatedIds(),
      excludedCategoryIds: optionalCommaSeparatedIds(),
      // When true, ignores `type` and returns per-category income + expense buckets in one response.
      groupByType: booleanQuery().optional(),
      excludePlanned: booleanQuery().optional(),
      includeRecurring: booleanQuery().optional(),
    }),
  ),
});

export const getSpendingsByCategories = createController(spendingsByCategoriesSchema, async ({ user, query, req }) => {
  const { groupByType, type: transactionType, ...filters } = query;
  const params = { userId: user.id, ...filters, timezone: await requestTimezone({ req }) };

  if (groupByType) {
    return {
      data: await cachedStatsReport({
        report: 'spendings-by-type',
        userId: user.id,
        params,
        load: () => getSpendingsByCategoriesByTypeReport(params),
      }),
    };
  }

  return {
    data: await cachedStatsReport({
      report: 'spendings',
      userId: user.id,
      params: { ...params, transactionType },
      load: () => getSpendingsByCategoriesReport({ ...params, transactionType }),
    }),
  };
});

const monthlySpendingsByCategoriesSchema = z.object({
  query: withDateOrder(
    z.object({
      ...dateRange({ required: true }),
      categoryIds: optionalCommaSeparatedIds(),
      excludePlanned: booleanQuery().optional(),
      includeRecurring: booleanQuery().optional(),
    }),
  ),
});

export const getMonthlySpendingsByCategories = createController(
  monthlySpendingsByCategoriesSchema,
  async ({ user, query, req }) => {
    const { from, to, categoryIds, excludePlanned, includeRecurring } = query;
    const params = {
      userId: user.id,
      from,
      to,
      categoryIds,
      excludePlanned,
      includeRecurring,
      timezone: await requestTimezone({ req }),
    };

    return {
      data: await cachedStatsReport({
        report: 'spendings-monthly',
        userId: user.id,
        params,
        load: () => getMonthlySpendingsByCategoriesReport(params),
      }),
    };
  },
);

const expensesAmountSchema = z.object({
  query: withDateOrder(
    z.object({
      ...dateRange(),
      accountId: z.string().optional(),
      excludedCategoryIds: optionalCommaSeparatedIds(),
      excludePlanned: booleanQuery().optional(),
    }),
  ),
});

export const getExpensesAmountForPeriod = createController(expensesAmountSchema, async ({ user, query, req }) => ({
  data: await getExpensesAmountForPeriodReport({ userId: user.id, ...query, timezone: await requestTimezone({ req }) }),
}));

const combinedBalanceHistorySchema = z.object({
  query: withDateOrder(z.object({ ...dateRange() })),
});

export const getCombinedBalanceHistory = createController(
  combinedBalanceHistorySchema,
  async ({ user, query, req }) => ({
    data: await getCombinedBalanceHistoryReport({
      userId: user.id,
      ...query,
      timezone: await requestTimezone({ req }),
    }),
  }),
);

const cashFlowSchema = z.object({
  query: withDateOrder(
    z.object({
      ...dateRange({ required: true }),
      granularity: z.enum(CASH_FLOW_GRANULARITIES),
      accountId: z.string().optional(),
      ...statsScopeQuery,
      categoryIds: optionalCommaSeparatedIds(),
      excludedCategoryIds: optionalCommaSeparatedIds(),
      excludePlanned: booleanQuery().optional(),
      includeRecurring: booleanQuery().optional(),
      alignToPayday: booleanQuery().optional(),
    }),
  ),
});

export const getCashFlow = createController(cashFlowSchema, async ({ user, query, req }) => {
  const params = { userId: user.id, ...query, timezone: await requestTimezone({ req }) };
  return {
    data: await cachedStatsReport({
      report: 'cash-flow',
      userId: user.id,
      params,
      load: () => getCashFlowReport(params),
    }),
  };
});

const netWorthDriversSchema = z.object({
  query: withDateOrder(
    z.object({
      ...dateRange({ required: true }),
      granularity: z.enum(NET_WORTH_DRIVERS_GRANULARITIES),
      // Scopes only the investment slice; ownership + enabled are re-enforced in the
      // service against the user's portfolios, so an unknown id is silently dropped.
      portfolioIds: optionalCommaSeparatedIds(),
    }),
  ),
});

export const getNetWorthDrivers = createController(netWorthDriversSchema, async ({ user, query, req }) => ({
  data: await getNetWorthDriversReport({ userId: user.id, ...query, timezone: await requestTimezone({ req }) }),
}));

const netWorthHistorySchema = z.object({
  query: withDateOrder(
    z.object({
      ...dateRange({ required: true }),
      granularity: z.enum(NET_WORTH_HISTORY_GRANULARITIES),
      // Off: asset accounts fold into `assets.cash`, the contract shipped iOS builds read.
      splitRealAssets: booleanQuery().optional(),
    }),
  ),
});

export const getNetWorthHistory = createController(netWorthHistorySchema, async ({ user, query, req }) => ({
  data: await getNetWorthHistoryReport({ userId: user.id, ...query, timezone: await requestTimezone({ req }) }),
}));

const investmentContributionsSchema = z.object({
  query: withDateOrder(
    z.object({
      ...dateRange({ required: true }),
      granularity: z.enum(INVESTMENT_CONTRIBUTIONS_GRANULARITIES),
      // Scopes only the contributions; ownership + enabled are re-enforced in the
      // service against the user's portfolios, so an unknown id is silently dropped.
      portfolioIds: optionalCommaSeparatedIds(),
    }),
  ),
});

export const getInvestmentContributions = createController(investmentContributionsSchema, async ({ user, query }) => ({
  data: await getInvestmentContributionsReport({ userId: user.id, ...query }),
}));

const ventureContributionsSchema = z.object({
  query: withDateOrder(z.object({ ...dateRange({ required: true }) })),
});

export const getVentureContributions = createController(ventureContributionsSchema, async ({ user, query }) => ({
  data: await getVentureContributionsReport({ userId: user.id, ...query }),
}));

const loanPrincipalOutOfSpendingSchema = z.object({
  query: withDateOrder(z.object({ ...dateRange({ required: true }) })),
});

export const getLoanPrincipalOutOfSpending = createController(
  loanPrincipalOutOfSpendingSchema,
  async ({ user, query }) => ({
    data: await getLoanPrincipalOutOfSpendingReport({ userId: user.id, ...query }),
  }),
);

const pivotReportSchema = z.object({
  query: withDateOrder(
    z.object({
      ...dateRange({ required: true }),
      granularity: z.enum(PIVOT_GRANULARITIES),
      rowDimension: z.enum(PIVOT_ROW_DIMENSIONS),
      measure: z.enum(PIVOT_MEASURES),
      accountIds: optionalCommaSeparatedIds(),
      categoryIds: optionalCommaSeparatedIds(),
      payeeIds: optionalCommaSeparatedIds(),
      includeTransfers: booleanQuery().optional(),
    }),
  ),
});

export const getPivotReport = createController(pivotReportSchema, async ({ user, query, req }) => ({
  data: await getPivotTableReport({ userId: user.id, ...query, timezone: await requestTimezone({ req }) }),
}));

export const getEarliestTransactionDate = createController(z.object({}), async ({ user }) => ({
  data: await getEarliestTransactionDateReport({ userId: user.id }),
}));

const cumulativeDataSchema = z.object({
  query: withDateOrder(
    z.object({
      ...dateRange({ required: true }),
      metric: z.enum(CUMULATIVE_METRICS),
      accountId: z.string().optional(),
      ...statsScopeQuery,
      categoryIds: optionalCommaSeparatedIds(),
      excludedCategoryIds: optionalCommaSeparatedIds(),
    }),
  ),
});

export const getCumulativeData = createController(cumulativeDataSchema, async ({ user, query, req }) => ({
  data: await getCumulativeDataReport({ userId: user.id, ...query, timezone: await requestTimezone({ req }) }),
}));

const dailyCalendarSchema = z.object({
  query: z.object({
    year: z.coerce.number().int().min(1970).max(2100),
    month: z.coerce.number().int().min(1).max(12),
    excludePlanned: booleanQuery().optional(),
    includeTransfers: booleanQuery().optional(),
  }),
});

export const getDailyCalendar = createController(dailyCalendarSchema, async ({ user, query, req }) => ({
  data: await getDailyCalendarReport({
    userId: user.id,
    ...query,
    timezone: await requestTimezone({ req }),
  }),
}));

const wrappedSchema = z.object({
  query: z.object({
    year: z.coerce.number().int().min(1970).max(2100),
  }),
});

export const getWrapped = createController(wrappedSchema, async ({ user, query, req }) => {
  const params = {
    userId: user.id,
    year: query.year,
    timezone: await requestTimezone({ req }),
  };
  return {
    data: await cachedStatsReport({
      report: 'wrapped',
      userId: user.id,
      params,
      load: () => getWrappedReport(params),
    }),
  };
});

const dataQualitySchema = z.object({
  query: z.object({
    receiptThreshold: z.coerce.number().min(0).max(100_000_000).optional(),
    strictDuplicates: booleanQuery().optional(),
    excludedCategoryIds: optionalCommaSeparatedIds(),
  }),
});

export const getDataQuality = createController(dataQualitySchema, async ({ user, query, req }) => {
  const params = {
    userId: user.id,
    receiptThreshold: query.receiptThreshold,
    strictDuplicates: query.strictDuplicates,
    excludedCategoryIds: query.excludedCategoryIds,
    timezone: await requestTimezone({ req }),
  };
  return {
    data: await cachedStatsReport({
      report: 'data-quality',
      userId: user.id,
      params,
      load: () => getDataQualityReport(params),
    }),
  };
});
