import {
  AI_FEATURE,
  type ExtractReceiptItemsResult,
  FEATURES,
  type ReceiptItemModel,
  type RecordId,
  type SaveReceiptItemInput,
  SHARE_PERMISSIONS,
} from '@bt/shared/types';
import { roundMoneyValues } from '@common/lib/currency-precision';
import { Money } from '@common/types/money';
import { findOrThrowNotFound } from '@common/utils/find-or-throw-not-found';
import { t } from '@i18n/index';
import { ConflictError, NotFoundError } from '@js/errors';
import { logger } from '@js/utils/logger';
import Categories from '@models/categories.model';
import { connection } from '@models/index';
import ProductAliases from '@models/product-aliases.model';
import Products from '@models/products.model';
import ReceiptItems from '@models/receipt-items.model';
import TransactionAttachments from '@models/transaction-attachments.model';
import { createAIClient } from '@services/ai';
import { getAttachmentFile } from '@services/attachments/attachments.service';
import { extractReceiptItems } from '@services/document-extraction/extract-receipt-items.service';
import { recordFeatureUse } from '@services/entitlements/feature-trial.service';
import { getTransactionById } from '@services/transactions/get-by-id';
import { getUserSettings } from '@services/user-settings/get-user-settings';
import type { Readable } from 'node:stream';
import { Op, type Transaction, UniqueConstraintError } from 'sequelize';

import { normalizeOptionalBrand, normalizeProductText } from './normalize-text';
import { normalizeReceiptItemQuantity } from './normalize-units';
import { syncTransactionFromReceiptItems } from './sync-transaction-from-items.service';

async function streamToBuffer({ stream }: { stream: Readable }): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function serializeReceiptItem({ item }: { item: ReceiptItems }): ReceiptItemModel {
  const createdAt = item.createdAt instanceof Date ? item.createdAt.toISOString() : String(item.createdAt);
  const updatedAt = item.updatedAt instanceof Date ? item.updatedAt.toISOString() : String(item.updatedAt);

  return {
    id: item.id,
    userId: item.userId,
    transactionId: item.transactionId,
    attachmentId: item.attachmentId,
    productId: item.productId,
    productName: item.product?.name ?? null,
    rawName: item.rawName,
    brand: item.brand,
    quantity: item.quantity,
    unit: item.unit,
    normalizedQuantity: item.normalizedQuantity,
    normalizedUnit: item.normalizedUnit ?? null,
    unitPrice: item.unitPrice.toNumber(),
    totalPrice: item.totalPrice.toNumber(),
    originalUnitPrice: item.originalUnitPrice ? item.originalUnitPrice.toNumber() : null,
    originalTotalPrice: item.originalTotalPrice ? item.originalTotalPrice.toNumber() : null,
    discountAmount: item.discountAmount ? item.discountAmount.toNumber() : null,
    position: item.position,
    createdAt,
    updatedAt,
  };
}

export async function listTransactionReceiptItems({
  userId,
  transactionId,
}: {
  userId: number;
  transactionId: RecordId;
}): Promise<ReceiptItemModel[]> {
  await findOrThrowNotFound({
    query: getTransactionById({ id: transactionId, userId, requiredPermission: SHARE_PERMISSIONS.read }),
    message: t({ key: 'attachments.transactionNotFound' }),
  });

  const rows = await ReceiptItems.findAll({
    where: { transactionId },
    include: [{ model: Products, as: 'product', attributes: ['id', 'name'], required: false }],
    order: [['position', 'ASC']],
  });

  return rows.map((item) => serializeReceiptItem({ item }));
}

