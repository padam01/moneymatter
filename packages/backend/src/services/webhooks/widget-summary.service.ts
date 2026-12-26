import {
  ACCOUNT_CATEGORIES,
  ACCOUNT_STATUSES,
  type RecordId,
  TRANSACTION_TYPES,
  WIDGET_SUMMARY_FIELDS,
  type WidgetBudgetLine,
  type WidgetBudgetSnapshot,
  type WidgetSummaryCard,
  type WidgetSummaryField,
  type WidgetSummaryResponse,
} from '@bt/shared/types';
import { getReportBaseCurrencyPrecision } from '@common/lib/currency-precision';
import { toZonedDateString } from '@common/utils/date';
import { Unauthorized } from '@js/errors';
import Accounts from '@models/accounts.model';
import BudgetPlans from '@models/budget-plans.model';
import TransactionWebhooks from '@models/transaction-webhooks.model';
import { findTransactions } from '@models/transactions-query';
import { getBaseCurrency } from '@models/users-currencies.model';
import { redisClient } from '@root/redis-client';
import { getPeriodView } from '@services/budget-plans/get-period-view';
import { listPeriods } from '@services/budget-plans/list-periods';
import { getPortfolioSummaries } from '@services/investments/portfolios/get-portfolio-summaries.service';
import { getAccessibleAccountIdsForUser } from '@services/sharing/auth/get-accessible-account-ids.service';
import { statsTransactions } from '@services/stats/stats-transactions';
import { getUserSettings } from '@services/user-settings/get-user-settings';
import crypto from 'node:crypto';
import { Op } from 'sequelize';

const CACHE_TTL_SECONDS = 60;

const DEFAULT_FIELDS: WidgetSummaryField[] = [
  'todayExpense',
  'monthIncome',
  'monthExpense',
  'monthNet',
  'liquidBalance',
  'portfolioValue',
  'netWorth',
  'budgetRemaining',
  'budgetUsagePct',
];

const FIELD_META: Record<WidgetSummaryField, { label: string; kind: 'currency' | 'percent' | 'count' }> = {
  todayExpense: { label: 'Today spent', kind: 'currency' },
  todayIncome: { label: 'Today income', kind: 'currency' },
  todayNet: { label: 'Today net', kind: 'currency' },
  monthIncome: { label: 'Month income', kind: 'currency' },
  monthExpense: { label: 'Month spent', kind: 'currency' },
  monthNet: { label: 'Month net', kind: 'currency' },
  savingsRate: { label: 'Savings rate', kind: 'percent' },
  liquidBalance: { label: 'Liquid balance', kind: 'currency' },
  portfolioValue: { label: 'Portfolio value', kind: 'currency' },
  netWorth: { label: 'Net worth', kind: 'currency' },
  activeAccountCount: { label: 'Active accounts', kind: 'count' },
  plannedDelta: { label: 'Pending planned', kind: 'currency' },
  budgetAssigned: { label: 'Budget assigned', kind: 'currency' },
  budgetSpent: { label: 'Budget spent', kind: 'currency' },
  budgetRemaining: { label: 'Budget left', kind: 'currency' },
  budgetUsagePct: { label: 'Budget used', kind: 'percent' },
  budgetReadyToAssign: { label: 'Ready to assign', kind: 'currency' },
};

const BUDGET_FIELDS = new Set<WidgetSummaryField>([
  'budgetAssigned',
  'budgetSpent',
  'budgetRemaining',
  'budgetUsagePct',
  'budgetReadyToAssign',
]);

const VALID_FIELD_SET = new Set<string>(WIDGET_SUMMARY_FIELDS);

const hashToken = (token: string): string => crypto.createHash('sha256').update(token).digest('hex');

const safeTokenEqual = (hashA: string, hashB: string): boolean => {
  const bufA = Buffer.from(hashA, 'hex');
  const bufB = Buffer.from(hashB, 'hex');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
};

const roundAmount = (value: number, decimals: number): number => {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
};

