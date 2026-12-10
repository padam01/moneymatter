import type {
  BaseProductUnit,
  BatchSyncReceiptsResult,
  BrandSummary,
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

import { makeRequest } from './common';

export function listReceiptItems<R extends boolean | undefined = undefined>({
  transactionId,
  raw,
}: {
  transactionId: string;
  raw?: R;
}) {
  return makeRequest<ReceiptItemModel[], R>({
    method: 'get',
    url: `/receipt-items/transactions/${transactionId}/items`,
    raw,
  });
}

export function saveReceiptItems<R extends boolean | undefined = undefined>({
  transactionId,
  attachmentId = null,
  syncTransaction,
  items,
  raw,
}: {
  transactionId: string;
  attachmentId?: string | null;
  syncTransaction?: boolean;
  items: SaveReceiptItemInput[];
  raw?: R;
}) {
  return makeRequest<ReceiptItemModel[], R>({
    method: 'put',
    url: `/receipt-items/transactions/${transactionId}/items`,
    payload: { attachmentId, syncTransaction, items },
    raw,
  });
}

export function listProducts<R extends boolean | undefined = undefined>({
  search,
  raw,
}: {
  search?: string;
  raw?: R;
} = {}) {
  return makeRequest<ProductSummary[], R>({
    method: 'get',
    url: '/receipt-items/products',
    payload: search ? { search } : null,
    raw,
  });
}

export function updateProduct<R extends boolean | undefined = undefined>({
  productId,
  name,
  defaultUnit,
  categoryId,
  tagIds,
  raw,
}: {
  productId: string;
  name?: string;
  defaultUnit?: BaseProductUnit | null;
  categoryId?: string | null;
  tagIds?: string[];
  raw?: R;
}) {
  return makeRequest<ProductSummary, R>({
    method: 'patch',
    url: `/receipt-items/products/${productId}`,
    payload: { name, defaultUnit, categoryId, tagIds },
    raw,
  });
}

export function deleteProduct<R extends boolean | undefined = undefined>({
  productId,
  raw,
}: {
  productId: string;
  raw?: R;
}) {
  return makeRequest<void, R>({
    method: 'delete',
    url: `/receipt-items/products/${productId}`,
    raw,
  });
}

export function mergeProducts<R extends boolean | undefined = undefined>({
  targetProductId,
  sourceProductIds,
  raw,
}: {
  targetProductId: string;
  sourceProductIds: string[];
  raw?: R;
}) {
  return makeRequest<ProductSummary, R>({
    method: 'post',
    url: '/receipt-items/products/merge',
    payload: { targetProductId, sourceProductIds },
    raw,
  });
}

export function getProductDetails<R extends boolean | undefined = undefined>({
  productId,
  raw,
}: {
  productId: string;
  raw?: R;
}) {
  return makeRequest<ProductDetailsResponse, R>({
    method: 'get',
    url: `/receipt-items/products/${productId}/details`,
    raw,
  });
}

export function deleteProductAlias<R extends boolean | undefined = undefined>({
  aliasId,
  raw,
}: {
  aliasId: string;
  raw?: R;
}) {
  return makeRequest<void, R>({
    method: 'delete',
    url: `/receipt-items/aliases/${aliasId}`,
    raw,
  });
}

export function updateReceiptItem<R extends boolean | undefined = undefined>({
  itemId,
  productId,
  brand,
  raw,
}: {
  itemId: string;
  productId?: string | null;
  brand?: string | null;
  raw?: R;
}) {
  return makeRequest<ProductDetailItem, R>({
    method: 'patch',
    url: `/receipt-items/items/${itemId}`,
    payload: { productId, brand },
    raw,
  });
}

export function listBrands<R extends boolean | undefined = undefined>({ raw }: { raw?: R } = {}) {
  return makeRequest<BrandSummary[], R>({
    method: 'get',
    url: '/receipt-items/brands',
    raw,
  });
}

export function renameBrand<R extends boolean | undefined = undefined>({
  fromNormalizedBrand,
  newName,
  raw,
}: {
  fromNormalizedBrand: string;
  newName: string;
  raw?: R;
}) {
  return makeRequest<{ brand: string; normalizedBrand: string }, R>({
    method: 'patch',
    url: '/receipt-items/brands',
    payload: { fromNormalizedBrand, newName },
    raw,
  });
}

export function mergeBrands<R extends boolean | undefined = undefined>({
  targetBrand,
  sourceNormalizedBrands,
  raw,
}: {
  targetBrand: string;
  sourceNormalizedBrands: string[];
  raw?: R;
}) {
  return makeRequest<{ brand: string; normalizedBrand: string }, R>({
    method: 'post',
    url: '/receipt-items/brands/merge',
    payload: { targetBrand, sourceNormalizedBrands },
    raw,
  });
}

export function listBrandItems<R extends boolean | undefined = undefined>({
  normalizedBrand,
  raw,
}: {
  normalizedBrand: string;
  raw?: R;
}) {
  return makeRequest<ProductDetailItem[], R>({
    method: 'get',
    url: `/receipt-items/brands/${encodeURIComponent(normalizedBrand)}/items`,
    raw,
  });
}

export function listUnprocessedAttachments<R extends boolean | undefined = undefined>({ raw }: { raw?: R } = {}) {
  return makeRequest<UnprocessedReceiptAttachment[], R>({
    method: 'get',
    url: '/receipt-items/attachments/unprocessed',
    raw,
  });
}

export function getReceiptAnalytics<R extends boolean | undefined = undefined>({
  productIds,
  categoryIds,
  tagIds,
  payeeIds,
  brands,
  dateFrom,
  dateTo,
  metric,
  priceBasis,
  seriesBy,
  granularity,
  raw,
}: {
  productIds?: string[];
  categoryIds?: string[];
  tagIds?: string[];
  payeeIds?: string[];
  brands?: string[];
  dateFrom?: string;
  dateTo?: string;
  metric?: ReceiptAnalyticsMetric;
  priceBasis?: ReceiptAnalyticsPriceBasis;
  seriesBy?: ReceiptAnalyticsSeriesBy;
  granularity?: ReceiptAnalyticsGranularity;
  raw?: R;
} = {}) {
  const payload: Record<string, string> = {};
  if (productIds?.length) payload.productIds = productIds.join(',');
  if (categoryIds?.length) payload.categoryIds = categoryIds.join(',');
  if (tagIds?.length) payload.tagIds = tagIds.join(',');
  if (payeeIds?.length) payload.payeeIds = payeeIds.join(',');
  if (brands?.length) payload.brands = brands.join(',');
  if (dateFrom) payload.dateFrom = dateFrom;
  if (dateTo) payload.dateTo = dateTo;
  if (metric) payload.metric = metric;
  if (priceBasis) payload.priceBasis = priceBasis;
  if (seriesBy) payload.seriesBy = seriesBy;
  if (granularity) payload.granularity = granularity;

  return makeRequest<ReceiptAnalyticsResponse, R>({
    method: 'get',
    url: '/receipt-items/analytics',
    payload: Object.keys(payload).length ? payload : null,
    raw,
  });
}

export function seedReceiptCategories<R extends boolean | undefined = undefined>({ raw }: { raw?: R } = {}) {
  return makeRequest<SeedReceiptCategoriesResult, R>({
    method: 'post',
    url: '/receipt-items/categories/seed-receipt-presets',
    raw,
  });
}

export function syncReceiptTransaction<R extends boolean | undefined = undefined>({
  transactionId,
  raw,
}: {
  transactionId: string;
  raw?: R;
}) {
  return makeRequest<SyncReceiptTransactionResult, R>({
    method: 'post',
    url: `/receipt-items/transactions/${transactionId}/sync-categories`,
    raw,
  });
}

export function syncAllReceiptTransactions<R extends boolean | undefined = undefined>({ raw }: { raw?: R } = {}) {
  return makeRequest<BatchSyncReceiptsResult, R>({
    method: 'post',
    url: '/receipt-items/transactions/sync-all-categories',
    raw,
  });
}
