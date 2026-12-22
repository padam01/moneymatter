import { api } from '@/api/_api';
import { fetchBinaryDownload } from '@/api/_binary-download';
import type {
  AttachEmailReceiptResult,
  AttachmentMimeType,
  BaseProductUnit,
  BatchSyncReceiptsResult,
  BrandSummary,
  EmailReceiptCandidateMatch,
  EmailReceiptStatus,
  ExtractReceiptItemsResult,
  PendingEmailReceiptModel,
  ProductDetailItem,
  ProductDetailsResponse,
  ProductSummary,
  ReceiptAnalyticsGranularity,
  ReceiptAnalyticsMetric,
  ReceiptAnalyticsPriceBasis,
  ReceiptAnalyticsResponse,
  ReceiptAnalyticsSeriesBy,
  ReceiptItemModel,
  SaveReceiptItemInput,
  SeedReceiptCategoriesResult,
  SyncReceiptTransactionResult,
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
  syncTransaction,
}: {
  transactionId: string;
  attachmentId?: string | null;
  items: SaveReceiptItemInput[];
  syncTransaction?: boolean;
}): Promise<ReceiptItemModel[]> =>
  api.put(`/receipt-items/transactions/${transactionId}/items`, {
    attachmentId,
    items,
    syncTransaction,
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
  excludeFromPriceAnalytics,
  tagIds,
}: {
  productId: string;
  name?: string;
  defaultUnit?: BaseProductUnit | null;
  categoryId?: string | null;
  excludeFromPriceAnalytics?: boolean;
  tagIds?: string[];
}): Promise<ProductSummary> =>
  api.patch(`/receipt-items/products/${productId}`, {
    name,
    defaultUnit,
    categoryId,
    excludeFromPriceAnalytics,
    tagIds,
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

export const deleteProduct = async ({ productId }: { productId: string }): Promise<void> =>
  api.delete(`/receipt-items/products/${productId}`);

export const deleteProductAlias = async ({ aliasId }: { aliasId: string }): Promise<void> =>
  api.delete(`/receipt-items/aliases/${aliasId}`);

export const updateReceiptItem = async ({
  itemId,
  productId,
  newProductName,
  brand,
  packageSize,
  packageUnit,
}: {
  itemId: string;
  productId?: string | null;
  newProductName?: string | null;
  brand?: string | null;
  packageSize?: number | null;
  packageUnit?: string | null;
}): Promise<ProductDetailItem> =>
  api.patch(`/receipt-items/items/${itemId}`, { productId, newProductName, brand, packageSize, packageUnit });

export interface LoadReceiptAnalyticsParams {
  productIds?: string[];
  categoryIds?: string[];
  excludeCategoryIds?: string[];
  tagIds?: string[];
  payeeIds?: string[];
  brands?: string[];
  dateFrom?: string;
  dateTo?: string;
  metric?: ReceiptAnalyticsMetric;
  seriesBy?: ReceiptAnalyticsSeriesBy;
  granularity?: ReceiptAnalyticsGranularity;
  priceBasis?: ReceiptAnalyticsPriceBasis;
}

export const loadReceiptItemsAnalytics = async ({
  productIds,
  categoryIds,
  excludeCategoryIds,
  tagIds,
  payeeIds,
  brands,
  dateFrom,
  dateTo,
  metric = 'unitPrice',
  seriesBy = 'store',
  granularity = 'purchase',
  priceBasis = 'paid',
}: LoadReceiptAnalyticsParams = {}): Promise<ReceiptAnalyticsResponse> =>
  api.get('/receipt-items/analytics', {
    productIds: productIds?.length ? productIds.join(',') : undefined,
    categoryIds: categoryIds?.length ? categoryIds.join(',') : undefined,
    excludeCategoryIds: excludeCategoryIds?.length ? excludeCategoryIds.join(',') : undefined,
    tagIds: tagIds?.length ? tagIds.join(',') : undefined,
    payeeIds: payeeIds?.length ? payeeIds.join(',') : undefined,
    brands: brands?.length ? brands.join(',') : undefined,
    dateFrom,
    dateTo,
    metric,
    seriesBy,
    granularity,
    priceBasis,
  });

export const seedReceiptCategories = async (): Promise<SeedReceiptCategoriesResult> =>
  api.post('/receipt-items/categories/seed-receipt-presets');

export const syncReceiptTransaction = async ({
  transactionId,
}: {
  transactionId: string;
}): Promise<SyncReceiptTransactionResult> => api.post(`/receipt-items/transactions/${transactionId}/sync-categories`);

export const syncAllReceiptTransactions = async (): Promise<BatchSyncReceiptsResult> =>
  api.post('/receipt-items/transactions/sync-all-categories');

export const loadPendingEmailReceipts = async ({
  status = 'pending',
}: {
  status?: EmailReceiptStatus | 'all';
} = {}): Promise<PendingEmailReceiptModel[]> => api.get('/receipt-items/email-inbox', { status });

export const searchEmailInboxTransactions = async ({
  query,
  aroundDate,
}: {
  query?: string;
  aroundDate?: string;
} = {}): Promise<EmailReceiptCandidateMatch[]> =>
  api.get('/receipt-items/email-inbox/transactions', {
    q: query?.trim() || undefined,
    aroundDate: aroundDate || undefined,
  });

export const loadPendingEmailReceiptFile = async ({
  id,
  mimeType,
}: {
  id: string;
  mimeType: AttachmentMimeType;
}): Promise<Blob> => {
  const { blob } = await fetchBinaryDownload({
    path: `/receipt-items/email-inbox/${id}/file`,
    method: 'GET',
    accept: `${mimeType}, application/json`,
    feature: 'email-receipt-inbox',
  });

  return blob.type === mimeType ? blob : new Blob([blob], { type: mimeType });
};

export const attachPendingEmailReceipt = async ({
  id,
  transactionId,
  triggerExtract = false,
}: {
  id: string;
  transactionId: string;
  triggerExtract?: boolean;
}): Promise<AttachEmailReceiptResult> =>
  api.post(`/receipt-items/email-inbox/${id}/attach`, { transactionId, triggerExtract });

export const dismissPendingEmailReceipt = async ({ id }: { id: string }): Promise<PendingEmailReceiptModel> =>
  api.post(`/receipt-items/email-inbox/${id}/dismiss`);

export const dismissAllPendingEmailReceipts = async (): Promise<{ dismissed: number }> =>
  api.post('/receipt-items/email-inbox/dismiss-all');
