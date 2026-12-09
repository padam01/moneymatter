import {
  type BaseProductUnit,
  type BrandSummary,
  type ProductDetailAlias,
  type ProductDetailItem,
  type ProductDetailsResponse,
  type ProductSummary,
  type RecordId,
  type UnprocessedReceiptAttachment,
} from '@bt/shared/types';
import { NotFoundError, ValidationError } from '@js/errors';
import { connection } from '@models/index';
import Payees from '@models/payees.model';
import ProductAliases from '@models/product-aliases.model';
import Products from '@models/products.model';
import ReceiptItems from '@models/receipt-items.model';
import TransactionAttachments from '@models/transaction-attachments.model';
import Transactions from '@models/transactions.model';
import { Op } from 'sequelize';

import { normalizeOptionalBrand, normalizeProductText } from './normalize-text';

const toIso = ({ value }: { value: unknown }): string => (value instanceof Date ? value.toISOString() : String(value));

export async function listProducts({ userId, search }: { userId: number; search?: string }): Promise<ProductSummary[]> {
  const normalizedSearch = search?.trim() ? normalizeProductText({ raw: search }) : '';

  const products = await Products.findAll({
    where: {
      userId,
      ...(normalizedSearch ? { normalizedName: { [Op.like]: `%${normalizedSearch}%` } } : {}),
    },
    include: [
      { model: ProductAliases, as: 'aliases', attributes: ['id'], required: false },
      { model: ReceiptItems, as: 'receiptItems', attributes: ['id'], required: false },
    ],
    order: [['name', 'ASC']],
  });

  return products.map((product) => ({
    id: product.id,
    userId: product.userId,
    name: product.name,
    normalizedName: product.normalizedName,
    defaultUnit: product.defaultUnit,
    categoryId: product.categoryId,
    createdAt: toIso({ value: product.createdAt }),
    updatedAt: toIso({ value: product.updatedAt }),
    itemCount: product.receiptItems?.length ?? 0,
    aliasCount: product.aliases?.length ?? 0,
  }));
}

export async function updateProduct({
  userId,
  productId,
  name,
  defaultUnit,
  categoryId,
}: {
  userId: number;
  productId: RecordId;
  name?: string;
  defaultUnit?: BaseProductUnit | null;
  categoryId?: RecordId | null;
}): Promise<ProductSummary> {
  const product = await Products.findOne({ where: { id: productId, userId } });
  if (!product) {
    throw new NotFoundError({ message: 'Product not found.' });
  }

  const updates: Partial<{
    name: string;
    normalizedName: string;
    defaultUnit: string | null;
    categoryId: RecordId | null;
  }> = {};

  if (name !== undefined) {
    const trimmed = name.trim();
    const normalizedName = normalizeProductText({ raw: trimmed });
    if (!trimmed || !normalizedName) {
      throw new ValidationError({ message: 'Product name cannot be empty.' });
    }

    const duplicate = await Products.findOne({
      where: { userId, normalizedName, id: { [Op.ne]: productId } },
    });
    if (duplicate) {
      throw new ValidationError({ message: 'A product with this name already exists. Merge them instead.' });
    }

    updates.name = trimmed;
    updates.normalizedName = normalizedName;
  }

  if (defaultUnit !== undefined) updates.defaultUnit = defaultUnit;
  if (categoryId !== undefined) updates.categoryId = categoryId;

  await product.update(updates);

  const [itemCount, aliasCount] = await Promise.all([
    ReceiptItems.count({ where: { userId, productId } }),
    ProductAliases.count({ where: { userId, productId } }),
  ]);

  return {
    id: product.id,
    userId: product.userId,
    name: product.name,
    normalizedName: product.normalizedName,
    defaultUnit: product.defaultUnit,
    categoryId: product.categoryId,
    createdAt: toIso({ value: product.createdAt }),
    updatedAt: toIso({ value: product.updatedAt }),
    itemCount,
    aliasCount,
  };
}

/**
 * Merges one or more source product groups into a single target product group
 * inside one transaction (items + aliases are reassigned, sources are deleted).
 */
