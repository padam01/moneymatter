import {
  API_ERROR_CODES,
  BASE_PRODUCT_UNITS,
  FEATURES,
  RECEIPT_ANALYTICS_GRANULARITIES,
  RECEIPT_ANALYTICS_METRICS,
  RECEIPT_ANALYTICS_SERIES_BY,
} from '@bt/shared/types';
import { recordId } from '@common/lib/zod/custom-types';
import { createController } from '@controllers/helpers/controller-factory';
import { ForbiddenError } from '@js/errors';
import { getRequestFeatureAccess } from '@middlewares/entitlements';
import {
  getProductDetails,
  listBrandItems,
  listBrands,
  listProducts,
  listUnprocessedAttachments,
  mergeBrands,
  mergeProducts,
  renameBrand,
  updateProduct,
} from '@services/receipt-items/products.service';
import { getReceiptItemsAnalytics } from '@services/receipt-items/receipt-analytics.service';
import {
  extractItemsFromAttachment,
  listTransactionReceiptItems,
  saveTransactionReceiptItems,
} from '@services/receipt-items/receipt-items.service';
import { z } from 'zod';

const transactionParamsSchema = z.object({
  params: z.object({ transactionId: recordId() }),
});

const attachmentParamsSchema = z.object({
  params: z.object({ attachmentId: recordId() }),
});

const saveItemSchema = z.object({
  rawName: z.string().trim().min(1).max(500),
  productId: recordId().nullable().optional(),
  newProductName: z.string().trim().min(1).max(200).nullable().optional(),
  defaultUnit: z.enum(BASE_PRODUCT_UNITS).nullable().optional(),
  brand: z.string().trim().max(120).nullable().optional(),
  quantity: z.number().positive(),
  unit: z.string().trim().max(32).nullable().optional(),
  normalizedQuantity: z.number().positive().nullable().optional(),
  unitPrice: z.number().nonnegative(),
  totalPrice: z.number().nonnegative(),
  position: z.number().int().nonnegative(),
});

const saveItemsSchema = z.object({
  params: z.object({ transactionId: recordId() }),
  body: z.object({
    attachmentId: recordId().nullable().optional(),
    items: z.array(saveItemSchema).max(500),
  }),
});

export const listTransactionReceiptItemsController = createController(
  transactionParamsSchema,
  async ({ user, params }) => {
    const data = await listTransactionReceiptItems({ userId: user.id, transactionId: params.transactionId });
    return { data };
  },
);

export const saveTransactionReceiptItemsController = createController(
  saveItemsSchema,
  async ({ user, params, body }) => {
    const data = await saveTransactionReceiptItems({
      userId: user.id,
      transactionId: params.transactionId,
      attachmentId: body.attachmentId ?? null,
      items: body.items,
    });
    return { data };
  },
);

export const extractAttachmentItemsController = createController(
  attachmentParamsSchema,
  async ({ user, params, req }) => {
    const access = await getRequestFeatureAccess({ req, feature: FEATURES.invoice_matching });
    if (access === 'denied') {
      throw new ForbiddenError({
        code: API_ERROR_CODES.planRequired,
        message: 'This feature is not included in your current plan.',
      });
    }

    const data = await extractItemsFromAttachment({
      userId: user.id,
      attachmentId: params.attachmentId,
      allowOperatorKey: access === 'trial',
    });

    return { data };
  },
  { inBackground: true },
);

const toStringArray = ({ value }: { value: unknown }): string[] | undefined => {
  if (value === undefined || value === null || value === '') return undefined;
  const rawList = Array.isArray(value) ? value : [value];
  const split = rawList
    .flatMap((entry) => String(entry).split(','))
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  return split.length ? split : undefined;
};