export async function extractItemsFromAttachment({
  userId,
  attachmentId,
  allowOperatorKey = false,
}: {
  userId: number;
  attachmentId: RecordId;
  allowOperatorKey?: boolean;
}): Promise<ExtractReceiptItemsResult> {
  const { attachment, stream } = await getAttachmentFile({ userId, id: attachmentId });
  const { tx, access } = await findOrThrowNotFound({
    query: getTransactionById({ id: attachment.transactionId, userId, requiredPermission: SHARE_PERMISSIONS.write }),
    message: t({ key: 'attachments.transactionNotFound' }),
  });

  const [claimedCount] = await TransactionAttachments.update(
    { itemsExtractionStatus: 'pending' },
    {
      where: {
        id: attachment.id,
        [Op.or]: [{ itemsExtractionStatus: null }, { itemsExtractionStatus: { [Op.ne]: 'pending' } }],
      },
    },
  );
  if (claimedCount === 0) {
    throw new ConflictError({ message: 'Receipt item extraction is already in progress for this attachment.' });
  }

  try {
    const bytes = await streamToBuffer({ stream });
    const result = await extractReceiptItems({
      userId,
      catalogUserId: access.ownerUserId,
      bytes,
      payeeId: tx.payeeId ?? null,
      transactionTotal: tx.amount.toNumber(),
      transactionCurrency: tx.currencyCode,
      allowOperatorKey,
    });

    if (allowOperatorKey) {
      try {
        await recordFeatureUse({ userId, feature: FEATURES.invoice_matching });
      } catch (error) {
        logger.error('[Receipt Items] Could not record the spent free try', { userId, error });
      }
    }

    await attachment.update({
      itemsExtractionStatus: 'completed',
      itemsExtractedAt: new Date(),
    });

    return result;
  } catch (error) {
    await attachment.update({ itemsExtractionStatus: 'failed' });
    throw error;
  }
}

async function resolveOrCreateProduct({
  userId,
  item,
  inferredDefaultUnit,
  transaction,
}: {
  userId: number;
  item: SaveReceiptItemInput;
  inferredDefaultUnit?: 'pcs' | 'kg' | 'l' | null;
  transaction: Transaction;
}): Promise<{ id: RecordId; defaultUnit: string | null } | null> {
  let validCategoryId: RecordId | null = null;
  if (item.categoryId) {
    const ownedCategory = await Categories.findOne({
      where: { id: item.categoryId, userId },
      attributes: ['id'],
      transaction,
    });
    if (ownedCategory) validCategoryId = ownedCategory.id;
  }

  const preferredUnit = item.defaultUnit ?? inferredDefaultUnit ?? null;

  if (item.productId) {
    const existing = await Products.findOne({ where: { id: item.productId, userId }, transaction });
    if (existing) {
      const updates: Partial<{ categoryId: RecordId | null; defaultUnit: string | null }> = {};
      if (!existing.categoryId && validCategoryId) updates.categoryId = validCategoryId;
      if (!existing.defaultUnit && preferredUnit) updates.defaultUnit = preferredUnit;
      if (Object.keys(updates).length) {
        await existing.update(updates, { transaction });
      }
      return { id: existing.id, defaultUnit: updates.defaultUnit ?? existing.defaultUnit };
    }
  }

  const candidateName = item.newProductName?.trim();
  if (!candidateName) return null;

  const normalizedName = normalizeProductText({ raw: candidateName });
  if (!normalizedName) return null;

  const [product, created] = await Products.findOrCreate({
    where: { userId, normalizedName },
    defaults: {
      userId,
      name: candidateName,
      normalizedName,
      defaultUnit: preferredUnit,
      categoryId: validCategoryId,
    },
    transaction,
  });

  if (!created) {
    const updates: Partial<{ categoryId: RecordId | null; defaultUnit: string | null }> = {};
    if (!product.categoryId && validCategoryId) updates.categoryId = validCategoryId;
    if (!product.defaultUnit && preferredUnit) updates.defaultUnit = preferredUnit;
    if (Object.keys(updates).length) {
      await product.update(updates, { transaction });
    }
  }

  return { id: product.id, defaultUnit: product.defaultUnit };
}

async function upsertProductAlias({
  userId,
  productId,
  payeeId,
  rawName,
  brand,
  normalizedBrand,
  packageSize,
  packageUnit,
  transaction,
}: {
  userId: number;
  productId: RecordId;
  payeeId: RecordId | null;
  rawName: string;
  brand: string | null;
  normalizedBrand: string | null;
  packageSize?: number | null;
  packageUnit?: string | null;
  transaction: Transaction;
}): Promise<void> {
  const normalizedName = normalizeProductText({ raw: rawName });
  if (!normalizedName) return;

  const hasPackage =
    packageSize !== undefined &&
    packageSize !== null &&
    Number.isFinite(packageSize) &&
    packageSize > 0 &&
    Boolean(packageUnit?.trim());

  const aliasUpdateFields = {
    productId,
    rawName,
    brand,
    normalizedBrand,
    ...(hasPackage
      ? {
          defaultPackageSize: packageSize,
          defaultPackageUnit: packageUnit!.trim().toLowerCase(),
        }
      : {}),
  };

  const existing = await ProductAliases.findOne({
    where: { userId, normalizedName, payeeId },
    transaction,
  });

  if (existing) {
    await existing.update(aliasUpdateFields, { transaction });
  } else {
    try {
      await connection.sequelize.transaction({ transaction }, async (savepoint) => {
        await ProductAliases.create(
          {
            userId,
            productId,
            payeeId,
            rawName,
            normalizedName,
            brand,
            normalizedBrand,
            defaultPackageSize: hasPackage ? packageSize : null,
            defaultPackageUnit: hasPackage ? packageUnit!.trim().toLowerCase() : null,
          },
          { transaction: savepoint },
        );
      });
    } catch (error) {
      if (!(error instanceof UniqueConstraintError)) throw error;
      const retried = await ProductAliases.findOne({
        where: { userId, normalizedName, payeeId },
        transaction,
      });
      if (!retried) throw error;
      await retried.update(aliasUpdateFields, { transaction });
    }
  }
}