export async function mergeProducts({
  userId,
  targetProductId,
  sourceProductIds,
}: {
  userId: number;
  targetProductId: RecordId;
  sourceProductIds: RecordId[];
}): Promise<ProductSummary> {
  const uniqueSources = [...new Set(sourceProductIds)].filter((id) => id !== targetProductId);
  if (!uniqueSources.length) {
    throw new ValidationError({ message: 'Select at least one other product to merge.' });
  }

  const target = await Products.findOne({ where: { id: targetProductId, userId } });
  if (!target) {
    throw new NotFoundError({ message: 'Target product not found.' });
  }

  await connection.sequelize.transaction(async (transaction) => {
    await ReceiptItems.update(
      { productId: targetProductId },
      { where: { userId, productId: { [Op.in]: uniqueSources } }, transaction },
    );

    const existingTargetAliases = await ProductAliases.findAll({
      where: { userId, productId: targetProductId },
      transaction,
    });
    const existingKeys = new Set(
      existingTargetAliases.map((alias) => `${alias.normalizedName}::${alias.payeeId ?? ''}`),
    );

    const sourceAliases = await ProductAliases.findAll({
      where: { userId, productId: { [Op.in]: uniqueSources } },
      transaction,
    });

    for (const alias of sourceAliases) {
      const key = `${alias.normalizedName}::${alias.payeeId ?? ''}`;
      if (existingKeys.has(key)) {
        await alias.destroy({ transaction });
      } else {
        await alias.update({ productId: targetProductId }, { transaction });
        existingKeys.add(key);
      }
    }

    await Products.destroy({
      where: { userId, id: { [Op.in]: uniqueSources } },
      transaction,
    });
  });

  const [itemCount, aliasCount] = await Promise.all([
    ReceiptItems.count({ where: { userId, productId: targetProductId } }),
    ProductAliases.count({ where: { userId, productId: targetProductId } }),
  ]);

  return {
    id: target.id,
    userId: target.userId,
    name: target.name,
    normalizedName: target.normalizedName,
    defaultUnit: target.defaultUnit,
    categoryId: target.categoryId,
    createdAt: toIso({ value: target.createdAt }),
    updatedAt: toIso({ value: target.updatedAt }),
    itemCount,
    aliasCount,
  };
}

export async function listBrands({ userId }: { userId: number }): Promise<BrandSummary[]> {
  const rows = await ReceiptItems.findAll({
    where: { userId, normalizedBrand: { [Op.ne]: null } },
    attributes: ['brand', 'normalizedBrand'],
  });

  const grouped = new Map<string, BrandSummary>();
  for (const row of rows) {
    if (!row.normalizedBrand || !row.brand) continue;
    const current = grouped.get(row.normalizedBrand);
    if (current) {
      current.itemCount += 1;
    } else {
      grouped.set(row.normalizedBrand, {
        brand: row.brand,
        normalizedBrand: row.normalizedBrand,
        itemCount: 1,
      });
    }
  }

  return [...grouped.values()].toSorted((a, b) => a.brand.localeCompare(b.brand));
}

/**
 * Lists previously uploaded receipt attachments whose line items have not been extracted yet
 * (or whose previous attempt failed), newest transaction first.
 */
export async function listUnprocessedAttachments({
  userId,
}: {
  userId: number;
}): Promise<UnprocessedReceiptAttachment[]> {
  const attachments = await TransactionAttachments.findAll({
    where: {
      userId,
      [Op.or]: [{ itemsExtractionStatus: null }, { itemsExtractionStatus: 'failed' }],
    },
    include: [
      {
        model: Transactions,
        as: 'transaction',
        required: true,
        include: [{ model: Payees, as: 'payee', attributes: ['id', 'name'], required: false }],
      },
    ],
    order: [[{ model: Transactions, as: 'transaction' }, 'time', 'DESC']],
  });

  return attachments.map((attachment) => ({
    attachmentId: attachment.id,
    transactionId: attachment.transactionId,
    filename: attachment.filename,
    mimeType: attachment.mimeType,
    transactionTime: toIso({ value: attachment.transaction.time }),
    transactionAmount: attachment.transaction.amount.toNumber(),
    currencyCode: attachment.transaction.currencyCode,
    payeeId: attachment.transaction.payeeId ?? null,
    payeeName: attachment.transaction.payee?.name ?? null,
    itemsExtractionStatus: attachment.itemsExtractionStatus,
  }));
}

function serializeDetailItem({ item }: { item: ReceiptItems }): ProductDetailItem {
  const txTime = item.transaction.time instanceof Date ? item.transaction.time : new Date(item.transaction.time);
  return {
    id: item.id,
    transactionId: item.transactionId,
    date: txTime.toISOString().slice(0, 10),
    storeName: item.transaction.payee?.name ?? null,
    rawName: item.rawName,
    brand: item.brand,
    productName: item.product?.name ?? null,
    quantity: item.quantity,
    unit: item.unit,
    unitPrice: item.unitPrice.toNumber(),
    totalPrice: item.totalPrice.toNumber(),
    currencyCode: item.transaction.currencyCode,
  };
}

