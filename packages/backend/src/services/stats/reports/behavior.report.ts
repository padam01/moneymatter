import {
  type BehaviorHeatmapCell,
  type BehaviorPeriod,
  type BehaviorResponse,
  type BehaviorTriggerPayee,
  type BehaviorTxItem,
  type PaydayCurvePoint,
  type TimeSlotBucket,
  TRANSACTION_TYPES,
} from '@bt/shared/types';
import { toZonedDateString } from '@common/utils/date';
import Payees from '@models/payees.model';
import Tags from '@models/tags.model';
import TransactionTags from '@models/transaction-tags.model';
import { getBaseCurrency } from '@models/users-currencies.model';
import { statsTransactions } from '@services/stats/stats-transactions';
import { subMonths } from 'date-fns';
import { Op } from 'sequelize';

interface GetBehaviorParams {
  userId: number;
  period?: BehaviorPeriod;
  timezone?: string;
}

const SLOTS: TimeSlotBucket[] = ['night', 'morning', 'midday', 'afternoon', 'evening', 'late'];

const WEEKDAY_MAP: Record<string, number> = {
  Mon: 0,
  Tue: 1,
  Wed: 2,
  Thu: 3,
  Fri: 4,
  Sat: 5,
  Sun: 6,
};

const round2 = (v: number): number => Math.round(v * 100) / 100;

const slotFromHour = (hour: number): TimeSlotBucket => {
  if (hour < 6) return 'night';
  if (hour < 10) return 'morning';
  if (hour < 14) return 'midday';
  if (hour < 18) return 'afternoon';
  if (hour < 22) return 'evening';
  return 'late';
};

