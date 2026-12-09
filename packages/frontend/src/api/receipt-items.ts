import { api } from '@/api/_api';
import type {
  BaseProductUnit,
  BrandSummary,
  ExtractReceiptItemsResult,
  ProductDetailItem,
  ProductDetailsResponse,
  ProductSummary,
  ReceiptAnalyticsGranularity,
  ReceiptAnalyticsMetric,
  ReceiptAnalyticsResponse,
  ReceiptAnalyticsSeriesBy,
  ReceiptItemModel,
  SaveReceiptItemInput,
  UnprocessedReceiptAttachment,
} from '@bt/shared/types';

export const loadTransactionReceiptItems = async ({
  transactionId,
}: {
  transactionId: string;
}): Promise<ReceiptItemModel[]> => api.get(`/receipt-items/transactions/${transactionId}/items`);

export const saveTransactionReceiptItems = async ({
  transactionId,
  attachmentId = null,
  items,
}: {
  transactionId: string;
  attachmentId?: string | null;
  items: SaveReceiptItemInput[];
}): Promise<ReceiptItemModel[]> =>
  api.put(`/receipt-items/transactions/${transactionId}/items`, {
    attachmentId,
    items,
  });

export const extractAttachmentReceiptItems = async ({
  attachmentId,
}: {
  attachmentId: string;
}): Promise<ExtractReceiptItemsResult> => api.post(`/receipt-items/attachments/${attachmentId}/extract-items`);

export const loadUnprocessedReceiptAttachments = async (): Promise<UnprocessedReceiptAttachment[]> =>
  api.get('/receipt-items/attachments/unprocessed');

export const loadProducts = async ({ search }: { search?: string } = {}): Promise<ProductSummary[]> =>
  api.get('/receipt-items/products', {
    search: search?.trim() || undefined,
  });

export const updateProduct = async ({
  productId,
  name,
  defaultUnit,
  categoryId,
}: {
  productId: string;
  name?: string;
  defaultUnit?: BaseProductUnit | null;
  categoryId?: string | null;
}): Promise<ProductSummary> =>
  api.patch(`/receipt-items/products/${productId}`, {
    name,
    defaultUnit,
    categoryId,
  });

export const mergeProducts = async ({
  targetProductId,
  sourceProductIds,
}: {
  targetProductId: string;
  sourceProductIds: string[];
}): Promise<ProductSummary> =>
  api.post('/receipt-items/products/merge', {
    targetProductId,
    sourceProductIds,
  });

export const loadBrands = async (): Promise<BrandSummary[]> => api.get('/receipt-items/brands');

export const loadProductDetails = async ({ productId }: { productId: string }): Promise<ProductDetailsResponse> =>
  api.get(`/receipt-items/products/${productId}/details`);

export const loadBrandItems = async ({ normalizedBrand }: { normalizedBrand: string }): Promise<ProductDetailItem[]> =>
  api.get(`/receipt-items/brands/${encodeURIComponent(normalizedBrand)}/items`);

export const renameBrand = async ({
  fromNormalizedBrand,
  newName,
}: {
  fromNormalizedBrand: string;
  newName: string;
}): Promise<{ brand: string; normalizedBrand: string }> =>
  api.patch('/receipt-items/brands', { fromNormalizedBrand, newName });

export const mergeBrands = async ({
  targetBrand,
  sourceNormalizedBrands,
}: {
  targetBrand: string;
  sourceNormalizedBrands: string[];
}): Promise<{ brand: string; normalizedBrand: string }> =>
  api.post('/receipt-items/brands/merge', { targetBrand, sourceNormalizedBrands });

export interface LoadReceiptAnalyticsParams {
  productIds?: string[];
  payeeIds?: string[];
  brands?: string[];
  dateFrom?: string;
  dateTo?: string;
  metric?: ReceiptAnalyticsMetric;
  seriesBy?: ReceiptAnalyticsSeriesBy;
  granularity?: ReceiptAnalyticsGranularity;
}

export const loadReceiptItemsAnalytics = async ({
  productIds,
  payeeIds,
  brands,
  dateFrom,
  dateTo,
  metric = 'unitPrice',
  seriesBy = 'store',
  granularity = 'purchase',
}: LoadReceiptAnalyticsParams = {}): Promise<ReceiptAnalyticsResponse> =>
  api.get('/receipt-items/analytics', {
    productIds: productIds?.length ? productIds.join(',') : undefined,
    payeeIds: payeeIds?.length ? payeeIds.join(',') : undefined,
    brands: brands?.length ? brands.join(',') : undefined,
    dateFrom,
    dateTo,
    metric,
    seriesBy,
    granularity,
  });
