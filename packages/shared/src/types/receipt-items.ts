import type { AttachmentMimeType } from './attachments';
import type { RecordId } from './record-id';

export const ITEMS_EXTRACTION_STATUSES = ['pending', 'completed', 'failed'] as const;
export type ItemsExtractionStatus = (typeof ITEMS_EXTRACTION_STATUSES)[number];

/** Base units used to compare unit prices across different package sizes. */
export const BASE_PRODUCT_UNITS = ['pcs', 'kg', 'l'] as const;
export type BaseProductUnit = (typeof BASE_PRODUCT_UNITS)[number];

export interface ProductModel {
  id: RecordId;
  userId: number;
  name: string;
  normalizedName: string;
  defaultUnit: string | null;
  categoryId: RecordId | null;
  excludeFromPriceAnalytics: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ProductAliasModel {
  id: RecordId;
  userId: number;
  productId: string | null;
  payeeId: RecordId | null;
  rawName: string;
  normalizedName: string;
  brand: string | null;
  normalizedBrand: string | null;
  defaultPackageSize?: number | null;
  defaultPackageUnit?: string | null;
  createdAt: string;
}

export interface ReceiptItemModel {
  id: RecordId;
  userId: number;
  transactionId: RecordId;
  attachmentId: RecordId | null;
  productId: RecordId | null;
  productName: string | null;
  rawName: string;
  brand: string | null;
  quantity: number;
  unit: string | null;
  packageSize?: number | null;
  packageUnit?: string | null;
  normalizedQuantity: number | null;
  normalizedUnit: BaseProductUnit | null;
  unitPrice: number;
  totalPrice: number;
  originalUnitPrice: number | null;
  originalTotalPrice: number | null;
  discountAmount: number | null;
  position: number;
  createdAt: string;
  updatedAt: string;
}

/** One line item returned by AI extraction before the user reviews and saves it. */
export interface ExtractedReceiptItem {
  rawName: string;
  suggestedProductId: RecordId | null;
  suggestedProductName: string;
  suggestedCategoryId: RecordId | null;
  brand: string | null;
  quantity: number;
  unit: string | null;
  packageSize?: number | null;
  packageUnit?: string | null;
  normalizedQuantity: number | null;
  normalizedUnit: BaseProductUnit | null;
  unitPrice: number;
  totalPrice: number;
  originalUnitPrice: number | null;
  originalTotalPrice: number | null;
  discountAmount: number | null;
  position: number;
  /** Where the product match came from: saved alias, existing product name, or brand-new suggestion. */
  matchSource: 'alias' | 'product' | 'new';
}

export interface ExtractReceiptItemsResult {
  items: ExtractedReceiptItem[];
  itemsTotal: number;
  transactionTotal: number | null;
  totalMismatch: boolean;
}

/** One line item sent by the frontend when saving reviewed receipt items. */
export interface SaveReceiptItemInput {
  rawName: string;
  productId?: string | null;
  newProductName?: string | null;
  defaultUnit?: BaseProductUnit | null;
  categoryId?: string | null;
  brand?: string | null;
  quantity: number;
  unit?: string | null;
  packageSize?: number | null;
  packageUnit?: string | null;
  normalizedQuantity?: number | null;
  normalizedUnit?: BaseProductUnit | null;
  unitPrice: number;
  totalPrice: number;
  originalUnitPrice?: number | null;
  originalTotalPrice?: number | null;
  discountAmount?: number | null;
  position: number;
}

export interface ProductSummary extends ProductModel {
  itemCount: number;
  aliasCount: number;
  tagIds: RecordId[];
  missingPackSizeCount?: number;
}

export interface BrandSummary {
  brand: string;
  normalizedBrand: string;
  itemCount: number;
}

export interface UnprocessedReceiptAttachment {
  attachmentId: RecordId;
  transactionId: RecordId;
  filename: string;
  mimeType: string;
  transactionTime: string;
  transactionAmount: number;
  currencyCode: string;
  payeeId: RecordId | null;
  payeeName: string | null;
  itemsExtractionStatus: ItemsExtractionStatus | null;
}

export const RECEIPT_ANALYTICS_METRICS = ['unitPrice', 'totalSpent', 'quantity'] as const;
export type ReceiptAnalyticsMetric = (typeof RECEIPT_ANALYTICS_METRICS)[number];

export const RECEIPT_ANALYTICS_SERIES_BY = ['total', 'store', 'brand', 'store_brand'] as const;
export type ReceiptAnalyticsSeriesBy = (typeof RECEIPT_ANALYTICS_SERIES_BY)[number];

export const RECEIPT_ANALYTICS_GRANULARITIES = ['purchase', 'week', 'month'] as const;
export type ReceiptAnalyticsGranularity = (typeof RECEIPT_ANALYTICS_GRANULARITIES)[number];

export const RECEIPT_ANALYTICS_PRICE_BASES = ['paid', 'original'] as const;
export type ReceiptAnalyticsPriceBasis = (typeof RECEIPT_ANALYTICS_PRICE_BASES)[number];

export interface ReceiptAnalyticsPoint {
  /** ISO date string (`YYYY-MM-DD`) for the x-axis. */
  date: string;
  value: number;
  /** Number of line items aggregated into this point. */
  itemCount: number;
  /** Present when granularity is `purchase` so hover/click can show receipt details. */
  transactionId?: RecordId;
  storeName?: string | null;
  brand?: string | null;
  rawName?: string;
  quantity?: number;
  unit?: string | null;
}

export interface ReceiptAnalyticsSeries {
  key: string;
  label: string;
  points: ReceiptAnalyticsPoint[];
}

export interface ReceiptAnalyticsSummary {
  currencyCode: string;
  unitLabel: BaseProductUnit | null;
  itemCount: number;
  totalSpent: number;
  totalQuantity: number;
  latestUnitPrice: number | null;
  minUnitPrice: { value: number; date: string; storeName: string | null; brand: string | null } | null;
  maxUnitPrice: { value: number; date: string; storeName: string | null; brand: string | null } | null;
  priceChangePercent: number | null;
  totalDiscountSaved: number;
  mixedUnitCount?: number;
  excludedFromUnitPriceCount?: number;
}

export interface ReceiptStoreComparisonRow {
  payeeId: RecordId | null;
  storeName: string;
  purchaseCount: number;
  totalQuantity: number;
  totalSpent: number;
  latestUnitPrice: number;
  latestDate: string;
  avgUnitPrice: number;
  minUnitPrice: number;
  diffFromCheapestPercent: number;
}

export interface ReceiptCategoryBreakdownRow {
  categoryId: RecordId | null;
  categoryName: string | null;
  categoryColor: string | null;
  totalSpent: number;
  itemCount: number;
  sharePercent: number;
}

export interface ReceiptTagBreakdownRow {
  tagId: RecordId | null;
  tagName: string | null;
  tagColor: string | null;
  totalSpent: number;
  itemCount: number;
  sharePercent: number;
}

export interface ReceiptInflationItem {
  productId: RecordId;
  productName: string;
  unitLabel: BaseProductUnit | null;
  firstPrice: number;
  firstDate: string;
  latestPrice: number;
  latestDate: string;
  changePercent: number;
  totalSpent: number;
  purchaseCount: number;
}

export interface ReceiptInflationMonthlyPoint {
  month: string;
  index: number;
  changeFromBasePercent: number;
  trackedProductCount: number;
}

export interface ReceiptInflationSummary {
  basketChangePercent: number;
  trackedProductCount: number;
  increasedCount: number;
  decreasedCount: number;
  unchangedCount: number;
  items: ReceiptInflationItem[];
  monthlyIndex?: ReceiptInflationMonthlyPoint[];
}

export interface ReceiptStoreBasketRow {
  payeeId: RecordId | null;
  storeName: string;
  sharedProductCount: number;
  cheapestWinsCount: number;
  avgDiffVsCheapestPercent: number;
  basketIndex: number;
  totalSharedSpent: number;
}

export interface ReceiptSharedProductStorePrice {
  payeeId: RecordId | null;
  storeName: string;
  avgUnitPrice: number;
  latestUnitPrice: number;
  latestDate: string;
  purchaseCount: number;
  isCheapest: boolean;
  diffFromCheapestPercent: number;
}

export interface ReceiptSharedProductComparison {
  productId: RecordId;
  productName: string;
  unitLabel: BaseProductUnit | null;
  cheapestStoreName: string;
  cheapestUnitPrice: number;
  highestUnitPrice: number;
  spreadPercent: number;
  totalSpent: number;
  stores: ReceiptSharedProductStorePrice[];
}

export interface ReceiptUnitWarning {
  productId: RecordId;
  productName: string;
  defaultUnit: BaseProductUnit | null;
  detectedUnits: string[];
  excludedItemCount: number;
}

export interface ReceiptAnalyticsResponse {
  metric: ReceiptAnalyticsMetric;
  seriesBy: ReceiptAnalyticsSeriesBy;
  granularity: ReceiptAnalyticsGranularity;
  priceBasis: ReceiptAnalyticsPriceBasis;
  series: ReceiptAnalyticsSeries[];
  summary: ReceiptAnalyticsSummary;
  storeComparison: ReceiptStoreComparisonRow[];
  storeBasketComparison?: ReceiptStoreBasketRow[];
  sharedProducts?: ReceiptSharedProductComparison[];
  unitWarnings?: ReceiptUnitWarning[];
  categoryBreakdown: ReceiptCategoryBreakdownRow[];
  tagBreakdown: ReceiptTagBreakdownRow[];
  inflation: ReceiptInflationSummary | null;
}

export interface ProductDetailAlias {
  id: RecordId;
  rawName: string;
  payeeName: string | null;
  brand: string | null;
  defaultPackageSize?: number | null;
  defaultPackageUnit?: string | null;
}

export interface ProductDetailItem {
  id: RecordId;
  transactionId: RecordId;
  productId: RecordId | null;
  date: string;
  storeName: string | null;
  rawName: string;
  brand: string | null;
  productName: string | null;
  quantity: number;
  unit: string | null;
  packageSize?: number | null;
  packageUnit?: string | null;
  normalizedQuantity: number | null;
  normalizedUnit: BaseProductUnit | null;
  unitPrice: number;
  totalPrice: number;
  originalUnitPrice: number | null;
  originalTotalPrice: number | null;
  discountAmount: number | null;
  currencyCode: string;
}

export interface ProductDetailsResponse {
  product: ProductSummary;
  aliases: ProductDetailAlias[];
  items: ProductDetailItem[];
}

export interface SyncReceiptTransactionResult {
  transactionId: RecordId;
  updated: boolean;
  skippedReason?: string;
  primaryCategoryId: RecordId | null;
  splitCount: number;
  appliedTagIds: RecordId[];
}

export interface BatchSyncReceiptsResult {
  scannedCount: number;
  updatedCount: number;
  skippedCount: number;
}

export interface SeedReceiptCategoriesResult {
  createdCount: number;
  existingCount: number;
  createdNames: string[];
}

export const EMAIL_RECEIPT_STATUSES = ['pending', 'attached', 'dismissed'] as const;
export type EmailReceiptStatus = (typeof EMAIL_RECEIPT_STATUSES)[number];

export interface EmailReceiptCandidateMatch {
  transactionId: RecordId;
  time: string;
  amount: number;
  currencyCode: string;
  payeeName: string | null;
  accountName: string | null;
  note: string | null;
  attachmentCount: number;
  score: number;
  matchReasons: Array<'exact_amount' | 'near_amount' | 'store_match' | 'date_close'>;
}

export interface PendingEmailReceiptModel {
  id: RecordId;
  status: EmailReceiptStatus;
  filename: string;
  mimeType: AttachmentMimeType;
  size: number;
  subject: string | null;
  sender: string | null;
  emailDate: string;
  parsedAmount: number | null;
  parsedCurrencyCode: string | null;
  attachedTransactionId: RecordId | null;
  attachedAttachmentId: RecordId | null;
  processedAt: string | null;
  createdAt: string;
  candidates: EmailReceiptCandidateMatch[];
}

export interface AttachEmailReceiptResult {
  receipt: PendingEmailReceiptModel;
  transactionId: RecordId;
  attachmentId: RecordId;
}