export async function saveTransactionReceiptItems({
  userId,
  transactionId,
  attachmentId = null,
  items,
  syncTransaction,
}: {
  userId: number;
  transactionId: RecordId;
  attachmentId?: RecordId | null;
  items: SaveReceiptItemInput[];
  syncTransaction?: boolean;
}): Promise<ReceiptItemModel[]> {
  const { tx, access } = await findOrThrowNotFound({
    query: getTransactionById({ id: transactionId, userId, requiredPermission: SHARE_PERMISSIONS.write }),
    message: t({ key: 'attachments.transactionNotFound' }),
  });
  const ownerUserId = access.ownerUserId;

  if (attachmentId) {
    const attachment = await TransactionAttachments.findOne({
      where: { id: attachmentId, transactionId },
      attributes: ['id'],
    });
    if (!attachment) {
      throw new NotFoundError({ message: t({ key: 'attachments.attachmentNotFound' }) });
    }
  }

  await connection.sequelize.transaction(async (dbTransaction) => {
    await ReceiptItems.destroy({ where: { transactionId }, transaction: dbTransaction });

    for (const [index, item] of items.entries()) {
      const rawName = item.rawName.trim();
      const hasExplicitPackage = Boolean(item.packageSize && item.packageUnit);
      const computedNorm = normalizeReceiptItemQuantity({
        quantity: item.quantity,
        unit: item.unit,
        packageSize: item.packageSize,
        packageUnit: item.packageUnit,
        rawName,
      });
      const resolvedProduct = await resolveOrCreateProduct({
        userId: ownerUserId,
        item,
        inferredDefaultUnit: computedNorm.normalizedUnit,
        transaction: dbTransaction,
      });
      const productId = resolvedProduct?.id ?? null;
      const productDefaultUnit = resolvedProduct?.defaultUnit ?? null;
      const { brand, normalizedBrand } = normalizeOptionalBrand({ brand: item.brand });

      const isCountOnlyForMassVolProduct =
        !hasExplicitPackage &&
        (productDefaultUnit === 'kg' || productDefaultUnit === 'l') &&
        (computedNorm.normalizedUnit === 'pcs' || computedNorm.normalizedUnit === null);

      const normalizedQuantity = isCountOnlyForMassVolProduct
        ? null
        : hasExplicitPackage
          ? computedNorm.normalizedQuantity
          : (item.normalizedQuantity ?? computedNorm.normalizedQuantity);
      const normalizedUnit = isCountOnlyForMassVolProduct
        ? null
        : hasExplicitPackage
          ? computedNorm.normalizedUnit
          : normalizedQuantity !== null
            ? (item.normalizedUnit ?? computedNorm.normalizedUnit)
            : null;

      const rawDiscount =
        item.discountAmount !== undefined && item.discountAmount !== null && item.discountAmount > 0
          ? item.discountAmount
          : null;
      const rawOrigTotal =
        item.originalTotalPrice !== undefined &&
        item.originalTotalPrice !== null &&
        item.originalTotalPrice > item.totalPrice
          ? item.originalTotalPrice
          : null;
      const effectiveOrigTotal = rawOrigTotal ?? (rawDiscount !== null ? item.totalPrice + rawDiscount : null);
      const effectiveDiscount =
        effectiveOrigTotal !== null ? (rawDiscount ?? Math.max(0, effectiveOrigTotal - item.totalPrice)) : null;
      const effectiveOrigUnitPrice =
        effectiveOrigTotal !== null
          ? item.originalUnitPrice !== undefined && item.originalUnitPrice !== null && item.originalUnitPrice > 0
            ? item.originalUnitPrice
            : item.quantity > 0
              ? effectiveOrigTotal / item.quantity
              : effectiveOrigTotal
          : null;

      const rounded = await roundMoneyValues({
        values: {
          unitPrice: Money.fromDecimal(item.unitPrice),
          totalPrice: Money.fromDecimal(item.totalPrice),
          ...(effectiveOrigUnitPrice !== null && {
            originalUnitPrice: Money.fromDecimal(effectiveOrigUnitPrice),
          }),
          ...(effectiveOrigTotal !== null && {
            originalTotalPrice: Money.fromDecimal(effectiveOrigTotal),
          }),
          ...(effectiveDiscount !== null && {
            discountAmount: Money.fromDecimal(effectiveDiscount),
          }),
        },
        userId: access.ownerUserId,
        currencyCode: tx.currencyCode,
        mode: 'half-up',
      });

      await ReceiptItems.create(
        {
          userId: ownerUserId,
          transactionId,
          attachmentId,
          productId,
          rawName,
          brand,
          normalizedBrand,
          quantity: item.quantity,
          unit: item.unit?.trim() || null,
          normalizedQuantity,
          normalizedUnit,
          unitPrice: rounded.unitPrice,
          totalPrice: rounded.totalPrice,
          originalUnitPrice: rounded.originalUnitPrice ?? null,
          originalTotalPrice: rounded.originalTotalPrice ?? null,
          discountAmount: rounded.discountAmount ?? null,
          position: item.position ?? index,
        },
        { transaction: dbTransaction },
      );

      if (productId && rawName) {
        await upsertProductAlias({
          userId: ownerUserId,
          productId,
          payeeId: tx.payeeId ?? null,
          rawName,
          brand,
          normalizedBrand,
          packageSize: item.packageSize,
          packageUnit: item.packageUnit,
          transaction: dbTransaction,
        });
      }
    }

    if (attachmentId) {
      await TransactionAttachments.update(
        { itemsExtractionStatus: 'completed', itemsExtractedAt: new Date() },
        { where: { id: attachmentId, transactionId }, transaction: dbTransaction },
      );
    }
  });

  const shouldSync =
    syncTransaction !== undefined
      ? syncTransaction
      : Boolean((await getUserSettings({ userId })).receiptItems?.autoSyncTransactionCategories);

  if (shouldSync) {
    await syncTransactionFromReceiptItems({ userId, transactionId }).catch((error) => {
      logger.warn('[Receipt Items] Transaction category/tag sync failed', {
        userId,
        transactionId,
        error: error instanceof Error ? error.message : String(error),
      });
    });
  }

  return listTransactionReceiptItems({ userId, transactionId });
}

