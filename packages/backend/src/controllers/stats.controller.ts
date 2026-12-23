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
import { getDataQualityReport } from '@services/stats/reports/data-quality.report';
import { getEarliestTransactionDateReport } from '@services/stats/reports/earliest-transaction-date.report';
import { getWrappedReport } from '@services/stats/reports/wrapped.report';
import { runSimulatorReport } from '@services/stats/reports/simulator.report';
import { getBehaviorReport } from '@services/stats/reports/behavior.report';
import {
  getGeoMapReport,
  updateGeoPayeeLocationService,
  updateGeoTransactionLocationService,
} from '@services/stats/reports/geo-map.report';
import { getUserSettings } from '@services/user-settings/get-user-settings';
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

const simulatorEventSchema = z.discriminatedUnion('kind', [
  z.object({
    id: z.string().min(1),
    name: z.string().min(1).max(120),
    kind: z.literal('one_time'),
    monthOffset: z.coerce.number().int().min(0).max(60),
    amount: z.coerce.number().min(-1_000_000_000).max(1_000_000_000),
  }),
  z.object({
    id: z.string().min(1),
    name: z.string().min(1).max(120),
    kind: z.literal('recurring'),
    startMonth: z.coerce.number().int().min(1).max(60),
    endMonth: z.coerce.number().int().min(1).max(60).nullable().optional(),
    monthlyAmount: z.coerce.number().min(-100_000_000).max(100_000_000),
  }),
  z.object({
    id: z.string().min(1),
    name: z.string().min(1).max(120),
    kind: z.literal('loan'),
    startMonth: z.coerce.number().int().min(1).max(60),
    principal: z.coerce.number().min(0).max(1_000_000_000),
    downPayment: z.coerce.number().min(0).max(1_000_000_000),
    annualRatePct: z.coerce.number().min(0).max(100),
    termMonths: z.coerce.number().int().min(1).max(360),
  }),
  z.object({
    id: z.string().min(1),
    name: z.string().min(1).max(120),
    kind: z.literal('income_pause'),
    startMonth: z.coerce.number().int().min(1).max(60),
    durationMonths: z.coerce.number().int().min(1).max(60),
    incomeDropPct: z.coerce.number().min(0).max(100),
  }),
]);

const simulatorSchema = z.object({
  body: z.object({
    horizonMonths: z.coerce.number().int().min(6).max(60).optional(),
    simulations: z.coerce.number().int().min(100).max(2000).optional(),
    safetyBuffer: z.coerce.number().min(-1_000_000_000).max(1_000_000_000).optional(),
    annualInflationPct: z.coerce.number().min(-20).max(100).optional(),
    annualReturnPct: z.coerce.number().min(-50).max(100).optional(),
    annualVolatilityPct: z.coerce.number().min(0).max(100).optional(),
    wantAdjustmentPct: z.coerce.number().min(-100).max(200).optional(),
    incomeAdjustmentPct: z.coerce.number().min(-100).max(200).optional(),
    events: z.array(simulatorEventSchema).max(25).optional(),
  }),
});

export const runSimulator = createController(simulatorSchema, async ({ user, body, req }) => ({
  data: await runSimulatorReport({
    userId: user.id,
    timezone: await requestTimezone({ req }),
    ...body,
  }),
}));

const behaviorSchema = z.object({
  query: z.object({
    period: z.enum(['3m', '6m', '1y', 'all']).optional(),
  }),
});

export const getBehavior = createController(behaviorSchema, async ({ user, query, req }) => ({
  data: await getBehaviorReport({
    userId: user.id,
    period: query.period,
    timezone: await requestTimezone({ req }),
  }),
}));

const geoMapSchema = z.object({
  query: z.object({
    period: z.enum(['3m', '6m', '1y', 'all']).optional(),
  }),
});

export const getGeoMap = createController(geoMapSchema, async ({ user, query, req }) => ({
  data: await getGeoMapReport({
    userId: user.id,
    period: query.period,
    timezone: await requestTimezone({ req }),
  }),
}));

