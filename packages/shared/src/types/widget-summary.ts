export const WIDGET_SUMMARY_FIELDS = [
  'todayExpense',
  'todayIncome',
  'todayNet',
  'monthIncome',
  'monthExpense',
  'monthNet',
  'savingsRate',
  'liquidBalance',
  'portfolioValue',
  'netWorth',
  'activeAccountCount',
  'plannedDelta',
] as const;

export type WidgetSummaryField = (typeof WIDGET_SUMMARY_FIELDS)[number];

export interface WidgetSummaryCard {
  key: WidgetSummaryField;
  label: string;
  value: number;
  formatted: string;
  kind: 'currency' | 'percent' | 'count';
}

export interface WidgetSummaryResponse {
  currency: string;
  updatedAt: string;
  timezone: string;
  metrics: Partial<Record<WidgetSummaryField, number>>;
  cards: WidgetSummaryCard[];
  displayText: string;
}