/**
 * Best-effort background hook invoked after an attachment upload: when the user opted into
 * `autoExtractOnUpload`, extracts and saves receipt line items without blocking or failing the upload.
 */
export async function autoExtractReceiptItemsForAttachment({
  userId,
  attachmentId,
  transactionId,
  allowOperatorKey = false,
}: {
  userId: number;
  attachmentId: RecordId;
  transactionId: RecordId;
  allowOperatorKey?: boolean;
}): Promise<void> {
  try {
    const settings = await getUserSettings({ userId });
    if (!settings.receiptItems?.autoExtractOnUpload) return;

    const existingCount = await ReceiptItems.count({ where: { transactionId } });
    if (existingCount > 0) return;

    const aiClient = await createAIClient({ userId, feature: AI_FEATURE.receiptParsing, allowOperatorKey });
    if (!aiClient) return;

    const result = await extractItemsFromAttachment({ userId, attachmentId, allowOperatorKey });
    if (!result.items.length) return;

    await saveTransactionReceiptItems({
      userId,
      transactionId,
      attachmentId,
      items: result.items.map((item) => ({
        rawName: item.rawName,
        productId: item.suggestedProductId,
        newProductName: item.suggestedProductId ? null : item.suggestedProductName,
        defaultUnit: item.normalizedUnit,
        categoryId: item.suggestedCategoryId,
        brand: item.brand,
        quantity: item.quantity,
        unit: item.unit,
        packageSize: item.packageSize ?? null,
        packageUnit: item.packageUnit ?? null,
        normalizedQuantity: item.normalizedQuantity,
        normalizedUnit: item.normalizedUnit,
        unitPrice: item.unitPrice,
        totalPrice: item.totalPrice,
        originalUnitPrice: item.originalUnitPrice,
        originalTotalPrice: item.originalTotalPrice,
        discountAmount: item.discountAmount,
        position: item.position,
      })),
    });
  } catch (error) {
    logger.warn('[Receipt Items] Auto-extract on upload failed', {
      userId,
      attachmentId,
      transactionId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
