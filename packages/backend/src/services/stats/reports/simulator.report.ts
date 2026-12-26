import {
  ACCOUNT_CATEGORIES,
  ACCOUNT_STATUSES,
  type SimulatorCalibration,
  type SimulatorEvent,
  type SimulatorMonthPoint,
  type SimulatorRequest,
  type SimulatorResponse,
  SUBSCRIPTION_FREQUENCIES,
  SUBSCRIPTION_INTERVAL_UNITS,
  TRANSACTION_TYPES,
} from '@bt/shared/types';
import { toUtcDateString, toZonedDateString } from '@common/utils/date';
import { CacheClient } from '@js/utils/cache';
import Accounts from '@models/accounts.model';
import Subscriptions from '@models/subscriptions.model';
import Tags from '@models/tags.model';
import TransactionTags from '@models/transaction-tags.model';
import { getBaseCurrency } from '@models/users-currencies.model';
import { getPortfolioSummaries } from '@services/investments/portfolios/get-portfolio-summaries.service';
import { getAccessibleAccountIdsForUser } from '@services/sharing/auth/get-accessible-account-ids.service';
import { statsTransactions } from '@services/stats/stats-transactions';
import { getExchangeRate } from '@services/user-exchange-rate/get-exchange-rate.service';
import { Op } from 'sequelize';

interface RunSimulatorParams extends SimulatorRequest {
  userId: number;
  timezone?: string;
}

const DEFAULT_HORIZON_MONTHS = 36;
const DEFAULT_SIMULATIONS = 800;
const DEFAULT_INFLATION_PCT = 5;
const DEFAULT_RETURN_PCT = 7;
const DEFAULT_VOLATILITY_PCT = 12;

const simulatorCalibrationCache = new CacheClient<SimulatorCalibration>({
  logPrefix: 'SimulatorCalibration',
  ttl: 60,
  parseJson: true,
});

const round2 = (value: number): number => Math.round(value * 100) / 100;

