import {
  type DailyCalendarDay,
  type DailyCalendarResponse,
  type DailyCalendarWeek,
  TRANSACTION_TYPES,
} from '@bt/shared/types';
import { getReportBaseCurrencyPrecision } from '@common/lib/currency-precision';
import { toZonedDateString } from '@common/utils/date';
import { getBaseCurrency } from '@models/users-currencies.model';
import { statsTransactions } from '@services/stats/stats-transactions';
import { Op } from 'sequelize';

interface GetDailyCalendarParams {
  userId: number;
  year: number;
  month: number;
  excludePlanned?: boolean;
  includeTransfers?: boolean;
  timezone?: string;
}

const pad2 = (n: number): string => String(n).padStart(2, '0');

const formatYmd = (year: number, month: number, day: number): string => `${year}-${pad2(month)}-${pad2(day)}`;

const roundAmount = (value: number, decimals: number): number => {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
};

/**
 * Returns a Monday-to-Sunday calendar grid for the requested month with per-day
 * income/expense/net/count values and weekly summary totals in base currency.
 */
export const getDailyCalendarReport = async ({
  userId,
  year,
  month,
  excludePlanned = true,
  includeTransfers = false,
  timezone = 'UTC',
}: GetDailyCalendarParams): Promise<DailyCalendarResponse> => {
  const [{ decimals }, baseCurrency] = await Promise.all([
    getReportBaseCurrencyPrecision({ userId }),
    getBaseCurrency({ userId }),
  ]);

  const currencyCode = baseCurrency?.currencyCode ?? 'EUR';
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const from = formatYmd(year, month, 1);
  const to = formatYmd(year, month, daysInMonth);

  const { rows } = await statsTransactions({
    access: { accessibleTo: userId },
    planned: excludePlanned ? 'exclude' : { visibleTo: userId },
    refunds: 'ignore',
    loanPrincipal: 'gross',
    transfers: includeTransfers ? 'include' : 'exclude',
    window: { from, to, timezone },
    where: {
      transactionType: {
        [Op.in]: [TRANSACTION_TYPES.income, TRANSACTION_TYPES.expense],
      },
    },
    attributes: ['id', 'time', 'refAmount', 'transactionType'],
  });

  const dayMap = new Map<string, { income: number; expense: number; count: number }>();
  for (const row of rows) {
    const key = toZonedDateString({ date: new Date(row.time), timezone });
    const entry = dayMap.get(key) ?? { income: 0, expense: 0, count: 0 };
    const value = Math.abs(row.refAmount.toNumber());
    if (row.transactionType === TRANSACTION_TYPES.income) {
      entry.income += value;
    } else {
      entry.expense += value;
    }
    entry.count += 1;
    dayMap.set(key, entry);
  }

  // Monday = 0 ... Sunday = 6
  const firstWeekday = (new Date(Date.UTC(year, month - 1, 1)).getUTCDay() + 6) % 7;
  const totalCells = Math.ceil((firstWeekday + daysInMonth) / 7) * 7;
  const weekCount = totalCells / 7;

  const weeks: DailyCalendarWeek[] = [];
  let totalIncome = 0;
  let totalExpense = 0;
  let totalCount = 0;
  let maxAbsNet = 0;
  let maxExpense = 0;
  let maxIncome = 0;

  for (let w = 0; w < weekCount; w++) {
    const days: DailyCalendarDay[] = [];
    let weekIncome = 0;
    let weekExpense = 0;
    let weekCountTx = 0;

    for (let d = 0; d < 7; d++) {
      const cellIndex = w * 7 + d;
      const dayOffset = cellIndex - firstWeekday;
      const cellDate = new Date(Date.UTC(year, month - 1, 1 + dayOffset));
      const cellYear = cellDate.getUTCFullYear();
      const cellMonth = cellDate.getUTCMonth() + 1;
      const cellDay = cellDate.getUTCDate();
      const dateStr = formatYmd(cellYear, cellMonth, cellDay);
      const inMonth = cellYear === year && cellMonth === month;

      const stats = inMonth ? dayMap.get(dateStr) : undefined;
      const income = roundAmount(stats?.income ?? 0, decimals);
      const expense = roundAmount(stats?.expense ?? 0, decimals);
      const net = roundAmount(income - expense, decimals);
      const count = stats?.count ?? 0;

      if (inMonth) {
        weekIncome += income;
        weekExpense += expense;
        weekCountTx += count;
        totalIncome += income;
        totalExpense += expense;
        totalCount += count;
        if (Math.abs(net) > maxAbsNet) maxAbsNet = Math.abs(net);
        if (expense > maxExpense) maxExpense = expense;
        if (income > maxIncome) maxIncome = income;
      }

      days.push({
        date: dateStr,
        inMonth,
        income,
        expense,
        net,
        count,
      });
    }

    const rWeekIncome = roundAmount(weekIncome, decimals);
    const rWeekExpense = roundAmount(weekExpense, decimals);
    weeks.push({
      weekIndex: w,
      days,
      income: rWeekIncome,
      expense: rWeekExpense,
      net: roundAmount(rWeekIncome - rWeekExpense, decimals),
      count: weekCountTx,
    });
  }

  const rTotalIncome = roundAmount(totalIncome, decimals);
  const rTotalExpense = roundAmount(totalExpense, decimals);

  return {
    year,
    month,
    currencyCode,
    totalIncome: rTotalIncome,
    totalExpense: rTotalExpense,
    totalNet: roundAmount(rTotalIncome - rTotalExpense, decimals),
    totalCount,
    maxAbsNet: roundAmount(maxAbsNet, decimals),
    maxExpense: roundAmount(maxExpense, decimals),
    maxIncome: roundAmount(maxIncome, decimals),
    weeks,
  };
};
