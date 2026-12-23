export type SimulatorEventKind = 'one_time' | 'recurring' | 'loan' | 'income_pause';

export interface SimulatorOneTimeEvent {
  id: string;
  name: string;
  kind: 'one_time';
  monthOffset: number;
  /** Negative for expense, positive for income. */
  amount: number;
}

export interface SimulatorRecurringEvent {
  id: string;
  name: string;
  kind: 'recurring';
  startMonth: number;
  endMonth?: number | null;
  /** Negative for expense, positive for income. */
  monthlyAmount: number;
}

export interface SimulatorLoanEvent {
  id: string;
  name: string;
  kind: 'loan';
  startMonth: number;
  principal: number;
  downPayment: number;
  annualRatePct: number;
  termMonths: number;
}

export interface SimulatorIncomePauseEvent {
  id: string;
  name: string;
  kind: 'income_pause';
  startMonth: number;
  durationMonths: number;
  /** 0..100 percentage drop in income during the pause. */
  incomeDropPct: number;
}

export type SimulatorEvent =
  | SimulatorOneTimeEvent
  | SimulatorRecurringEvent
  | SimulatorLoanEvent
  | SimulatorIncomePauseEvent;

export interface SimulatorRequest {
  horizonMonths?: number;
  simulations?: number;
  safetyBuffer?: number;
  annualInflationPct?: number;
  annualReturnPct?: number;
  annualVolatilityPct?: number;
  wantAdjustmentPct?: number;
  incomeAdjustmentPct?: number;
  events?: SimulatorEvent[];
}

export interface SimulatorCalibration {
  currencyCode: string;
  monthsAnalyzed: number;
  startingCash: number;
  startingInvestments: number;
  startingNetWorth: number;
  avgMonthlyIncome: number;
  stdMonthlyIncome: number;
  avgMonthlyNeedExpense: number;
  stdMonthlyNeedExpense: number;
  avgMonthlyWantExpense: number;
  stdMonthlyWantExpense: number;
  avgMonthlyOtherExpense: number;
  stdMonthlyOtherExpense: number;
  recurringMonthlyNet: number;
  recurringItemsCount: number;
}

export interface SimulatorMonthPoint {
  monthOffset: number;
  monthLabel: string;
  cashP10: number;
  cashP50: number;
  cashP90: number;
  netWorthP10: number;
  netWorthP50: number;
  netWorthP90: number;
  baselineCashP50: number;
  baselineNetWorthP50: number;
  breachProbabilityPct: number;
}

export interface SimulatorSummary {
  endingCashP50: number;
  endingCashDeltaVsBaseline: number;
  endingNetWorthP50: number;
  endingNetWorthDeltaVsBaseline: number;
  breachProbabilityPct: number;
  worstMonthOffset: number | null;
  worstMonthLabel: string | null;
  lowestCashP10: number;
  safeExtraMonthlySpend: number;
}

export interface SimulatorResponse {
  calibration: SimulatorCalibration;
  horizonMonths: number;
  simulations: number;
  safetyBuffer: number;
  series: SimulatorMonthPoint[];
  summary: SimulatorSummary;
}
