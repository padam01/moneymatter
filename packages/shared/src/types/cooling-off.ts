export type CoolingOffStatus = 'waiting' | 'bought' | 'skipped';

export interface CoolingOffItemModel {
  id: string;
  name: string;
  amount: number;
  currencyCode: string;
  waitHours: number;
  unlockAt: string;
  status: CoolingOffStatus;
  note: string | null;
  resolvedAt: string | null;
  createdAt: string;
}

export interface CoolingOffSummary {
  activeCount: number;
  activeTotalAmount: number;
  skippedCount: number;
  savedTotalAmount: number;
  boughtCount: number;
  boughtTotalAmount: number;
  resistanceRatePct: number | null;
}

export interface CoolingOffListResponse {
  currencyCode: string;
  items: CoolingOffItemModel[];
  summary: CoolingOffSummary;
}

export interface CreateCoolingOffPayload {
  name: string;
  amount: number;
  waitHours?: number;
  note?: string | null;
}

export interface ResolveCoolingOffPayload {
  status: 'bought' | 'skipped';
}
