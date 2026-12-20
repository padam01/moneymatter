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
  'budgetAssigned',
  'budgetSpent',
  'budgetRemaining',
  'budgetUsagePct',
  'budgetReadyToAssign',
] as const;

export type WidgetSummaryField = (typeof WIDGET_SUMMARY_FIELDS)[number];

export interface WidgetSummaryCard {
  key: WidgetSummaryField;
  label: string;
  value: number;
  formatted: string;
  kind: 'currency' | 'percent' | 'count';
}

export interface WidgetBudgetLine {
  lineId: string;
  name: string;
  assigned: number;
  limit: number;
  spent: number;
  available: number;
  usagePct: number;
  overspent: boolean;
  formattedSpent: string;
  formattedLimit: string;
  formattedAvailable: string;
}

export interface WidgetBudgetSnapshot {
  planName: string;
  periodStart: string;
  periodEnd: string;
  assigned: number;
  spent: number;
  remaining: number;
  usagePct: number;
  readyToAssign: number;
  overspentCount: number;
  overspentTotal: number;
  formattedAssigned: string;
  formattedSpent: string;
  formattedRemaining: string;
  formattedReadyToAssign: string;
  formattedOverspentTotal: string;
  lines: WidgetBudgetLine[];
}

export interface WidgetSummaryResponse {
  currency: string;
  updatedAt: string;
  timezone: string;
  metrics: Partial<Record<WidgetSummaryField, number>>;
  cards: WidgetSummaryCard[];
  budget: WidgetBudgetSnapshot | null;
  displayText: string;
}