const updateGeoPayeeSchema = z.object({
  params: z.object({ payeeId: z.string().uuid() }),
  body: z.object({
    latitude: z.number().min(-90).max(90).nullable(),
    longitude: z.number().min(-180).max(180).nullable(),
    isOnline: z.boolean().optional(),
  }),
});

export const updateGeoPayeeLocation = createController(updateGeoPayeeSchema, async ({ user, params, body }) => ({
  data: await updateGeoPayeeLocationService({
    userId: user.id,
    payeeId: params.payeeId,
    latitude: body.latitude,
    longitude: body.longitude,
    isOnline: body.isOnline,
  }),
}));

const updateGeoTxSchema = z.object({
  params: z.object({ txId: z.string().uuid() }),
  body: z.object({
    latitude: z.number().min(-90).max(90).nullable(),
    longitude: z.number().min(-180).max(180).nullable(),
  }),
});

export const updateGeoTransactionLocation = createController(updateGeoTxSchema, async ({ user, params, body }) => ({
  data: await updateGeoTransactionLocationService({
    userId: user.id,
    txId: params.txId,
    latitude: body.latitude,
    longitude: body.longitude,
  }),
}));

const geocodeGeoMapSchema = z.object({
  query: z.object({
    q: z.string().trim().min(1).max(200),
    countrycodes: z.string().max(60).optional(),
  }),
});

