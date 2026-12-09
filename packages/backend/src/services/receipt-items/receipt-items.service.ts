import {
  type ExtractReceiptItemsResult,
  type ReceiptItemModel,
  type RecordId,
  type SaveReceiptItemInput,
  SHARE_PERMISSIONS,
} from '@bt/shared/types';
import { roundMoneyValues } from '@common/lib/currency-precision';
import { Money } from '@common/types/money';
import { findOrThrowNotFound } from '@common/utils/find-or-throw-not-found';
import { t } from '@i18n/index';
import { connection } from '@models/index';
import ProductAliases from '@models/product-aliases.model';
import Products from '@models/products.model';
import ReceiptItems from '@models/receipt-items.model';
import TransactionAttachments from '@models/transaction-attachments.model';
import { getAttachmentFile } from '@services/attachments/attachments.service';
import { extractReceiptItems } from '@services/document-extraction/extract-receipt-items.service';
import { getTransactionById } from '@services/transactions/get-by-id';
import type { Readable } from 'node:stream';
import type { Transaction } from 'sequelize';

import { normalizeOptionalBrand, normalizeProductText } from './normalize-text';
import { normalizeQuantityAndUnit } from './normalize-units';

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
    unitPrice: item.unitPrice.toNumber(),
    totalPrice: item.totalPrice.toNumber(),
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
  const { tx } = await findOrThrowNotFound({
    query: getTransactionById({ id: attachment.transactionId, userId, requiredPermission: SHARE_PERMISSIONS.read }),
    message: t({ key: 'attachments.transactionNotFound' }),
  });

  await attachment.update({ itemsExtractionStatus: 'pending' });

  try {
    const bytes = await streamToBuffer({ stream });
    const result = await extractReceiptItems({
      userId,
      bytes,
      payeeId: tx.payeeId ?? null,
      transactionTotal: tx.amount.toNumber(),
      allowOperatorKey,
    });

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
  transaction,
}: {
  userId: number;
  item: SaveReceiptItemInput;
  transaction: Transaction;
}): Promise<RecordId | null> {
  if (item.productId) {
    const existing = await Products.findOne({ where: { id: item.productId, userId }, transaction });
    if (existing) return existing.id;
  }

  const candidateName = item.newProductName?.trim();
  if (!candidateName) return null;

  const normalizedName = normalizeProductText({ raw: candidateName });
  if (!normalizedName) return null;

  const [product] = await Products.findOrCreate({
    where: { userId, normalizedName },
    defaults: {
      userId,
      name: candidateName,
      normalizedName,
      defaultUnit: item.defaultUnit ?? null,
    },
    transaction,
  });

  return product.id;
}

async function upsertProductAlias({
  userId,
  productId,
  payeeId,
  rawName,
  brand,
  normalizedBrand,
  transaction,
}: {
  userId: number;
  productId: RecordId;
  payeeId: RecordId | null;
  rawName: string;
  brand: string | null;
  normalizedBrand: string | null;
  transaction: Transaction;
}): Promise<void> {
  const normalizedName = normalizeProductText({ raw: rawName });
  if (!normalizedName) return;

  const existing = await ProductAliases.findOne({
    where: { userId, normalizedName, payeeId },
    transaction,
  });

  if (existing) {
    await existing.update({ productId, rawName, brand, normalizedBrand }, { transaction });
  } else {
    await ProductAliases.create(
      { userId, productId, payeeId, rawName, normalizedName, brand, normalizedBrand },
      { transaction },
    );
  }
}

export async function saveTransactionReceiptItems({
  userId,
  transactionId,
  attachmentId = null,
  items,
}: {
  userId: number;
  transactionId: RecordId;
  attachmentId?: RecordId | null;
  items: SaveReceiptItemInput[];
}): Promise<ReceiptItemModel[]> {
  const { tx, access } = await findOrThrowNotFound({
    query: getTransactionById({ id: transactionId, userId, requiredPermission: SHARE_PERMISSIONS.write }),
    message: t({ key: 'attachments.transactionNotFound' }),
  });

  await connection.sequelize.transaction(async (dbTransaction) => {
    await ReceiptItems.destroy({ where: { transactionId }, transaction: dbTransaction });

    for (const [index, item] of items.entries()) {
      const rawName = item.rawName.trim();
      const productId = await resolveOrCreateProduct({ userId, item, transaction: dbTransaction });
      const { brand, normalizedBrand } = normalizeOptionalBrand({ brand: item.brand });

      const normalizedQuantity =
        item.normalizedQuantity ??
        normalizeQuantityAndUnit({ quantity: item.quantity, unit: item.unit }).normalizedQuantity;

      const rounded = await roundMoneyValues({
        values: {
          unitPrice: Money.fromDecimal(item.unitPrice),
          totalPrice: Money.fromDecimal(item.totalPrice),
        },
        userId: access.ownerUserId,
        currencyCode: tx.currencyCode,
        mode: 'half-up',
      });

      await ReceiptItems.create(
        {
          userId,
          transactionId,
          attachmentId,
          productId,
          rawName,
          brand,
          normalizedBrand,
          quantity: item.quantity,
          unit: item.unit?.trim() || null,
          normalizedQuantity,
          unitPrice: rounded.unitPrice,
          totalPrice: rounded.totalPrice,
          position: item.position ?? index,
        },
        { transaction: dbTransaction },
      );

      if (productId && rawName) {
        await upsertProductAlias({
          userId,
          productId,
          payeeId: tx.payeeId ?? null,
          rawName,
          brand,
          normalizedBrand,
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

  return listTransactionReceiptItems({ userId, transactionId });
}