/** Deterministic PRNG (Mulberry32) for Common Random Numbers variance reduction. */
const createRng = (seed: number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

/** Box-Muller standard normal sampler N(0, 1). */
const createNormalSampler = (seed: number) => {
  const nextUniform = createRng(seed);
  let spare: number | null = null;
  return () => {
    if (spare !== null) {
      const value = spare;
      spare = null;
      return value;
    }
    let u = 0;
    let v = 0;
    while (u <= 1e-12) u = nextUniform();
    while (v <= 1e-12) v = nextUniform();
    const mag = Math.sqrt(-2.0 * Math.log(u));
    spare = mag * Math.sin(2.0 * Math.PI * v);
    return mag * Math.cos(2.0 * Math.PI * v);
  };
};

const meanAndStd = (values: number[]): { mean: number; std: number } => {
  if (values.length === 0) return { mean: 0, std: 0 };
  const mean = values.reduce((acc, v) => acc + v, 0) / values.length;
  if (values.length < 2) return { mean, std: mean * 0.1 };
  const variance = values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (values.length - 1);
  return { mean, std: Math.sqrt(variance) };
};

const percentile = (sorted: number[], p: number): number => {
  if (sorted.length === 0) return 0;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (idx - lo);
};

const subscriptionMonthlyFactor = (
  frequency: SUBSCRIPTION_FREQUENCIES,
  intervalUnit?: SUBSCRIPTION_INTERVAL_UNITS | null,
  intervalCount?: number | null,
): number => {
  switch (frequency) {
    case SUBSCRIPTION_FREQUENCIES.weekly:
      return 52 / 12;
    case SUBSCRIPTION_FREQUENCIES.biweekly:
      return 26 / 12;
    case SUBSCRIPTION_FREQUENCIES.semiMonthly:
      return 2;
    case SUBSCRIPTION_FREQUENCIES.monthly:
      return 1;
    case SUBSCRIPTION_FREQUENCIES.quarterly:
      return 1 / 3;
    case SUBSCRIPTION_FREQUENCIES.semiAnnual:
      return 1 / 6;
    case SUBSCRIPTION_FREQUENCIES.annual:
      return 1 / 12;
    case SUBSCRIPTION_FREQUENCIES.custom: {
      const count = Math.max(1, intervalCount ?? 1);
      switch (intervalUnit) {
        case SUBSCRIPTION_INTERVAL_UNITS.day:
          return 365.25 / 12 / count;
        case SUBSCRIPTION_INTERVAL_UNITS.week:
          return (52 / 12) / count;
        case SUBSCRIPTION_INTERVAL_UNITS.month:
          return 1 / count;
        case SUBSCRIPTION_INTERVAL_UNITS.year:
          return 1 / (12 * count);
        default:
          return 1;
      }
    }
    default:
      return 1;
  }
};

const monthlyLoanPayment = (principal: number, annualRatePct: number, termMonths: number): number => {
  if (principal <= 0 || termMonths <= 0) return 0;
  const r = annualRatePct / 100 / 12;
  if (r <= 0) return principal / termMonths;
  return (principal * r) / (1 - (1 + r) ** -termMonths);
};

interface SimulationCoreOptions {
  calibration: SimulatorCalibration;
  horizonMonths: number;
  simulations: number;
  safetyBuffer: number;
  annualInflationPct: number;
  annualReturnPct: number;
  annualVolatilityPct: number;
  wantAdjustmentPct: number;
  incomeAdjustmentPct: number;
  events: SimulatorEvent[];
  extraMonthlyExpense?: number;
  breachOnly?: boolean;
}

const runTrials = ({
  calibration,
  horizonMonths,
  simulations,
  safetyBuffer,
  annualInflationPct,
  annualReturnPct,
  annualVolatilityPct,
  wantAdjustmentPct,
  incomeAdjustmentPct,
  events,
  extraMonthlyExpense = 0,
  breachOnly = false,
}: SimulationCoreOptions) => {
  const cashMatrix: number[][] = breachOnly ? [] : Array.from({ length: horizonMonths + 1 }, () => []);
  const netWorthMatrix: number[][] = breachOnly ? [] : Array.from({ length: horizonMonths + 1 }, () => []);
  const monthBreaches = breachOnly ? [] : new Array<number>(horizonMonths + 1).fill(0);
  let everBreachedCount = 0;

  const baseIncomeMult = Math.max(0, 1 + incomeAdjustmentPct / 100);
  const wantMult = Math.max(0, 1 + wantAdjustmentPct / 100);
  const meanMonthlyReturn = annualReturnPct / 100 / 12;
  const monthlyVolatility = annualVolatilityPct / 100 / Math.sqrt(12);

  // Precompute per-month deterministic event cashflows and income-pause multipliers
  const eventCashFlow = new Array<number>(horizonMonths + 1).fill(0);
  const incomePauseMult = new Array<number>(horizonMonths + 1).fill(1);

  for (const event of events) {
    if (event.kind === 'one_time') {
      if (event.monthOffset >= 0 && event.monthOffset <= horizonMonths) {
        eventCashFlow[event.monthOffset]! += event.amount;
      }
    } else if (event.kind === 'recurring') {
      const start = Math.max(1, event.startMonth);
      const end = event.endMonth != null ? Math.min(horizonMonths, event.endMonth) : horizonMonths;
      for (let m = start; m <= end; m++) {
        eventCashFlow[m]! += event.monthlyAmount;
      }
    } else if (event.kind === 'loan') {
      const start = Math.max(1, event.startMonth);
      const principal = Math.max(0, event.principal);
      const downPayment = Math.min(principal, Math.max(0, event.downPayment));
      if (start <= horizonMonths) {
        eventCashFlow[start]! -= downPayment;
      }
      const financed = Math.max(0, principal - downPayment);
      const pmt = monthlyLoanPayment(financed, event.annualRatePct, event.termMonths);
      const end = Math.min(horizonMonths, start + Math.max(1, event.termMonths) - 1);
      for (let m = start; m <= end; m++) {
        eventCashFlow[m]! -= pmt;
      }
    } else if (event.kind === 'income_pause') {
      const start = Math.max(1, event.startMonth);
      const end = Math.min(horizonMonths, start + Math.max(1, event.durationMonths) - 1);
      const factor = Math.max(0, 1 - Math.min(100, Math.max(0, event.incomeDropPct)) / 100);
      for (let m = start; m <= end; m++) {
        incomePauseMult[m]! *= factor;
      }
    }
  }

  const nextNormal = createNormalSampler(0x5f3759df);

  for (let s = 0; s < simulations; s++) {
    let cash = calibration.startingCash + (eventCashFlow[0] ?? 0);
    let investments = calibration.startingInvestments;
    let breached = cash < safetyBuffer;

    if (!breachOnly) {
      cashMatrix[0]!.push(cash);
      netWorthMatrix[0]!.push(cash + investments);
      if (breached) monthBreaches[0]! += 1;
    }

    for (let m = 1; m <= horizonMonths; m++) {
      const inflationFactor = (1 + annualInflationPct / 100) ** (m / 12);
      const zInc = nextNormal();
      const zNeed = nextNormal();
      const zWant = nextNormal();
      const zOther = nextNormal();
      const zInv = nextNormal();

      const monthlyIncome = Math.max(
        0,
        (calibration.avgMonthlyIncome + zInc * calibration.stdMonthlyIncome) *
          baseIncomeMult *
          incomePauseMult[m]!,
      );
      const needSpend = Math.max(
        0,
        (calibration.avgMonthlyNeedExpense + zNeed * calibration.stdMonthlyNeedExpense) * inflationFactor,
      );
      const wantSpend = Math.max(
        0,
        (calibration.avgMonthlyWantExpense + zWant * calibration.stdMonthlyWantExpense) *
          wantMult *
          inflationFactor,
      );
      const otherSpend = Math.max(
        0,
        (calibration.avgMonthlyOtherExpense + zOther * calibration.stdMonthlyOtherExpense) * inflationFactor,
      );

      cash +=
        monthlyIncome -
        (needSpend + wantSpend + otherSpend + extraMonthlyExpense) +
        (eventCashFlow[m] ?? 0);

      if (!breachOnly && investments > 0) {
        const ret = meanMonthlyReturn + zInv * monthlyVolatility;
        investments = Math.max(0, investments * (1 + ret));
      }

      if (cash < safetyBuffer) {
        breached = true;
        if (!breachOnly) monthBreaches[m]! += 1;
      }

      if (!breachOnly) {
        cashMatrix[m]!.push(cash);
        netWorthMatrix[m]!.push(cash + investments);
      }
    }

    if (breached) everBreachedCount += 1;
  }

  return {
    cashMatrix,
    netWorthMatrix,
    monthBreaches,
    everBreachPct: round2((everBreachedCount / simulations) * 100),
  };
};

export const runSimulatorReport = async ({
  userId,
  timezone = 'UTC',
  horizonMonths: rawHorizon,
  simulations: rawSimulations,
  safetyBuffer: rawSafetyBuffer,
  annualInflationPct = DEFAULT_INFLATION_PCT,
  annualReturnPct = DEFAULT_RETURN_PCT,
  annualVolatilityPct = DEFAULT_VOLATILITY_PCT,
  wantAdjustmentPct = 0,
  incomeAdjustmentPct = 0,
  events = [],
}: RunSimulatorParams): Promise<SimulatorResponse> => {
  const horizonMonths = Math.max(6, Math.min(60, Math.round(rawHorizon ?? DEFAULT_HORIZON_MONTHS)));
  const simulations = Math.max(100, Math.min(2000, Math.round(rawSimulations ?? DEFAULT_SIMULATIONS)));

  const now = new Date();
  const todayStr = toZonedDateString({ date: now, timezone });
  const [baseYearStr, baseMonthStr] = todayStr.split('-');
  const baseYear = Number(baseYearStr);
  const baseMonthIndex = Number(baseMonthStr) - 1;
  const monthKeyAtOffset = (offsetMonths: number): string =>
    toUtcDateString(new Date(Date.UTC(baseYear, baseMonthIndex + offsetMonths, 1))).slice(0, 7);
  // Use up to 12 complete past months (exclude the current partial month from calibration)
  const lookbackStart = `${monthKeyAtOffset(-12)}-01`;
  const currentMonthKey = todayStr.slice(0, 7);

  const accessibleAccountIdsPromise = getAccessibleAccountIdsForUser({ userId });

  const calibrationCacheKey = `sim_calibration:${userId}:${timezone}`;
  let calibration = await simulatorCalibrationCache.read(calibrationCacheKey);

  if (!calibration) {
    const [accessibleAccountIds, baseCurrency, portfolios, tags, subscriptions, txResult] = await Promise.all([
      accessibleAccountIdsPromise,
      getBaseCurrency({ userId }),
      getPortfolioSummaries({ userId }).catch(() => []),
      Tags.findAll({ where: { userId }, attributes: ['id', 'name'], raw: true }),
      Subscriptions.findAll({ where: { userId, isActive: true }, raw: true }),
      statsTransactions({
        access: { accessibleTo: userId },
        planned: 'exclude',
        refunds: 'ignore',
        loanPrincipal: 'gross',
        transfers: 'exclude',
        window: { from: lookbackStart, to: todayStr, timezone },
        where: {
          transactionType: {
            [Op.in]: [TRANSACTION_TYPES.income, TRANSACTION_TYPES.expense],
          },
        },
        attributes: ['id', 'time', 'refAmount', 'transactionType'],
      }),
    ]);

    const liquidAccounts =
      accessibleAccountIds.length > 0
        ? await Accounts.findAll({
            where: {
              id: { [Op.in]: accessibleAccountIds },
              status: ACCOUNT_STATUSES.active,
              excludeFromStats: false,
              accountCategory: {
                [Op.in]: [
                  ACCOUNT_CATEGORIES.general,
                  ACCOUNT_CATEGORIES.cash,
                  ACCOUNT_CATEGORIES.currentAccount,
                  ACCOUNT_CATEGORIES.saving,
                ],
              },
            },
            attributes: ['id', 'refCurrentBalance'],
          })
        : [];

    const startingCash = round2(
      liquidAccounts.reduce((sum, acc) => sum + acc.refCurrentBalance.toNumber(), 0),
    );
    const startingInvestments = round2(
      portfolios.reduce((sum, p) => sum + (Number(p.totalPortfolioValueInBaseCurrency) || 0), 0),
    );
    const startingNetWorth = round2(startingCash + startingInvestments);

    const needTagIds = new Set(
      tags
        .filter((t) => {
          const lower = t.name.trim().toLowerCase();
          return lower === 'need' || lower === 'must';
        })
        .map((t) => t.id),
    );
    const wantTagIds = new Set(
      tags.filter((t) => t.name.trim().toLowerCase() === 'want').map((t) => t.id),
    );

    const txIds = txResult.rows.map((r) => r.id);
    const txTagRows =
      txIds.length > 0 && (needTagIds.size > 0 || wantTagIds.size > 0)
        ? await TransactionTags.findAll({
            where: { transactionId: { [Op.in]: txIds } },
            attributes: ['transactionId', 'tagId'],
            raw: true,
          })
        : [];

    const txKindMap = new Map<string, 'need' | 'want'>();
    for (const row of txTagRows) {
      if (needTagIds.has(row.tagId)) txKindMap.set(row.transactionId, 'need');
      else if (wantTagIds.has(row.tagId) && !txKindMap.has(row.transactionId)) {
        txKindMap.set(row.transactionId, 'want');
      }
    }

    const monthBuckets = new Map<
      string,
      { income: number; need: number; want: number; other: number }
    >();
    for (let i = 12; i >= 1; i--) {
      monthBuckets.set(monthKeyAtOffset(-i), {
        income: 0,
        need: 0,
        want: 0,
        other: 0,
      });
    }

    for (const row of txResult.rows) {
      const dateStr = toZonedDateString({ date: new Date(row.time), timezone });
      const monthKey = dateStr.slice(0, 7);
      if (monthKey === currentMonthKey) continue;
      const bucket = monthBuckets.get(monthKey);
      if (!bucket) continue;

      const amount = Math.abs(row.refAmount.toNumber());
      if (row.transactionType === TRANSACTION_TYPES.income) {
        bucket.income += amount;
      } else {
        const kind = txKindMap.get(row.id);
        if (kind === 'need') bucket.need += amount;
        else if (kind === 'want') bucket.want += amount;
        else bucket.other += amount;
      }
    }

    // Only count months from first non-zero month onward so brand-new users aren't diluted by empty months
    const allMonths = Array.from(monthBuckets.values());
    const firstActiveIdx = allMonths.findIndex(
      (b) => b.income > 0 || b.need > 0 || b.want > 0 || b.other > 0,
    );
    const activeMonths = firstActiveIdx >= 0 ? allMonths.slice(firstActiveIdx) : allMonths.slice(-1);

    const incomeStats = meanAndStd(activeMonths.map((b) => b.income));
    const needStats = meanAndStd(activeMonths.map((b) => b.need));
    const wantStats = meanAndStd(activeMonths.map((b) => b.want));
    const otherStats = meanAndStd(activeMonths.map((b) => b.other));

    const baseCode = (baseCurrency?.currencyCode ?? 'EUR').toUpperCase();
    const distinctSubCurrencies = Array.from(
      new Set(
        subscriptions
          .map((s) => s.expectedCurrencyCode?.toUpperCase())
          .filter((c): c is string => Boolean(c) && c !== baseCode),
      ),
    );
    const subRateByCurrency = new Map<string, number>();
    if (distinctSubCurrencies.length > 0) {
      const rates = await Promise.all(
        distinctSubCurrencies.map(async (code) => {
          try {
            const res = await getExchangeRate({
              userId,
              date: now,
              baseCode: code,
              quoteCode: baseCode,
            });
            return [code, res.rate] as const;
          } catch {
            return [code, 1] as const;
          }
        }),
      );
      for (const [code, rate] of rates) {
        subRateByCurrency.set(code, rate);
      }
    }

    let recurringMonthlyNet = 0;
    for (const sub of subscriptions) {
      const amt = sub.expectedAmount ? Math.abs(Number(sub.expectedAmount)) : 0;
      if (!amt) continue;
      const subCode = (sub.expectedCurrencyCode ?? baseCode).toUpperCase();
      const fxRate = subCode === baseCode ? 1 : (subRateByCurrency.get(subCode) ?? 1);
      const monthly =
        amt *
        fxRate *
        subscriptionMonthlyFactor(sub.frequency, sub.intervalUnit, sub.intervalCount);
      recurringMonthlyNet += sub.transactionType === TRANSACTION_TYPES.income ? monthly : -monthly;
    }

    calibration = {
      currencyCode: baseCurrency?.currencyCode ?? 'EUR',
      monthsAnalyzed: activeMonths.length,
      startingCash,
      startingInvestments,
      startingNetWorth,
      avgMonthlyIncome: round2(incomeStats.mean),
      stdMonthlyIncome: round2(incomeStats.std),
      avgMonthlyNeedExpense: round2(needStats.mean),
      stdMonthlyNeedExpense: round2(needStats.std),
      avgMonthlyWantExpense: round2(wantStats.mean),
      stdMonthlyWantExpense: round2(wantStats.std),
      avgMonthlyOtherExpense: round2(otherStats.mean),
      stdMonthlyOtherExpense: round2(otherStats.std),
      recurringMonthlyNet: round2(recurringMonthlyNet),
      recurringItemsCount: subscriptions.length,
    };

    await simulatorCalibrationCache.write({ key: calibrationCacheKey, value: calibration });
  }

  const safetyBuffer = round2(rawSafetyBuffer ?? 0);

  const [baseline, scenario] = [
    runTrials({
      calibration,
      horizonMonths,
      simulations,
      safetyBuffer,
      annualInflationPct,
      annualReturnPct,
      annualVolatilityPct,
      wantAdjustmentPct: 0,
      incomeAdjustmentPct: 0,
      events: [],
    }),
    runTrials({
      calibration,
      horizonMonths,
      simulations,
      safetyBuffer,
      annualInflationPct,
      annualReturnPct,
      annualVolatilityPct,
      wantAdjustmentPct,
      incomeAdjustmentPct,
      events,
    }),
  ];

  const series: SimulatorMonthPoint[] = [];
  let lowestCashP10 = Number.POSITIVE_INFINITY;
  let worstMonthOffset: number | null = null;
  let worstMonthLabel: string | null = null;

  for (let m = 0; m <= horizonMonths; m++) {
    const monthLabel = monthKeyAtOffset(m);
    const scenCash = [...scenario.cashMatrix[m]!].sort((a, b) => a - b);
    const scenNw = [...scenario.netWorthMatrix[m]!].sort((a, b) => a - b);
    const baseCash = [...baseline.cashMatrix[m]!].sort((a, b) => a - b);
    const baseNw = [...baseline.netWorthMatrix[m]!].sort((a, b) => a - b);

    const cashP10 = round2(percentile(scenCash, 0.1));
    if (cashP10 < lowestCashP10) {
      lowestCashP10 = cashP10;
      worstMonthOffset = m;
      worstMonthLabel = monthLabel;
    }

    series.push({
      monthOffset: m,
      monthLabel,
      cashP10,
      cashP50: round2(percentile(scenCash, 0.5)),
      cashP90: round2(percentile(scenCash, 0.9)),
      netWorthP10: round2(percentile(scenNw, 0.1)),
      netWorthP50: round2(percentile(scenNw, 0.5)),
      netWorthP90: round2(percentile(scenNw, 0.9)),
      baselineCashP50: round2(percentile(baseCash, 0.5)),
      baselineNetWorthP50: round2(percentile(baseNw, 0.5)),
      breachProbabilityPct: round2((scenario.monthBreaches[m]! / simulations) * 100),
    });
  }

  // Dynamically expand upper bound hi until breach > 5% (with safe cap), then binary search
  let lo = 0;
  let hi = Math.max(calibration.avgMonthlyIncome * 1.5, Math.max(0, calibration.startingCash) / 3, 1000);
  const MAX_SAFE_SPEND_CAP = 1_000_000_000;
  for (let expand = 0; expand < 12 && hi < MAX_SAFE_SPEND_CAP; expand++) {
    const probe = runTrials({
      calibration,
      horizonMonths,
      simulations: 200,
      safetyBuffer,
      annualInflationPct,
      annualReturnPct,
      annualVolatilityPct,
      wantAdjustmentPct,
      incomeAdjustmentPct,
      events,
      extraMonthlyExpense: hi,
      breachOnly: true,
    });
    if (probe.everBreachPct > 5) break;
    lo = hi;
    hi = Math.min(MAX_SAFE_SPEND_CAP, hi * 2);
  }
  for (let iter = 0; iter < 12; iter++) {
    const mid = (lo + hi) / 2;
    const probe = runTrials({
      calibration,
      horizonMonths,
      simulations: 200,
      safetyBuffer,
      annualInflationPct,
      annualReturnPct,
      annualVolatilityPct,
      wantAdjustmentPct,
      incomeAdjustmentPct,
      events,
      extraMonthlyExpense: mid,
      breachOnly: true,
    });
    if (probe.everBreachPct <= 5) lo = mid;
    else hi = mid;
  }

  const lastPoint = series[series.length - 1]!;

  return {
    calibration,
    horizonMonths,
    simulations,
    safetyBuffer,
    series,
    summary: {
      endingCashP50: lastPoint.cashP50,
      endingCashDeltaVsBaseline: round2(lastPoint.cashP50 - lastPoint.baselineCashP50),
      endingNetWorthP50: lastPoint.netWorthP50,
      endingNetWorthDeltaVsBaseline: round2(lastPoint.netWorthP50 - lastPoint.baselineNetWorthP50),
      breachProbabilityPct: scenario.everBreachPct,
      worstMonthOffset,
      worstMonthLabel,
      lowestCashP10: round2(lowestCashP10),
      safeExtraMonthlySpend: round2(lo),
    },
  };
};