const parseDateQuery = ({ value, endOfDay }: { value: string | undefined; endOfDay?: boolean }): Date | undefined => {
  if (!value) return undefined;
  if (endOfDay && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return new Date(`${value}T23:59:59.999Z`);
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
};

const listProductsSchema = z.object({
  query: z.object({
    search: z.string().trim().max(200).optional(),
  }),
});

const updateProductSchema = z.object({
  params: z.object({ productId: recordId() }),
  body: z.object({
    name: z.string().trim().min(1).max(200).optional(),
    defaultUnit: z.enum(BASE_PRODUCT_UNITS).nullable().optional(),
    categoryId: recordId().nullable().optional(),
  }),
});

const mergeProductsSchema = z.object({
  body: z.object({
    targetProductId: recordId(),
    sourceProductIds: z.array(recordId()).min(1).max(100),
  }),
});

const emptySchema = z.object({});

const analyticsSchema = z.object({
  query: z.object({
    productIds: z.preprocess((value) => toStringArray({ value }), z.array(recordId()).optional()),
    payeeIds: z.preprocess((value) => toStringArray({ value }), z.array(recordId()).optional()),
    brands: z.preprocess((value) => toStringArray({ value }), z.array(z.string().max(120)).optional()),
    dateFrom: z.string().optional(),
    dateTo: z.string().optional(),
    metric: z.enum(RECEIPT_ANALYTICS_METRICS).default('unitPrice'),
    seriesBy: z.enum(RECEIPT_ANALYTICS_SERIES_BY).default('store'),
    granularity: z.enum(RECEIPT_ANALYTICS_GRANULARITIES).default('purchase'),
  }),
});

export const listProductsController = createController(listProductsSchema, async ({ user, query }) => {
  const data = await listProducts({ userId: user.id, search: query.search });
  return { data };
});

export const updateProductController = createController(updateProductSchema, async ({ user, params, body }) => {
  const data = await updateProduct({
    userId: user.id,
    productId: params.productId,
    name: body.name,
    defaultUnit: body.defaultUnit,
    categoryId: body.categoryId,
  });
  return { data };
});

export const mergeProductsController = createController(mergeProductsSchema, async ({ user, body }) => {
  const data = await mergeProducts({
    userId: user.id,
    targetProductId: body.targetProductId,
    sourceProductIds: body.sourceProductIds,
  });
  return { data };
});

export const listBrandsController = createController(emptySchema, async ({ user }) => {
  const data = await listBrands({ userId: user.id });
  return { data };
});

export const listUnprocessedAttachmentsController = createController(emptySchema, async ({ user }) => {
  const data = await listUnprocessedAttachments({ userId: user.id });
  return { data };
});

export const receiptItemsAnalyticsController = createController(analyticsSchema, async ({ user, query }) => {
  const data = await getReceiptItemsAnalytics({
    userId: user.id,
    productIds: query.productIds,
    payeeIds: query.payeeIds,
    brands: query.brands,
    dateFrom: parseDateQuery({ value: query.dateFrom }),
    dateTo: parseDateQuery({ value: query.dateTo, endOfDay: true }),
    metric: query.metric,
    seriesBy: query.seriesBy,
    granularity: query.granularity,
  });
  return { data };
});

const productParamsSchema = z.object({
  params: z.object({ productId: recordId() }),
});

const brandParamsSchema = z.object({
  params: z.object({ normalizedBrand: z.string().trim().min(1).max(120) }),
});

const renameBrandSchema = z.object({
  body: z.object({
    fromNormalizedBrand: z.string().trim().min(1).max(120),
    newName: z.string().trim().min(1).max(120),
  }),
});

const mergeBrandsSchema = z.object({
  body: z.object({
    targetBrand: z.string().trim().min(1).max(120),
    sourceNormalizedBrands: z.array(z.string().trim().min(1).max(120)).min(1).max(100),
  }),
});

export const productDetailsController = createController(productParamsSchema, async ({ user, params }) => {
  const data = await getProductDetails({ userId: user.id, productId: params.productId });
  return { data };
});

export const brandItemsController = createController(brandParamsSchema, async ({ user, params }) => {
  const data = await listBrandItems({ userId: user.id, normalizedBrand: params.normalizedBrand });
  return { data };
});

export const renameBrandController = createController(renameBrandSchema, async ({ user, body }) => {
  const data = await renameBrand({
    userId: user.id,
    fromNormalizedBrand: body.fromNormalizedBrand,
    newName: body.newName,
  });
  return { data };
});

export const mergeBrandsController = createController(mergeBrandsSchema, async ({ user, body }) => {
  const data = await mergeBrands({
    userId: user.id,
    targetBrand: body.targetBrand,
    sourceNormalizedBrands: body.sourceNormalizedBrands,
  });
  return { data };
});
