export type ProductMissingField = 'category' | 'unit' | 'tag';

export interface DataQualityTxItem {
  id: string;
  date: string;
  amount: number;
  refAmount: number;
  currencyCode: string;
  note: string;
  categoryId: string | null;
  categoryName: string | null;
  accountId: string;
  accountName: string | null;
  transactionType: 'expense' | 'income';
}

export interface DataQualityDuplicatePair {
  dateDiffDays: number;
  amount: number;
  currencyCode: string;
  transactions: DataQualityTxItem[];
}

export interface DataQualityProductItem {
  id: string;
  name: string;
  defaultUnit: string | null;
  categoryId: string | null;
  tagIds: string[];
  missing: ProductMissingField[];
}

export interface DataQualityTransferItem {
  id: string;
  date: string;
  amount: number;
  currencyCode: string;
  direction: 'deposit' | 'withdrawal';
  portfolioId: string;
  portfolioName: string;
  description: string | null;
}

export interface DataQualityResponse {
  score: number;
  currencyCode: string;
  receiptThreshold: number;
  totalIssues: number;
  counts: {
    uncategorized: number;
    noPayee: number;
    largeNoReceipt: number;
    potentialDuplicates: number;
    incompleteProducts: number;
    unlinkedPortfolioTransfers: number;
  };
  uncategorizedTransactions: DataQualityTxItem[];
  noPayeeExpenses: DataQualityTxItem[];
  largeNoReceiptExpenses: DataQualityTxItem[];
  potentialDuplicates: DataQualityDuplicatePair[];
  dismissedDuplicates?: DataQualityDuplicatePair[];
  incompleteProducts: DataQualityProductItem[];
  unlinkedPortfolioTransfers: DataQualityTransferItem[];
}
