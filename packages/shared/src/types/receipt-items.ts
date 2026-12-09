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
  normalizedQuantity: number | null;
  unitPrice: number;
  totalPrice: number;
  position: number;
  createdAt: string;
  updatedAt: string;
}

/** One line item returned by AI extraction before the user reviews and saves it. */
export interface ExtractedReceiptItem {
  rawName: string;
  suggestedProductId: RecordId | null;
  suggestedProductName: string;
  brand: string | null;
  quantity: number;
  unit: string | null;
  normalizedQuantity: number | null;
  normalizedUnit: BaseProductUnit | null;
  unitPrice: number;
  totalPrice: number;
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
  brand?: string | null;
  quantity: number;
  unit?: string | null;
  normalizedQuantity?: number | null;
  unitPrice: number;
  totalPrice: number;
  position: number;
}

export interface ProductSummary extends ProductModel {
  itemCount: number;
  aliasCount: number;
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
}

export interface ReceiptAnalyticsResponse {
  metric: ReceiptAnalyticsMetric;
  seriesBy: ReceiptAnalyticsSeriesBy;
  granularity: ReceiptAnalyticsGranularity;
  series: ReceiptAnalyticsSeries[];
  summary: ReceiptAnalyticsSummary;
}

export interface ProductDetailAlias {
  id: RecordId;
  rawName: string;
  payeeName: string | null;
  brand: string | null;
}

export interface ProductDetailItem {
  id: RecordId;
  transactionId: RecordId;
  date: string;
  storeName: string | null;
  rawName: string;
  brand: string | null;
  productName: string | null;
  quantity: number;
  unit: string | null;
  unitPrice: number;
  totalPrice: number;
  currencyCode: string;
}

export interface ProductDetailsResponse {
  product: ProductSummary;
  aliases: ProductDetailAlias[];
  items: ProductDetailItem[];
}
