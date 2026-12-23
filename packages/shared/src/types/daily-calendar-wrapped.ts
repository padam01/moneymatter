export interface WrappedTopCategory {
  categoryId: string | null;
  name: string;
  color: string | null;
  total: number;
  percentage: number;
  count: number;
}

export interface WrappedTopPayee {
  payeeId: string | null;
  name: string;
  total: number;
  count: number;
}

export interface WrappedMonthlyPoint {
  month: number;
  income: number;
  expense: number;
  net: number;
  count: number;
}

export interface WrappedReceiptInsights {
  totalItems: number;
  totalReceipts: number;
  totalDiscountsSaved: number;
  topProduct: {
    name: string;
    totalSpent: number;
    itemCount: number;
    totalQuantity: number;
    unit: string | null;
  } | null;
  topBrand: {
    name: string;
    totalSpent: number;
    itemCount: number;
  } | null;
}

export interface WrappedInvestmentInsights {
  deposits: number;
  withdrawals: number;
  netDeposits: number;
  dividends: number;
  tradeCount: number;
  topSecurity: {
    symbol: string;
    name: string;
    tradeCount: number;
  } | null;
}

export interface WrappedResponse {
  year: number;
  currencyCode: string;
  totalIncome: number;
  totalExpense: number;
  netSavings: number;
  savingsRate: number;
  transactionCount: number;
  activeDays: number;
  noSpendDays: number;
  daysInPeriod: number;
  averageDailyExpense: number;
  biggestSpendingDay: {
    date: string;
    total: number;
    count: number;
  } | null;
  largestExpense: {
    date: string;
    amount: number;
    label: string;
    categoryName: string | null;
  } | null;
  bestSavingMonth: WrappedMonthlyPoint | null;
  highestSpendingMonth: WrappedMonthlyPoint | null;
  monthly: WrappedMonthlyPoint[];
  topCategories: WrappedTopCategory[];
  topPayees: WrappedTopPayee[];
  receipts: WrappedReceiptInsights;
  investments: WrappedInvestmentInsights;
}

export interface TransactionWebhookInfo {
  id: string;
  name: string;
  tokenPrefix: string;
  defaultAccountId: string | null;
  isEnabled: boolean;
  saveAsPlannedOnSynced: boolean;
  allowSummaryRead: boolean;
  summaryFields: string[] | null;
  lastTriggeredAt: string | null;
  lastStatus: string | null;
  lastPayloadSummary: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateTransactionWebhookResponse {
  webhook: TransactionWebhookInfo;
  /** Raw secret token — returned ONLY on creation or token rotation. */
  token: string;
  /** Relative ingest endpoint path (/api/v1/webhooks/ingest/<token>). */
  ingestPath: string;
  /** Relative read-only widget summary path (/api/v1/webhooks/summary/<token>). */
  summaryPath: string;
}

export interface CreateTransactionWebhookPayload {
  name?: string;
  defaultAccountId?: string | null;
  saveAsPlannedOnSynced?: boolean;
  allowSummaryRead?: boolean;
  summaryFields?: string[] | null;
}

export interface UpdateTransactionWebhookPayload {
  name?: string;
  defaultAccountId?: string | null;
  isEnabled?: boolean;
  saveAsPlannedOnSynced?: boolean;
  allowSummaryRead?: boolean;
  summaryFields?: string[] | null;
}

export interface WebhookIngestResult {
  status: 'created' | 'duplicate';
  transactionId: string;
  isPlanned: boolean;
  parsed: {
    amount: number;
    currencyCode: string;
    transactionType: 'expense' | 'income';
    merchant: string | null;
    note: string;
    time: string;
  };
}
