import { API_ERROR_CODES,
  BASE_PRODUCT_UNITS,
  FEATURES,
  RECEIPT_ANALYTICS_GRANULARITIES,
  RECEIPT_ANALYTICS_METRICS,
  RECEIPT_ANALYTICS_PRICE_BASES,
  RECEIPT_ANALYTICS_SERIES_BY,
} from '@bt/shared/types';
import { recordId } from '@common/lib/zod/custom-types';
import { createController } from '@controllers/helpers/controller-factory';
import { streamToResponse } from '@controllers/helpers/stream-to-response';
import { PlanRequiredError, ValidationError } from '@js/errors';
import { getRequestFeatureAccess } from '@middlewares/entitlements';
import {
  deleteProduct,
  deleteProductAlias,
  getProductDetails,
  listBrandItems,
  listBrands,
  listProducts,
  listUnprocessedAttachments,
  mergeBrands,
  mergeProducts,
  renameBrand,
  updateProduct,
  updateReceiptItem,
} from '@services/receipt-items/products.service';
import { getReceiptItemsAnalytics } from '@services/receipt-items/receipt-analytics.service';
import {
  extractItemsFromAttachment,
  listTransactionReceiptItems,
  saveTransactionReceiptItems,
} from '@services/receipt-items/receipt-items.service';
import { seedReceiptCategories } from '@services/receipt-items/seed-receipt-categories.service';
import {
  syncAllTransactionsFromReceiptItems,
  syncTransactionFromReceiptItems,
} from '@services/receipt-items/sync-transaction-from-items.service';
import {
  attachPendingEmailReceipt,
  dismissAllPendingEmailReceipts,
  dismissPendingEmailReceipt,
  getPendingEmailReceiptFile,
  listPendingEmailReceipts,
  searchEmailInboxTransactions,
} from '@services/webhooks/email-receipt-inbox.service';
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
  categoryId: recordId().nullable().optional(),
  brand: z.string().trim().max(120).nullable().optional(),
  quantity: z.number().positive(),
  unit: z.string().trim().max(32).nullable().optional(),
  packageSize: z.number().positive().nullable().optional(),
  packageUnit: z.string().trim().max(32).nullable().optional(),
  normalizedQuantity: z.number().positive().nullable().optional(),
  normalizedUnit: z.enum(BASE_PRODUCT_UNITS).nullable().optional(),
  unitPrice: z.number().nonnegative(),
  totalPrice: z.number().nonnegative(),
  originalUnitPrice: z.number().nonnegative().nullable().optional(),
  originalTotalPrice: z.number().nonnegative().nullable().optional(),
  discountAmount: z.number().nonnegative().nullable().optional(),
  position: z.number().int().nonnegative(),
});

const saveItemsSchema = z.object({
  params: z.object({ transactionId: recordId() }),
  body: z.object({
    attachmentId: recordId().nullable().optional(),
    syncTransaction: z.boolean().optional(),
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
      syncTransaction: body.syncTransaction,
    });
    return { data };
  },
);