export const geocodeGeoMap = createController(geocodeGeoMapSchema, async ({ user, query }) => {
  const results: Array<{ display_name: string; lat: string; lon: string }> = [];
  const userSettings = await getUserSettings({ userId: user.id });
  const googleKey = userSettings.googleMapsApiKey?.trim() || process.env.GOOGLE_MAPS_API_KEY?.trim();
  let provider: 'google' | 'osm' = 'osm';
  let googleError: string | null = null;

  if (googleKey) {
    // 1. Places API (New)
    try {
      const res = await fetch('https://places.googleapis.com/v1/places:searchText', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': googleKey,
          'X-Goog-FieldMask': 'places.displayName,places.formattedAddress,places.location',
        },
        body: JSON.stringify({
          textQuery: query.q,
          languageCode: 'hu',
          pageSize: 5,
        }),
        signal: AbortSignal.timeout(6000),
      });
      const json = (await res.json()) as {
        error?: { message?: string };
        places?: Array<{
          displayName?: { text?: string };
          formattedAddress?: string;
          location?: { latitude?: number; longitude?: number };
        }>;
      };
      if (res.ok && json.places?.length) {
        for (const item of json.places.slice(0, 5)) {
          const lat = item.location?.latitude;
          const lng = item.location?.longitude;
          if (typeof lat === 'number' && typeof lng === 'number') {
            const name = item.displayName?.text;
            const addr = item.formattedAddress;
            const label =
              name && addr && !addr.startsWith(name) ? `${name}, ${addr}` : addr ?? name ?? `${lat}, ${lng}`;
            results.push({ display_name: label, lat: String(lat), lon: String(lng) });
          }
        }
        if (results.length) provider = 'google';
      } else if (json.error?.message) {
        googleError = json.error.message;
      }
    } catch {
      // Fallback below
    }

    // 2. Legacy Places Text Search
    if (results.length === 0) {
      try {
        const placesUrl = new URL('https://maps.googleapis.com/maps/api/place/textsearch/json');
        placesUrl.searchParams.set('query', query.q);
        placesUrl.searchParams.set('language', 'hu');
        placesUrl.searchParams.set('key', googleKey);

        const res = await fetch(placesUrl.toString(), { signal: AbortSignal.timeout(6000) });
        if (res.ok) {
          const json = (await res.json()) as {
            status?: string;
            error_message?: string;
            results?: Array<{
              name?: string;
              formatted_address?: string;
              geometry?: { location?: { lat?: number; lng?: number } };
            }>;
          };
          if (json.status === 'OK' && json.results?.length) {
            for (const item of json.results.slice(0, 5)) {
              const lat = item.geometry?.location?.lat;
              const lng = item.geometry?.location?.lng;
              if (typeof lat === 'number' && typeof lng === 'number') {
                const label =
                  item.name && item.formatted_address && !item.formatted_address.startsWith(item.name)
                    ? `${item.name}, ${item.formatted_address}`
                    : item.formatted_address ?? item.name ?? `${lat}, ${lng}`;
                results.push({ display_name: label, lat: String(lat), lon: String(lng) });
              }
            }
            if (results.length) {
              provider = 'google';
              googleError = null;
            }
          } else if (json.error_message) {
            googleError = json.error_message;
          }
        }
      } catch {
        // Fallback below
      }
    }

    // 3. Google Geocoding API
    if (results.length === 0) {
      try {
        const geoUrl = new URL('https://maps.googleapis.com/maps/api/geocode/json');
        geoUrl.searchParams.set('address', query.q);
        geoUrl.searchParams.set('language', 'hu');
        geoUrl.searchParams.set('key', googleKey);

        const res = await fetch(geoUrl.toString(), { signal: AbortSignal.timeout(6000) });
        if (res.ok) {
          const json = (await res.json()) as {
            status?: string;
            error_message?: string;
            results?: Array<{
              formatted_address?: string;
              geometry?: { location?: { lat?: number; lng?: number } };
            }>;
          };
          if (json.status === 'OK' && json.results?.length) {
            for (const item of json.results.slice(0, 5)) {
              const lat = item.geometry?.location?.lat;
              const lng = item.geometry?.location?.lng;
              if (typeof lat === 'number' && typeof lng === 'number') {
                results.push({
                  display_name: item.formatted_address ?? `${lat}, ${lng}`,
                  lat: String(lat),
                  lon: String(lng),
                });
              }
            }
            if (results.length) {
              provider = 'google';
              googleError = null;
            }
          } else if (json.error_message && !googleError) {
            googleError = json.error_message;
          }
        }
      } catch {
        // Fallback to OSM below
      }
    }
  }

  if (results.length === 0) {
    try {
      const url = new URL('https://nominatim.openstreetmap.org/search');
      url.searchParams.set('format', 'json');
      url.searchParams.set('limit', '5');
      url.searchParams.set('q', query.q);
      if (query.countrycodes) url.searchParams.set('countrycodes', query.countrycodes);

      const res = await fetch(url.toString(), {
        headers: {
          'User-Agent': 'MoneyMatter-GeoMap/1.0 (self-hosted personal finance)',
          'Accept-Language': 'hu,en',
        },
        signal: AbortSignal.timeout(6000),
      });
      if (res.ok) {
        const items = (await res.json()) as Array<{ display_name?: string; lat?: string; lon?: string }>;
        for (const item of items) {
          if (item.display_name && item.lat && item.lon) {
            results.push({ display_name: item.display_name, lat: item.lat, lon: item.lon });
          }
        }
      }
    } catch {
      // Fallback to Photon below
    }
  }

  if (results.length === 0) {
    try {
      const photonUrl = new URL('https://photon.komoot.io/api/');
      photonUrl.searchParams.set('q', query.q);
      photonUrl.searchParams.set('limit', '5');
      const res = await fetch(photonUrl.toString(), {
        headers: { 'User-Agent': 'MoneyMatter-GeoMap/1.0' },
        signal: AbortSignal.timeout(6000),
      });
      if (res.ok) {
        const json = (await res.json()) as {
          features?: Array<{
            geometry?: { coordinates?: [number, number] };
            properties?: { name?: string; city?: string; street?: string; housenumber?: string; country?: string };
          }>;
        };
        for (const f of json.features ?? []) {
          const coords = f.geometry?.coordinates;
          if (!coords || coords.length < 2) continue;
          const [lon, lat] = coords;
          const p = f.properties ?? {};
          const parts = [p.name, p.street && p.housenumber ? `${p.street} ${p.housenumber}` : p.street, p.city, p.country].filter(Boolean);
          results.push({
            display_name: parts.length ? parts.join(', ') : `${lat.toFixed(5)}, ${lon.toFixed(5)}`,
            lat: String(lat),
            lon: String(lon),
          });
        }
      }
    } catch {
      // ignore fallback error
    }
  }

  return { data: { results, provider, googleError } };
});