const createZonedPartsParser = (timezone: string) => {
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  return (date: Date) => {
    const parts = fmt.formatToParts(date);
    let weekday = 'Mon';
    let hour = 0;
    let minute = 0;
    let second = 0;
    for (const p of parts) {
      if (p.type === 'weekday') weekday = p.value;
      else if (p.type === 'hour') hour = Number(p.value) % 24;
      else if (p.type === 'minute') minute = Number(p.value);
      else if (p.type === 'second') second = Number(p.value);
    }
    const dayOfWeek = WEEKDAY_MAP[weekday] ?? 0;
    const isMidnight = hour === 0 && minute === 0 && second === 0;
    const timeStr = isMidnight
      ? ''
      : `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
    return { dayOfWeek, hour, isMidnight, timeStr };
  };
};

export const getBehaviorReport = async ({
  userId,
  period = '1y',
  timezone = 'UTC',
}: GetBehaviorParams): Promise<BehaviorResponse> => {
  const now = new Date();
  const todayStr = toZonedDateString({ date: now, timezone });
  let fromStr: string | undefined;
  if (period === '3m') fromStr = toZonedDateString({ date: subMonths(now, 3), timezone });
  else if (period === '6m') fromStr = toZonedDateString({ date: subMonths(now, 6), timezone });
  else if (period === '1y') fromStr = toZonedDateString({ date: subMonths(now, 12), timezone });

  const [baseCurrency, txResult] = await Promise.all([
    getBaseCurrency({ userId }),
    statsTransactions({
      access: { accessibleTo: userId },
      planned: 'exclude',
      refunds: 'ignore',
      loanPrincipal: 'gross',
      transfers: 'exclude',
      window: { from: fromStr, to: period === 'all' ? undefined : todayStr, timezone },
      where: {
        transactionType: {
          [Op.in]: [TRANSACTION_TYPES.income, TRANSACTION_TYPES.expense],
        },
      },
      attributes: ['id', 'time', 'refAmount', 'transactionType', 'payeeId', 'note'],
      include: [{ model: Payees, attributes: ['id', 'name'], required: false }],
    }),
  ]);

  const expenseRows = txResult.rows.filter((r) => r.transactionType === TRANSACTION_TYPES.expense);
  const incomeRows = txResult.rows
    .filter((r) => r.transactionType === TRANSACTION_TYPES.income)
    .sort((a, b) => new Date(a.time).getTime() - new Date(b.time).getTime());

  const expenseIds = expenseRows.map((r) => r.id);
  const txTagRows =
    expenseIds.length > 0
      ? await TransactionTags.findAll({
          where: { transactionId: { [Op.in]: expenseIds } },
          attributes: ['transactionId', 'tagId'],
          raw: true,
        })
      : [];

  const distinctTagIds = Array.from(new Set(txTagRows.map((r) => r.tagId)));
  const tags =
    distinctTagIds.length > 0
      ? await Tags.findAll({
          where: { id: { [Op.in]: distinctTagIds } },
          attributes: ['id', 'name'],
          raw: true,
        })
      : [];

  const needTagIds = new Set(
    tags
      .filter((t) => {
        const lower = t.name.trim().toLowerCase();
        return lower === 'need' || lower === 'must';
      })
      .map((t) => t.id),
  );
  const wantTagIds = new Set(tags.filter((t) => t.name.trim().toLowerCase() === 'want').map((t) => t.id));

  const txKindMap = new Map<string, 'need' | 'want'>();
  for (const row of txTagRows) {
    if (needTagIds.has(row.tagId)) txKindMap.set(row.transactionId, 'need');
    else if (wantTagIds.has(row.tagId) && !txKindMap.has(row.transactionId)) {
      txKindMap.set(row.transactionId, 'want');
    }
  }

  // Detect major paydays: income >= max(p65, maxIncome * 0.35), spaced >= 12 days apart
  const incomeAmounts = incomeRows.map((r) => Math.abs(r.refAmount.toNumber())).filter((a) => a > 0);
  const sortedIncomes = [...incomeAmounts].sort((a, b) => a - b);
  const p65 = sortedIncomes.length ? sortedIncomes[Math.floor(sortedIncomes.length * 0.65)]! : 0;
  const maxIncome = sortedIncomes.length ? sortedIncomes[sortedIncomes.length - 1]! : 0;
  const paydayThreshold = Math.max(p65, maxIncome * 0.35);

  const paydayDatesMs: number[] = [];
  for (const inc of incomeRows) {
    const amt = Math.abs(inc.refAmount.toNumber());
    if (amt < paydayThreshold || amt <= 0) continue;
    const ms = Date.parse(`${toZonedDateString({ date: new Date(inc.time), timezone })}T00:00:00Z`);
    const prev = paydayDatesMs[paydayDatesMs.length - 1];
    if (prev === undefined || (ms - prev) / 86_400_000 >= 12) {
      paydayDatesMs.push(ms);
    }
  }

  // Payday curve buckets (dayOffset 0..30)
  const paydayBuckets = Array.from({ length: 31 }, () => ({
    need: 0,
    want: 0,
    other: 0,
    txCount: 0,
  }));

  // Heatmap 7 x 6
  const heatMapAcc = new Map<string, { total: number; want: number; count: number }>();
  for (let d = 0; d < 7; d++) {
    for (const s of SLOTS) {
      heatMapAcc.set(`${d}:${s}`, { total: 0, want: 0, count: 0 });
    }
  }

  const triggerMap = new Map<
    string,
    { want: number; total: number; count: number; slotCounts: Map<TimeSlotBucket, number> }
  >();

  const parseZonedParts = createZonedPartsParser(timezone);
  let totalWant = 0;
  let postPaydayWant = 0;
  let postPaydayExpense = 0;
  let first5Want = 0;
  let first5Total = 0;
  let weekendWant = 0;
  let timestampedTxCount = 0;
  const transactions: BehaviorTxItem[] = [];

  for (const tx of expenseRows) {
    const amount = Math.abs(tx.refAmount.toNumber());
    if (amount <= 0) continue;

    const kind = txKindMap.get(tx.id) ?? 'other';
    if (kind === 'want') totalWant += amount;

    const dt = new Date(tx.time);
    const dateStr = toZonedDateString({ date: dt, timezone });
    const { dayOfWeek, hour, isMidnight, timeStr } = parseZonedParts(dt);
    if (kind === 'want' && (dayOfWeek === 5 || dayOfWeek === 6)) {
      weekendWant += amount;
    }

    // Payday offset
    const dayMs = Date.parse(`${dateStr}T00:00:00Z`);
    let latestPaydayMs: number | null = null;
    for (const pMs of paydayDatesMs) {
      if (pMs <= dayMs) latestPaydayMs = pMs;
      else break;
    }
    let dayOffset: number | null = null;
    if (latestPaydayMs !== null) {
      postPaydayExpense += amount;
      if (kind === 'want') postPaydayWant += amount;
      const offset = Math.floor((dayMs - latestPaydayMs) / 86_400_000);
      if (offset >= 0 && offset <= 30) {
        dayOffset = offset;
        const b = paydayBuckets[offset]!;
        b.txCount += 1;
        if (kind === 'need') b.need += amount;
        else if (kind === 'want') b.want += amount;
        else b.other += amount;

        if (offset < 5) {
          first5Total += amount;
          if (kind === 'want') first5Want += amount;
        }
      }
    }

    // Time-of-day heatmap (exclude exact 00:00:00 date-only rows)
    let txSlot: TimeSlotBucket | null = null;
    if (!isMidnight) {
      timestampedTxCount += 1;
      txSlot = slotFromHour(hour);
      const cell = heatMapAcc.get(`${dayOfWeek}:${txSlot}`)!;
      cell.total += amount;
      cell.count += 1;
      if (kind === 'want') cell.want += amount;
    }

    const payeeName = tx.payee?.name ?? 'Unknown store';
    transactions.push({
      id: tx.id,
      date: dateStr,
      time: timeStr,
      payee: payeeName,
      note: tx.note?.trim() ?? '',
      amount: round2(amount),
      kind,
      dayOfWeek,
      slot: txSlot,
      dayOffset,
    });

    // Trigger payees (Want spending)
    if (kind === 'want') {
      let trig = triggerMap.get(payeeName);
      if (!trig) {
        trig = { want: 0, total: 0, count: 0, slotCounts: new Map() };
        triggerMap.set(payeeName, trig);
      }
      trig.want += amount;
      trig.total += amount;
      trig.count += 1;
      if (txSlot) {
        trig.slotCounts.set(txSlot, (trig.slotCounts.get(txSlot) ?? 0) + amount);
      }
    }
  }

  const paydayDivisor = Math.max(1, paydayDatesMs.length);
  const paydayCurve: PaydayCurvePoint[] = paydayBuckets.map((b, dayOffset) => ({
    dayOffset,
    avgNeed: round2(b.need / paydayDivisor),
    avgWant: round2(b.want / paydayDivisor),
    avgOther: round2(b.other / paydayDivisor),
    avgTotal: round2((b.need + b.want + b.other) / paydayDivisor),
    txCount: b.txCount,
  }));

  const heatmap: BehaviorHeatmapCell[] = [];
  let sumCellWant = 0;
  let activeCells = 0;
  for (let d = 0; d < 7; d++) {
    for (const s of SLOTS) {
      const c = heatMapAcc.get(`${d}:${s}`)!;
      if (c.want > 0) {
        sumCellWant += c.want;
        activeCells += 1;
      }
      heatmap.push({
        dayOfWeek: d,
        slot: s,
        totalAmount: round2(c.total),
        wantAmount: round2(c.want),
        wantSharePct: c.total > 0 ? round2((c.want / c.total) * 100) : 0,
        count: c.count,
      });
    }
  }

  const avgCellWant = activeCells > 0 ? sumCellWant / activeCells : 0;
  let peakCell: BehaviorHeatmapCell | null = null;
  for (const c of heatmap) {
    if (!peakCell || c.wantAmount > peakCell.wantAmount) peakCell = c;
  }

  const topTriggers: BehaviorTriggerPayee[] = Array.from(triggerMap.entries())
    .sort((a, b) => b[1].want - a[1].want)
    .slice(0, 8)
    .map(([name, info]) => {
      let peakSlot: TimeSlotBucket | null = null;
      let peakSlotAmt = 0;
      for (const [slot, amt] of info.slotCounts.entries()) {
        if (amt > peakSlotAmt) {
          peakSlotAmt = amt;
          peakSlot = slot;
        }
      }
      return {
        name,
        wantAmount: round2(info.want),
        totalAmount: round2(info.total),
        count: info.count,
        peakSlot,
      };
    });

  transactions.sort((a, b) => b.amount - a.amount);

  return {
    currencyCode: baseCurrency?.currencyCode ?? 'EUR',
    period,
    paydayCurve,
    heatmap,
    topTriggers,
    transactions: transactions.slice(0, 5000),
    summary: {
      paydayCount: paydayDatesMs.length,
      first5DaysWantSharePct: postPaydayWant > 0 ? round2((first5Want / postPaydayWant) * 100) : 0,
      first5DaysTotalSharePct: postPaydayExpense > 0 ? round2((first5Total / postPaydayExpense) * 100) : 0,
      weekendWantSharePct: totalWant > 0 ? round2((weekendWant / totalWant) * 100) : 0,
      timestampedTxCount,
      totalTxCount: expenseRows.length,
      peakDangerWindow:
        peakCell && peakCell.wantAmount > 0
          ? {
              dayOfWeek: peakCell.dayOfWeek,
              slot: peakCell.slot,
              wantAmount: peakCell.wantAmount,
              multiplierVsAvg: avgCellWant > 0 ? round2(peakCell.wantAmount / avgCellWant) : 1,
            }
          : null,
    },
  };
};