export const extractAttachmentItemsController = createController(
  attachmentParamsSchema,
  async ({ user, params, req }) => {
    const access = await getRequestFeatureAccess({ req, feature: FEATURES.invoice_matching });
    if (access === 'denied') {
      throw new PlanRequiredError({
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
    const parsedEnd = new Date(`${value}T23:59:59.999Z`);
    if (Number.isNaN(parsedEnd.getTime())) {
      throw new ValidationError({ message: `Invalid date: ${value}` });
    }
    return parsedEnd;
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new ValidationError({ message: `Invalid date: ${value}` });
  }
  return parsed;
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
    excludeFromPriceAnalytics: z.boolean().optional(),
    tagIds: z.array(recordId()).max(50).optional(),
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
    categoryIds: z.preprocess((value) => toStringArray({ value }), z.array(recordId()).optional()),
    excludeCategoryIds: z.preprocess((value) => toStringArray({ value }), z.array(recordId()).optional()),
    tagIds: z.preprocess((value) => toStringArray({ value }), z.array(recordId()).optional()),
    payeeIds: z.preprocess((value) => toStringArray({ value }), z.array(recordId()).optional()),
    brands: z.preprocess((value) => toStringArray({ value }), z.array(z.string().max(120)).optional()),
    dateFrom: z.string().optional(),
    dateTo: z.string().optional(),
    metric: z.enum(RECEIPT_ANALYTICS_METRICS).default('unitPrice'),
    seriesBy: z.enum(RECEIPT_ANALYTICS_SERIES_BY).default('store'),
    granularity: z.enum(RECEIPT_ANALYTICS_GRANULARITIES).default('purchase'),
    priceBasis: z.enum(RECEIPT_ANALYTICS_PRICE_BASES).default('paid'),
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
    excludeFromPriceAnalytics: body.excludeFromPriceAnalytics,
    tagIds: body.tagIds,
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
    categoryIds: query.categoryIds,
    excludeCategoryIds: query.excludeCategoryIds,
    tagIds: query.tagIds,
    payeeIds: query.payeeIds,
    brands: query.brands,
    dateFrom: parseDateQuery({ value: query.dateFrom }),
    dateTo: parseDateQuery({ value: query.dateTo, endOfDay: true }),
    metric: query.metric,
    seriesBy: query.seriesBy,
    granularity: query.granularity,
    priceBasis: query.priceBasis,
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

const aliasParamsSchema = z.object({
  params: z.object({ aliasId: recordId() }),
});

const updateReceiptItemSchema = z.object({
  params: z.object({ itemId: recordId() }),
  body: z.object({
    productId: recordId().nullable().optional(),
    newProductName: z.string().trim().min(1).max(200).nullable().optional(),
    brand: z.string().trim().max(120).nullable().optional(),
    unit: z.string().trim().max(32).nullable().optional(),
    packageSize: z.number().positive().nullable().optional(),
    packageUnit: z.string().trim().max(32).nullable().optional(),
  }),
});

export const deleteProductController = createController(productParamsSchema, async ({ user, params }) => {
  await deleteProduct({ userId: user.id, productId: params.productId });
});

export const deleteProductAliasController = createController(aliasParamsSchema, async ({ user, params }) => {
  await deleteProductAlias({ userId: user.id, aliasId: params.aliasId });
});

export const updateReceiptItemController = createController(updateReceiptItemSchema, async ({ user, params, body }) => {
  const data = await updateReceiptItem({
    userId: user.id,
    itemId: params.itemId,
    productId: body.productId,
    newProductName: body.newProductName,
    brand: body.brand,
    unit: body.unit,
    packageSize: body.packageSize,
    packageUnit: body.packageUnit,
  });
  return { data };
});

export const seedReceiptCategoriesController = createController(emptySchema, async ({ user }) => {
  const data = await seedReceiptCategories({ userId: user.id });
  return { data };
});

export const syncTransactionCategoriesController = createController(
  transactionParamsSchema,
  async ({ user, params }) => {
    const data = await syncTransactionFromReceiptItems({
      userId: user.id,
      transactionId: params.transactionId,
    });
    return { data };
  },
);

export const syncAllTransactionsCategoriesController = createController(emptySchema, async ({ user }) => {
  const data = await syncAllTransactionsFromReceiptItems({ userId: user.id });
  return { data };
});

const listEmailInboxSchema = z.object({
  query: z.object({
    status: z.enum(['pending', 'attached', 'dismissed', 'all']).optional(),
  }),
});

const searchEmailInboxTxSchema = z.object({
  query: z.object({
    q: z.string().trim().max(120).optional(),
    aroundDate: z.string().trim().max(40).optional(),
  }),
});

const emailReceiptParamsSchema = z.object({
  params: z.object({ id: recordId() }),
});

const attachEmailReceiptSchema = z.object({
  params: z.object({ id: recordId() }),
  body: z.object({
    transactionId: recordId(),
    triggerExtract: z.boolean().optional(),
  }),
});

export const listPendingEmailReceiptsController = createController(
  listEmailInboxSchema,
  async ({ user, query }) => {
    const data = await listPendingEmailReceipts({
      userId: user.id,
      status: query.status ?? 'pending',
    });
    return { data };
  },
);

export const searchEmailInboxTransactionsController = createController(
  searchEmailInboxTxSchema,
  async ({ user, query }) => {
    const data = await searchEmailInboxTransactions({
      userId: user.id,
      query: query.q,
      aroundDate: query.aroundDate,
    });
    return { data };
  },
);

export const getPendingEmailReceiptFileController = createController(
  emailReceiptParamsSchema,
  async ({ user, params, res }) => {
    const { receipt, stream } = await getPendingEmailReceiptFile({ userId: user.id, id: params.id });

    res.setHeader('Content-Type', receipt.mimeType);
    res.setHeader('Content-Length', String(receipt.size));
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(receipt.filename)}`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, max-age=300');

    await streamToResponse({
      res,
      stream,
      failure: {
        message: 'Email receipt preview stream failed',
        code: 'EMAIL_RECEIPT_STREAM_FAILED',
        context: { receiptId: params.id },
      },
    });
  },
);

export const attachPendingEmailReceiptController = createController(
  attachEmailReceiptSchema,
  async ({ user, params, body }) => {
    const data = await attachPendingEmailReceipt({
      userId: user.id,
      id: params.id,
      transactionId: body.transactionId,
      triggerExtract: body.triggerExtract ?? false,
    });
    return { data };
  },
);

export const dismissPendingEmailReceiptController = createController(
  emailReceiptParamsSchema,
  async ({ user, params }) => {
    const data = await dismissPendingEmailReceipt({ userId: user.id, id: params.id });
    return { data };
  },
);

export const dismissAllPendingEmailReceiptsController = createController(emptySchema, async ({ user }) => {
  const data = await dismissAllPendingEmailReceipts({ userId: user.id });
  return { data };
});