const formatValue = (
  value: number,
  kind: 'currency' | 'percent' | 'count',
  currency: string,
  decimals: number,
  locale: string,
): string => {
  if (kind === 'percent') return `${value.toFixed(1)}%`;
  if (kind === 'count') return `${Math.round(value)}`;
  const num = new Intl.NumberFormat(locale, {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(value);
  return `${num} ${currency}`;
};

const sanitizeTimezone = (tz?: string): string => {
  if (!tz) return 'Europe/Budapest';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch {
    return 'UTC';
  }
};

const resolveSelectedFields = ({
  queryFields,
  configuredFields,
}: {
  queryFields?: string;
  configuredFields?: string[] | null;
}): WidgetSummaryField[] => {
  if (queryFields?.trim()) {
    const parsed = queryFields
      .split(',')
      .map((s) => s.trim())
      .filter((s): s is WidgetSummaryField => VALID_FIELD_SET.has(s));
    if (parsed.length > 0) return parsed;
  }
  if (Array.isArray(configuredFields) && configuredFields.length > 0) {
    const parsed = configuredFields.filter((s): s is WidgetSummaryField => VALID_FIELD_SET.has(s));
    if (parsed.length > 0) return parsed;
  }
  return DEFAULT_FIELDS;
};

const loadCurrentBudgetSnapshot = async ({
  userId,
  timezone,
  todayStr,
  decimals,
  currency,
  locale,
}: {
  userId: number;
  timezone: string;
  todayStr: string;
  decimals: number;
  currency: string;
  locale: string;
}): Promise<WidgetBudgetSnapshot | null> => {
  const plan = await BudgetPlans.findOne({
    where: { userId },
    order: [['createdAt', 'ASC']],
    attributes: ['id', 'name'],
  });
  if (!plan) return null;

  const periods = await listPeriods({ userId, planId: plan.id, timezone });
  if (periods.length === 0) return null;

  const currentPeriod =
    periods.find((p) => p.startDate <= todayStr && p.endDate >= todayStr) ??
    periods[periods.length - 1]!;

  const view = await getPeriodView({
    userId,
    planId: plan.id as RecordId,
    periodId: currentPeriod.id as RecordId,
    timezone,
  });

  const assigned = roundAmount(Number(view.header.totalAssigned) || 0, decimals);
  const planCarriedIn = Number(view.header.totalCarriedIn) || 0;
  const planLimit = roundAmount(Math.max(0, assigned + planCarriedIn), decimals);
  const spent = roundAmount(Math.abs(Number(view.header.totalActivity) || 0), decimals);
  const remaining = roundAmount(Number(view.header.totalAvailable) || 0, decimals);
  const usagePct = planLimit > 0 ? Math.round((spent / planLimit) * 1000) / 10 : spent > 0 ? 100 : 0;
  const readyToAssign = roundAmount(Number(view.pool?.readyToAssign ?? 0) || 0, decimals);

  let overspentCount = 0;
  let overspentTotal = 0;
  const lines: WidgetBudgetLine[] = view.lines
    .map((line) => {
      const lineAssigned = roundAmount(Number(line.assigned) || 0, decimals);
      const carriedIn = Number(line.carriedIn) || 0;
      const lineLimit = roundAmount(Math.max(0, lineAssigned + carriedIn), decimals);
      const lineSpent = roundAmount(Math.abs(Number(line.activity) || 0), decimals);
      const lineAvailable = roundAmount(Number(line.available) || 0, decimals);
      const lineUsagePct = lineLimit > 0 ? Math.round((lineSpent / lineLimit) * 1000) / 10 : lineSpent > 0 ? 100 : 0;
      const overspent = lineAvailable < 0;
      if (overspent) {
        overspentCount += 1;
        overspentTotal += Math.abs(lineAvailable);
      }
      return {
        lineId: line.lineId,
        name: line.name,
        assigned: lineAssigned,
        limit: lineLimit,
        spent: lineSpent,
        available: lineAvailable,
        usagePct: lineUsagePct,
        overspent,
        formattedSpent: formatValue(lineSpent, 'currency', currency, decimals, locale),
        formattedLimit: formatValue(lineLimit, 'currency', currency, decimals, locale),
        formattedAvailable: formatValue(lineAvailable, 'currency', currency, decimals, locale),
      };
    })
    .sort((a, b) => {
      if (a.overspent !== b.overspent) return a.overspent ? -1 : 1;
      return b.usagePct - a.usagePct;
    });

  const rOverspentTotal = roundAmount(overspentTotal, decimals);

  return {
    planName: plan.name,
    periodStart: currentPeriod.startDate,
    periodEnd: currentPeriod.endDate,
    assigned,
    spent,
    remaining,
    usagePct,
    readyToAssign,
    overspentCount,
    overspentTotal: rOverspentTotal,
    formattedAssigned: formatValue(assigned, 'currency', currency, decimals, locale),
    formattedSpent: formatValue(spent, 'currency', currency, decimals, locale),
    formattedRemaining: formatValue(remaining, 'currency', currency, decimals, locale),
    formattedReadyToAssign: formatValue(readyToAssign, 'currency', currency, decimals, locale),
    formattedOverspentTotal: formatValue(rOverspentTotal, 'currency', currency, decimals, locale),
    lines,
  };
};

export const getWidgetSummaryByToken = async ({
  rawToken,
  fieldsParam,
  timezoneParam,
}: {
  rawToken: string;
  fieldsParam?: string;
  timezoneParam?: string;
}): Promise<WidgetSummaryResponse> => {
  if (!rawToken || rawToken.length < 16) {
    throw new Unauthorized({ message: 'Invalid summary token' });
  }

  const incomingHash = hashToken(rawToken);
  const webhook = await TransactionWebhooks.findOne({ where: { tokenHash: incomingHash } });
  if (!webhook || !safeTokenEqual(webhook.tokenHash, incomingHash)) {
    throw new Unauthorized({ message: 'Invalid summary token' });
  }
  if (!webhook.isEnabled || !webhook.allowSummaryRead) {
    throw new Unauthorized({ message: 'Summary API is disabled for this token' });
  }

  const timezone = sanitizeTimezone(timezoneParam);
  const selectedFields = resolveSelectedFields({
    queryFields: fieldsParam,
    configuredFields: webhook.summaryFields,
  });

  const cacheKey = `widget_summary:v3:${webhook.id}:${timezone}:${selectedFields.join(',')}`;
  try {
    const cached = await redisClient.get(cacheKey);
    if (cached) {
      return JSON.parse(cached) as WidgetSummaryResponse;
    }
  } catch {
    // Cache failure must not break the summary endpoint.
  }

  const userId = webhook.userId;
  const needsPortfolio =
    selectedFields.includes('portfolioValue') || selectedFields.includes('netWorth');
  const needsPlanned = selectedFields.includes('plannedDelta');
  const needsBudget = selectedFields.some((f) => BUDGET_FIELDS.has(f));
  const todayStr = toZonedDateString({ date: new Date(), timezone });
  const monthStartStr = `${todayStr.slice(0, 7)}-01`;

  const accessibleAccountIds = await getAccessibleAccountIdsForUser({ userId });

  const [{ decimals, code: basePrecisionCode }, baseCurrency, userSettings, activeAccounts, monthStats, portfolioSummaries, plannedRows] =
    await Promise.all([
      getReportBaseCurrencyPrecision({ userId }),
      getBaseCurrency({ userId }),
      getUserSettings({ userId }),
      Accounts.findAll({
        where: { id: { [Op.in]: accessibleAccountIds }, status: ACCOUNT_STATUSES.active },
        attributes: ['refCurrentBalance', 'excludeFromStats', 'accountCategory'],
      }),
      statsTransactions({
        access: { accessibleTo: userId },
        planned: 'exclude',
        refunds: 'ignore',
        loanPrincipal: 'gross',
        transfers: 'exclude',
        window: { from: monthStartStr, to: todayStr, timezone },
        where: {
          transactionType: {
            [Op.in]: [TRANSACTION_TYPES.income, TRANSACTION_TYPES.expense],
          },
        },
        attributes: ['time', 'refAmount', 'transactionType'],
      }),
      needsPortfolio ? getPortfolioSummaries({ userId }).catch(() => []) : Promise.resolve([]),
      needsPlanned
        ? findTransactions({
            planned: 'only',
            access: 'unscoped-internal',
            balanceAdjustments: 'exclude',
            transfers: 'exclude',
            completeness: 'all',
            where: {
              accountId: { [Op.in]: accessibleAccountIds },
            },
            include: [{ model: Accounts, where: { excludeFromStats: false }, attributes: [] }],
            attributes: ['refAmount', 'transactionType'],
          })
        : Promise.resolve([]),
    ]);

  const locale = userSettings.locale || 'en';
  const currency = basePrecisionCode ?? baseCurrency?.currencyCode ?? 'HUF';
  const budget = needsBudget
    ? await loadCurrentBudgetSnapshot({ userId, timezone, todayStr, decimals, currency, locale }).catch(() => null)
    : null;

  let todayIncome = 0;
  let todayExpense = 0;
  let monthIncome = 0;
  let monthExpense = 0;

  for (const row of monthStats.rows) {
    const val = Math.abs(row.refAmount.toNumber());
    const dateKey = toZonedDateString({ date: new Date(row.time), timezone });
    const isIncome = row.transactionType === TRANSACTION_TYPES.income;
    if (isIncome) {
      monthIncome += val;
      if (dateKey === todayStr) todayIncome += val;
    } else {
      monthExpense += val;
      if (dateKey === todayStr) todayExpense += val;
    }
  }

  const NON_LIQUID_CATEGORIES = new Set<string>([
    ACCOUNT_CATEGORIES.loan,
    ACCOUNT_CATEGORIES.vehicle,
    ACCOUNT_CATEGORIES.asset,
  ]);

  let liquidBalance = 0;
  for (const acc of activeAccounts) {
    if (!acc.excludeFromStats && !NON_LIQUID_CATEGORIES.has(acc.accountCategory)) {
      liquidBalance += acc.refCurrentBalance.toNumber();
    }
  }

  let portfolioValue = 0;
  for (const summary of portfolioSummaries) {
    const parsed = Number(summary.totalPortfolioValueInBaseCurrency);
    if (Number.isFinite(parsed)) portfolioValue += parsed;
  }

  let plannedDelta = 0;
  for (const row of plannedRows) {
    const val = Math.abs(row.refAmount.toNumber());
    plannedDelta += row.transactionType === TRANSACTION_TYPES.income ? val : -val;
  }

  const rTodayIncome = roundAmount(todayIncome, decimals);
  const rTodayExpense = roundAmount(todayExpense, decimals);
  const rMonthIncome = roundAmount(monthIncome, decimals);
  const rMonthExpense = roundAmount(monthExpense, decimals);
  const rMonthNet = roundAmount(rMonthIncome - rMonthExpense, decimals);
  const rLiquidBalance = roundAmount(liquidBalance, decimals);
  const rPortfolioValue = roundAmount(portfolioValue, decimals);

  const allMetrics: Record<WidgetSummaryField, number> = {
    todayExpense: rTodayExpense,
    todayIncome: rTodayIncome,
    todayNet: roundAmount(rTodayIncome - rTodayExpense, decimals),
    monthIncome: rMonthIncome,
    monthExpense: rMonthExpense,
    monthNet: rMonthNet,
    savingsRate: rMonthIncome > 0 ? Math.round((rMonthNet / rMonthIncome) * 1000) / 10 : 0,
    liquidBalance: rLiquidBalance,
    portfolioValue: rPortfolioValue,
    netWorth: roundAmount(rLiquidBalance + rPortfolioValue, decimals),
    activeAccountCount: activeAccounts.length,
    plannedDelta: roundAmount(plannedDelta, decimals),
    budgetAssigned: budget?.assigned ?? 0,
    budgetSpent: budget?.spent ?? 0,
    budgetRemaining: budget?.remaining ?? 0,
    budgetUsagePct: budget?.usagePct ?? 0,
    budgetReadyToAssign: budget?.readyToAssign ?? 0,
  };

  const metrics: Partial<Record<WidgetSummaryField, number>> = {};
  const cards: WidgetSummaryCard[] = [];
  for (const field of selectedFields) {
    const meta = FIELD_META[field];
    const value = allMetrics[field];
    metrics[field] = value;
    cards.push({
      key: field,
      label: meta.label,
      value,
      formatted: formatValue(value, meta.kind, currency, decimals, locale),
      kind: meta.kind,
    });
  }

  const response: WidgetSummaryResponse = {
    currency,
    updatedAt: new Date().toISOString(),
    timezone,
    metrics,
    cards,
    budget,
    displayText: cards.map((c) => `${c.label}: ${c.formatted}`).join('\n'),
  };

  try {
    await redisClient.set(cacheKey, JSON.stringify(response), 'EX', CACHE_TTL_SECONDS);
  } catch {
    // Ignore Redis cache write errors.
  }

  return response;
};
