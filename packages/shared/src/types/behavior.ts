export type BehaviorPeriod = '3m' | '6m' | '1y' | 'all';

export type TimeSlotBucket = 'night' | 'morning' | 'midday' | 'afternoon' | 'evening' | 'late';

export interface PaydayCurvePoint {
  dayOffset: number;
  avgNeed: number;
  avgWant: number;
  avgOther: number;
  avgTotal: number;
  txCount: number;
}

export interface BehaviorHeatmapCell {
  /** 0 = Monday .. 6 = Sunday */
  dayOfWeek: number;
  slot: TimeSlotBucket;
  totalAmount: number;
  wantAmount: number;
  wantSharePct: number;
  count: number;
}

export interface BehaviorTriggerPayee {
  name: string;
  wantAmount: number;
  totalAmount: number;
  count: number;
  peakSlot: TimeSlotBucket | null;
}

export interface BehaviorSummary {
  paydayCount: number;
  first5DaysWantSharePct: number;
  first5DaysTotalSharePct: number;
  weekendWantSharePct: number;
  timestampedTxCount: number;
  totalTxCount: number;
  peakDangerWindow: {
    dayOfWeek: number;
    slot: TimeSlotBucket;
    wantAmount: number;
    multiplierVsAvg: number;
  } | null;
}

export interface BehaviorTxItem {
  id: string;
  date: string;
  time: string;
  payee: string;
  note: string;
  amount: number;
  kind: 'need' | 'want' | 'other';
  dayOfWeek: number;
  slot: TimeSlotBucket | null;
  dayOffset: number | null;
}

export interface BehaviorResponse {
  currencyCode: string;
  period: BehaviorPeriod;
  paydayCurve: PaydayCurvePoint[];
  heatmap: BehaviorHeatmapCell[];
  topTriggers: BehaviorTriggerPayee[];
  summary: BehaviorSummary;
  transactions: BehaviorTxItem[];
}
