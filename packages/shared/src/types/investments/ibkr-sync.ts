export interface IbkrSyncSummary {
  tradesImported: number;
  cashTransactionsImported: number;
  fxImported: number;
  cashBalancesReconciled: number;
  skippedAlreadySynced: number;
  warnings: string[];
}

export interface IbkrSyncConnectionInfo {
  portfolioId: string;
  queryId: string;
  hasToken: boolean;
  autoSyncEnabled: boolean;
  lastSyncAt: string | null;
  lastSyncStatus: 'success' | 'error' | null;
  lastSyncError: string | null;
  lastSyncSummary: IbkrSyncSummary | null;
}

export interface UpsertIbkrSyncConnectionPayload {
  queryId: string;
  flexToken?: string;
  autoSyncEnabled?: boolean;
}

export interface IbkrSyncResult {
  connection: IbkrSyncConnectionInfo;
  summary: IbkrSyncSummary;
}