export async function getProductDetails({
  userId,
  productId,
}: {
  userId: number;
  productId: RecordId;
}): Promise<ProductDetailsResponse> {
  const product = await Products.findOne({ where: { id: productId, userId } });
  if (!product) {
    throw new NotFoundError({ message: 'Product not found.' });
  }

  const [aliasRows, itemRows] = await Promise.all([
    ProductAliases.findAll({
      where: { userId, productId },
      include: [{ model: Payees, as: 'payee', attributes: ['id', 'name'], required: false }],
      order: [['rawName', 'ASC']],
    }),
    ReceiptItems.findAll({
      where: { userId, productId },
      include: [
        {
          model: Transactions,
          as: 'transaction',
          required: true,
          include: [{ model: Payees, as: 'payee', attributes: ['id', 'name'], required: false }],
        },
        { model: Products, as: 'product', attributes: ['id', 'name'], required: false },
      ],
      order: [
        [{ model: Transactions, as: 'transaction' }, 'time', 'DESC'],
        ['position', 'ASC'],
      ],
    }),
  ]);

  const aliases: ProductDetailAlias[] = aliasRows.map((alias) => ({
    id: alias.id,
    rawName: alias.rawName,
    payeeName: alias.payee?.name ?? null,
    brand: alias.brand,
  }));

  const items = itemRows.map((item) => serializeDetailItem({ item }));

  return {
    product: {
      id: product.id,
      userId: product.userId,
      name: product.name,
      normalizedName: product.normalizedName,
      defaultUnit: product.defaultUnit,
      categoryId: product.categoryId,
      createdAt: toIso({ value: product.createdAt }),
      updatedAt: toIso({ value: product.updatedAt }),
      itemCount: items.length,
      aliasCount: aliases.length,
    },
    aliases,
    items,
  };
}

export async function listBrandItems({
  userId,
  normalizedBrand,
}: {
  userId: number;
  normalizedBrand: string;
}): Promise<ProductDetailItem[]> {
  const normalized = normalizeProductText({ raw: normalizedBrand });
  if (!normalized) return [];

  const rows = await ReceiptItems.findAll({
    where: { userId, normalizedBrand: normalized },
    include: [
      {
        model: Transactions,
        as: 'transaction',
        required: true,
        include: [{ model: Payees, as: 'payee', attributes: ['id', 'name'], required: false }],
      },
      { model: Products, as: 'product', attributes: ['id', 'name'], required: false },
    ],
    order: [
      [{ model: Transactions, as: 'transaction' }, 'time', 'DESC'],
      ['position', 'ASC'],
    ],
  });

  return rows.map((item) => serializeDetailItem({ item }));
}

export async function renameBrand({
  userId,
  fromNormalizedBrand,
  newName,
}: {
  userId: number;
  fromNormalizedBrand: string;
  newName: string;
}): Promise<{ brand: string; normalizedBrand: string }> {
  const sourceNormalized = normalizeProductText({ raw: fromNormalizedBrand });
  const { brand, normalizedBrand } = normalizeOptionalBrand({ brand: newName });
  if (!sourceNormalized || !brand || !normalizedBrand) {
    throw new ValidationError({ message: 'Brand name cannot be empty.' });
  }

  await connection.sequelize.transaction(async (transaction) => {
    await ReceiptItems.update(
      { brand, normalizedBrand },
      { where: { userId, normalizedBrand: sourceNormalized }, transaction },
    );
    await ProductAliases.update(
      { brand, normalizedBrand },
      { where: { userId, normalizedBrand: sourceNormalized }, transaction },
    );
  });

  return { brand, normalizedBrand };
}

export async function mergeBrands({
  userId,
  targetBrand,
  sourceNormalizedBrands,
}: {
  userId: number;
  targetBrand: string;
  sourceNormalizedBrands: string[];
}): Promise<{ brand: string; normalizedBrand: string }> {
  const { brand, normalizedBrand } = normalizeOptionalBrand({ brand: targetBrand });
  if (!brand || !normalizedBrand) {
    throw new ValidationError({ message: 'Target brand name cannot be empty.' });
  }

  const normalizedSources = [
    ...new Set(sourceNormalizedBrands.map((b) => normalizeProductText({ raw: b })).filter((b) => b.length > 0)),
  ];
  if (!normalizedSources.length) {
    throw new ValidationError({ message: 'Select at least one brand to merge.' });
  }

  const allTargets = [...new Set([...normalizedSources, normalizedBrand])];

  await connection.sequelize.transaction(async (transaction) => {
    await ReceiptItems.update(
      { brand, normalizedBrand },
      { where: { userId, normalizedBrand: { [Op.in]: allTargets } }, transaction },
    );
    await ProductAliases.update(
      { brand, normalizedBrand },
      { where: { userId, normalizedBrand: { [Op.in]: allTargets } }, transaction },
    );
  });

  return { brand, normalizedBrand };
}
