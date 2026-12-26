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
import { roundMoneyValues } from '@common/lib/currency-precision';
import { Money } from '@common/types/money';
import { NotFoundError, ValidationError } from '@js/errors';
import Accounts from '@models/accounts.model';
import Categories from '@models/categories.model';
import { connection } from '@models/index';
import Payees from '@models/payees.model';
import ProductAliases from '@models/product-aliases.model';
import ProductTags from '@models/product-tags.model';
import Products from '@models/products.model';
import ReceiptItems from '@models/receipt-items.model';
import Tags from '@models/tags.model';
import TransactionAttachments from '@models/transaction-attachments.model';
import Transactions from '@models/transactions.model';
import { Op, UniqueConstraintError, col, fn } from 'sequelize';

import { normalizeOptionalBrand, normalizeProductText } from './normalize-text';
import { normalizeQuantityAndUnit, normalizeReceiptItemQuantity } from './normalize-units';

const toIso = ({ value }: { value: unknown }): string => (value instanceof Date ? value.toISOString() : String(value));

export async function listProducts({ userId, search }: { userId: number; search?: string }): Promise<ProductSummary[]> {
  const normalizedSearch = search?.trim() ? normalizeProductText({ raw: search }) : '';

  const products = await Products.findAll({
    where: {
      userId,
      ...(normalizedSearch ? { normalizedName: { [Op.like]: `%${normalizedSearch}%` } } : {}),
    },
    order: [['name', 'ASC']],
  });

  if (!products.length) return [];

  const productIds = products.map((product) => product.id);

  const massVolIds = products
    .filter((product) => product.defaultUnit === 'kg' || product.defaultUnit === 'l')
    .map((product) => product.id);

  // Run separate GROUP BY / FK lookups instead of a 3-way multi-collection join, which causes a Cartesian explosion.
  const [itemCountRows, aliasCountRows, tagRows, massVolItems, massVolAliases] = await Promise.all([
    ReceiptItems.findAll({
      attributes: ['productId', [fn('COUNT', col('ReceiptItems.id')), 'count']],
      where: { userId, productId: { [Op.in]: productIds } },
      include: [{ model: Transactions, as: 'transaction', attributes: [], required: true }],
      group: ['productId'],
      raw: true,
    }) as unknown as Promise<Array<{ productId: RecordId; count: string | number }>>,
    ProductAliases.findAll({
      attributes: ['productId', [fn('COUNT', col('id')), 'count']],
      where: { userId, productId: { [Op.in]: productIds } },
      group: ['productId'],
      raw: true,
    }) as unknown as Promise<Array<{ productId: RecordId; count: string | number }>>,
    ProductTags.findAll({
      attributes: ['productId', 'tagId'],
      where: { productId: { [Op.in]: productIds } },
      raw: true,
    }) as unknown as Promise<Array<{ productId: RecordId; tagId: RecordId }>>,
    massVolIds.length
      ? (ReceiptItems.findAll({
          attributes: ['productId', 'quantity', 'unit', 'normalizedQuantity', 'rawName'],
          where: { userId, productId: { [Op.in]: massVolIds } },
          include: [{ model: Transactions, as: 'transaction', attributes: [], required: true }],
          raw: true,
        }) as unknown as Promise<
          Array<{
            productId: RecordId;
            quantity: string | number;
            unit: string | null;
            normalizedQuantity: string | number | null;
            rawName: string;
          }>
        >)
      : Promise.resolve([]),
    massVolIds.length
      ? (ProductAliases.findAll({
          attributes: ['productId', 'normalizedName', 'defaultPackageSize'],
          where: { userId, productId: { [Op.in]: massVolIds }, defaultPackageSize: { [Op.gt]: 0 } },
          raw: true,
        }) as unknown as Promise<
          Array<{ productId: RecordId; normalizedName: string; defaultPackageSize: string | number | null }>
        >)
      : Promise.resolve([]),
  ]);

  const aliasesWithPackSize = new Set(
    massVolAliases.map((alias) => `${alias.productId}:${alias.normalizedName}`),
  );
  const defaultUnitById = new Map(products.map((p) => [p.id, p.defaultUnit]));

  const missingPackSizeByProduct = new Map<RecordId, number>();
  for (const row of massVolItems) {
    const unitKey = (row.unit ?? '').trim();
    const isCountUnit = !unitKey || normalizeQuantityAndUnit({ quantity: 1, unit: unitKey }).normalizedUnit === 'pcs';
    if (!isCountUnit) continue;
    const qty = Number(row.quantity);
    const norm = row.normalizedQuantity == null ? null : Number(row.normalizedQuantity);
    if (norm === null || norm <= 0) {
      missingPackSizeByProduct.set(row.productId, (missingPackSizeByProduct.get(row.productId) ?? 0) + 1);
      continue;
    }
    if (norm === qty) {
      const normalizedRaw = normalizeProductText({ raw: row.rawName });
      const hasAliasPackSize = aliasesWithPackSize.has(`${row.productId}:${normalizedRaw}`);
      const inferred = normalizeReceiptItemQuantity({ quantity: qty, unit: row.unit, rawName: row.rawName });
      const matchesDefaultUnit = inferred.normalizedUnit !== null && inferred.normalizedUnit === defaultUnitById.get(row.productId);
      if (!hasAliasPackSize && !matchesDefaultUnit) {
        missingPackSizeByProduct.set(row.productId, (missingPackSizeByProduct.get(row.productId) ?? 0) + 1);
      }
    }
  }

  const itemCountByProduct = new Map<RecordId, number>();
  for (const row of itemCountRows) {
    itemCountByProduct.set(row.productId, Number(row.count));
  }

  const aliasCountByProduct = new Map<RecordId, number>();
  for (const row of aliasCountRows) {
    aliasCountByProduct.set(row.productId, Number(row.count));
  }

  const tagsByProduct = new Map<RecordId, RecordId[]>();
  for (const row of tagRows) {
    const list = tagsByProduct.get(row.productId);
    if (list) list.push(row.tagId);
    else tagsByProduct.set(row.productId, [row.tagId]);
  }

  return products.map((product) => ({
    id: product.id,
    userId: product.userId,
    name: product.name,
    normalizedName: product.normalizedName,
    defaultUnit: product.defaultUnit,
    categoryId: product.categoryId,
    excludeFromPriceAnalytics: Boolean(product.excludeFromPriceAnalytics),
    createdAt: toIso({ value: product.createdAt }),
    updatedAt: toIso({ value: product.updatedAt }),
    itemCount: itemCountByProduct.get(product.id) ?? 0,
    aliasCount: aliasCountByProduct.get(product.id) ?? 0,
    tagIds: tagsByProduct.get(product.id) ?? [],
    missingPackSizeCount: missingPackSizeByProduct.get(product.id) ?? 0,
  }));
}

export async function updateProduct({
  userId,
  productId,
  name,
  defaultUnit,
  categoryId,
  excludeFromPriceAnalytics,
  tagIds,
}: {
  userId: number;
  productId: RecordId;
  name?: string;
  defaultUnit?: BaseProductUnit | null;
  categoryId?: RecordId | null;
  excludeFromPriceAnalytics?: boolean;
  tagIds?: RecordId[];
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
    excludeFromPriceAnalytics: boolean;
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
  if (excludeFromPriceAnalytics !== undefined) updates.excludeFromPriceAnalytics = excludeFromPriceAnalytics;
  if (categoryId !== undefined) {
    if (categoryId !== null) {
      const category = await Categories.findOne({ where: { id: categoryId, userId } });
      if (!category) {
        throw new NotFoundError({ message: 'Category not found.' });
      }
    }
    updates.categoryId = categoryId;
  }

  let validatedTagIds: RecordId[] | undefined;
  if (tagIds !== undefined) {
    const uniqueTagIds = [...new Set(tagIds)];
    if (uniqueTagIds.length) {
      const ownedTags = await Tags.findAll({
        where: { id: { [Op.in]: uniqueTagIds }, userId },
        attributes: ['id'],
      });
      if (ownedTags.length !== uniqueTagIds.length) {
        throw new NotFoundError({ message: 'One or more tags were not found.' });
      }
    }
    validatedTagIds = uniqueTagIds;
  }

  await connection.sequelize.transaction(async (transaction) => {
    if (Object.keys(updates).length) {
      await product.update(updates, { transaction });
    }
    if (updates.defaultUnit) {
      const [existingItems, productAliases] = await Promise.all([
        ReceiptItems.findAll({
          where: { userId, productId },
          transaction,
        }),
        ProductAliases.findAll({
          where: { userId, productId, defaultPackageSize: { [Op.gt]: 0 } },
          attributes: ['normalizedName', 'defaultPackageSize', 'defaultPackageUnit'],
          transaction,
        }),
      ]);
      const aliasByNormalizedName = new Map(
        productAliases.map((alias) => [alias.normalizedName, alias]),
      );
      for (const existingItem of existingItems) {
        const needsBackfill =
          existingItem.normalizedUnit !== updates.defaultUnit ||
          existingItem.normalizedQuantity === null ||
          existingItem.normalizedQuantity <= 0;
        if (!needsBackfill) {
          continue;
        }
        const alias = aliasByNormalizedName.get(normalizeProductText({ raw: existingItem.rawName }));
        const computed = normalizeReceiptItemQuantity({
          quantity: existingItem.quantity,
          unit: existingItem.unit,
          packageSize: alias?.defaultPackageSize ?? null,
          packageUnit: alias?.defaultPackageUnit ?? null,
          rawName: existingItem.rawName,
        });
        if (computed.normalizedUnit === updates.defaultUnit && computed.normalizedQuantity !== null) {
          await existingItem.update(
            {
              normalizedQuantity: computed.normalizedQuantity,
              normalizedUnit: computed.normalizedUnit,
            },
            { transaction },
          );
        } else if (
          (updates.defaultUnit === 'kg' || updates.defaultUnit === 'l') &&
          (computed.normalizedUnit === 'pcs' || computed.normalizedUnit === null) &&
          (existingItem.normalizedQuantity !== null || existingItem.normalizedUnit !== null)
        ) {
          await existingItem.update({ normalizedQuantity: null, normalizedUnit: null }, { transaction });
        }
      }
    }
    if (validatedTagIds !== undefined) {
      await ProductTags.destroy({ where: { productId }, transaction });
      if (validatedTagIds.length) {
        await ProductTags.bulkCreate(
          validatedTagIds.map((tagId) => ({ productId, tagId })),
          { transaction, ignoreDuplicates: true },
        );
      }
    }
  });

  const [itemCount, aliasCount, currentProductTags] = await Promise.all([
    ReceiptItems.count({
      where: { userId, productId },
      include: [{ model: Transactions, as: 'transaction', attributes: [], required: true }],
    }),
    ProductAliases.count({ where: { userId, productId } }),
    ProductTags.findAll({ where: { productId }, attributes: ['tagId'] }),
  ]);

  return {
    id: product.id,
    userId: product.userId,
    name: product.name,
    normalizedName: product.normalizedName,
    defaultUnit: product.defaultUnit,
    categoryId: product.categoryId,
    excludeFromPriceAnalytics: Boolean(product.excludeFromPriceAnalytics),
    createdAt: toIso({ value: product.createdAt }),
    updatedAt: toIso({ value: product.updatedAt }),
    itemCount,
    aliasCount,
    tagIds: currentProductTags.map((row) => row.tagId),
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

  const ownedSources = await Products.findAll({
    where: { id: { [Op.in]: uniqueSources }, userId },
    attributes: ['id'],
  });
  if (ownedSources.length !== uniqueSources.length) {
    throw new NotFoundError({ message: 'One or more source products were not found.' });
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

    const sourceTags = await ProductTags.findAll({
      where: { productId: { [Op.in]: uniqueSources } },
      attributes: ['tagId'],
      transaction,
    });
    if (sourceTags.length) {
      await ProductTags.bulkCreate(
        [...new Set(sourceTags.map((row) => row.tagId))].map((tagId) => ({
          productId: targetProductId,
          tagId,
        })),
        { transaction, ignoreDuplicates: true },
      );
    }

    await Products.destroy({
      where: { userId, id: { [Op.in]: uniqueSources } },
      transaction,
    });
  });

  const [itemCount, aliasCount, targetTags] = await Promise.all([
    ReceiptItems.count({
      where: { userId, productId: targetProductId },
      include: [{ model: Transactions, as: 'transaction', attributes: [], required: true }],
    }),
    ProductAliases.count({ where: { userId, productId: targetProductId } }),
    ProductTags.findAll({ where: { productId: targetProductId }, attributes: ['tagId'] }),
  ]);

  return {
    id: target.id,
    userId: target.userId,
    name: target.name,
    normalizedName: target.normalizedName,
    defaultUnit: target.defaultUnit,
    categoryId: target.categoryId,
    excludeFromPriceAnalytics: Boolean(target.excludeFromPriceAnalytics),
    createdAt: toIso({ value: target.createdAt }),
    updatedAt: toIso({ value: target.updatedAt }),
    itemCount,
    aliasCount,
    tagIds: targetTags.map((row) => row.tagId),
  };
}

export async function listBrands({ userId }: { userId: number }): Promise<BrandSummary[]> {
  const rows = await ReceiptItems.findAll({
    where: { userId, normalizedBrand: { [Op.ne]: null } },
    attributes: ['brand', 'normalizedBrand'],
    include: [{ model: Transactions, as: 'transaction', attributes: [], required: true }],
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
    productId: item.productId,
    date: txTime.toISOString().slice(0, 10),
    storeName: item.transaction.payee?.name ?? null,
    rawName: item.rawName,
    brand: item.brand,
    productName: item.product?.name ?? null,
    quantity: item.quantity,
    unit: item.unit,
    normalizedQuantity: item.normalizedQuantity,
    normalizedUnit: item.normalizedUnit ?? null,
    unitPrice: item.unitPrice.toNumber(),
    totalPrice: item.totalPrice.toNumber(),
    originalUnitPrice: item.originalUnitPrice ? item.originalUnitPrice.toNumber() : null,
    originalTotalPrice: item.originalTotalPrice ? item.originalTotalPrice.toNumber() : null,
    discountAmount: item.discountAmount ? item.discountAmount.toNumber() : null,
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
  const product = await Products.findOne({
    where: { id: productId, userId },
    include: [{ model: Tags, as: 'tags', attributes: ['id'], through: { attributes: [] }, required: false }],
  });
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
    defaultPackageSize: alias.defaultPackageSize,
    defaultPackageUnit: alias.defaultPackageUnit,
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
      excludeFromPriceAnalytics: Boolean(product.excludeFromPriceAnalytics),
      createdAt: toIso({ value: product.createdAt }),
      updatedAt: toIso({ value: product.updatedAt }),
      itemCount: items.length,
      aliasCount: aliases.length,
      tagIds: (product.tags ?? []).map((tag) => tag.id),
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

/**
 * Deletes an empty product group (one with no receipt items) and clears its saved aliases.
 */
export async function deleteProduct({ userId, productId }: { userId: number; productId: RecordId }): Promise<void> {
  const product = await Products.findOne({ where: { id: productId, userId } });
  if (!product) {
    throw new NotFoundError({ message: 'Product not found.' });
  }

  const itemCount = await ReceiptItems.count({
    where: { userId, productId },
    include: [{ model: Transactions, as: 'transaction', attributes: [], required: true }],
  });
  if (itemCount > 0) {
    throw new ValidationError({
      message: 'Cannot delete a product group that still has receipt items. Reassign or merge them first.',
    });
  }

  await connection.sequelize.transaction(async (transaction) => {
    await ProductAliases.destroy({ where: { userId, productId }, transaction });
    await product.destroy({ transaction });
  });
}

/**
 * Removes a single learned alias rule so future extractions no longer auto-map it to the product group.
 */
export async function deleteProductAlias({ userId, aliasId }: { userId: number; aliasId: RecordId }): Promise<void> {
  const alias = await ProductAliases.findOne({ where: { id: aliasId, userId } });
  if (!alias) {
    throw new NotFoundError({ message: 'Product alias not found.' });
  }

  await alias.destroy();
}

/**
 * Reassigns an individual receipt item to another product group and/or updates its brand,
 * teaching `ProductAliases` when a product group reassignment occurs.
 */
export async function updateReceiptItem({
  userId,
  itemId,
  productId,
  newProductName,
  brand,
  quantity,
  unit,
  packageSize,
  packageUnit,
  normalizedQuantity,
  unitPrice,
  totalPrice,
  originalUnitPrice,
  originalTotalPrice,
  discountAmount,
}: {
  userId: number;
  itemId: RecordId;
  productId?: RecordId | null;
  newProductName?: string | null;
  brand?: string | null;
  quantity?: number;
  unit?: string | null;
  packageSize?: number | null;
  packageUnit?: string | null;
  normalizedQuantity?: number | null;
  unitPrice?: number;
  totalPrice?: number;
  originalUnitPrice?: number | null;
  originalTotalPrice?: number | null;
  discountAmount?: number | null;
}): Promise<ProductDetailItem> {
  const include = [
    {
      model: Transactions,
      as: 'transaction',
      required: true,
      include: [
        { model: Payees, as: 'payee', attributes: ['id', 'name'], required: false },
        { model: Accounts, as: 'account', attributes: ['userId'], required: false },
      ],
    },
    { model: Products, as: 'product', attributes: ['id', 'name', 'defaultUnit'], required: false },
  ];

  const item = await ReceiptItems.findOne({
    where: { id: itemId, userId },
    include,
  });
  if (!item) {
    throw new NotFoundError({ message: 'Receipt item not found.' });
  }

  const trimmedNewProductName = newProductName?.trim() || null;
  const normalizedNewProductName = trimmedNewProductName ? normalizeProductText({ raw: trimmedNewProductName }) : null;
  if (trimmedNewProductName && !normalizedNewProductName) {
    throw new ValidationError({ message: 'Product name cannot be empty.' });
  }

  const previousProductId = item.productId;
  const updates: Partial<{
    productId: RecordId | null;
    brand: string | null;
    normalizedBrand: string | null;
    quantity: number;
    unit: string | null;
    normalizedQuantity: number | null;
    normalizedUnit: BaseProductUnit | null;
    unitPrice: Money;
    totalPrice: Money;
    originalUnitPrice: Money | null;
    originalTotalPrice: Money | null;
    discountAmount: Money | null;
  }> = {};

  if (productId !== undefined && !trimmedNewProductName) {
    updates.productId = productId;
  }

  if (brand !== undefined) {
    const cleaned = normalizeOptionalBrand({ brand });
    updates.brand = cleaned.brand;
    updates.normalizedBrand = cleaned.normalizedBrand;
  }

  const hasPackage =
    packageSize !== undefined &&
    packageSize !== null &&
    Number.isFinite(packageSize) &&
    packageSize > 0 &&
    Boolean(packageUnit?.trim());
  const clearsPackage = packageSize === null || packageUnit === null;
  const clearsUnit = unit === null;

  if (quantity !== undefined) updates.quantity = quantity;
  if (unit !== undefined) updates.unit = unit?.trim() || null;

  const accountOwnerUserId = item.transaction.account?.userId ?? item.transaction.userId;
  const roundedMoney = await roundMoneyValues({
    values: {
      unitPrice: unitPrice !== undefined ? Money.fromDecimal(unitPrice) : undefined,
      totalPrice: totalPrice !== undefined ? Money.fromDecimal(totalPrice) : undefined,
      originalUnitPrice:
        originalUnitPrice !== undefined
          ? originalUnitPrice === null
            ? null
            : Money.fromDecimal(originalUnitPrice)
          : undefined,
      originalTotalPrice:
        originalTotalPrice !== undefined
          ? originalTotalPrice === null
            ? null
            : Money.fromDecimal(originalTotalPrice)
          : undefined,
      discountAmount:
        discountAmount !== undefined
          ? discountAmount === null
            ? null
            : Money.fromDecimal(discountAmount)
          : undefined,
    },
    userId: accountOwnerUserId,
    currencyCode: item.transaction.currencyCode,
    mode: 'half-up',
  });

  if (roundedMoney.unitPrice !== undefined) updates.unitPrice = roundedMoney.unitPrice;
  if (roundedMoney.totalPrice !== undefined) updates.totalPrice = roundedMoney.totalPrice;
  if (roundedMoney.originalUnitPrice !== undefined) updates.originalUnitPrice = roundedMoney.originalUnitPrice;
  if (roundedMoney.originalTotalPrice !== undefined) updates.originalTotalPrice = roundedMoney.originalTotalPrice;
  if (roundedMoney.discountAmount !== undefined) updates.discountAmount = roundedMoney.discountAmount;

  await connection.sequelize.transaction(async (transaction) => {
    let resolvedNewProductId: RecordId | null | undefined = productId;
    let targetDefaultUnit: string | null = item.product?.defaultUnit ?? null;
    if (trimmedNewProductName && normalizedNewProductName) {
      const existingSourceProduct = item.productId
        ? await Products.findOne({
            where: { id: item.productId, userId },
            attributes: ['defaultUnit', 'categoryId'],
            transaction,
          })
        : null;
      const [createdOrFound] = await Products.findOrCreate({
        where: { userId, normalizedName: normalizedNewProductName },
        defaults: {
          userId,
          name: trimmedNewProductName,
          normalizedName: normalizedNewProductName,
          defaultUnit: existingSourceProduct?.defaultUnit ?? null,
          categoryId: existingSourceProduct?.categoryId ?? null,
        },
        transaction,
      });
      resolvedNewProductId = createdOrFound.id;
      targetDefaultUnit = createdOrFound.defaultUnit;
      updates.productId = resolvedNewProductId;
    } else if (productId !== undefined && productId !== null) {
      const targetProduct = await Products.findOne({ where: { id: productId, userId }, transaction });
      if (!targetProduct) {
        throw new NotFoundError({ message: 'Target product not found.' });
      }
      targetDefaultUnit = targetProduct.defaultUnit;
    } else if (productId === null) {
      targetDefaultUnit = null;
    }

    const nextQuantity = quantity ?? item.quantity;
    const nextUnit = unit !== undefined ? unit : item.unit;
    if (normalizedQuantity !== undefined) {
      updates.normalizedQuantity = normalizedQuantity;
      if (normalizedQuantity === null) {
        updates.normalizedUnit = null;
      }
    } else if (clearsUnit && !hasPackage) {
      updates.unit = null;
      updates.normalizedQuantity = null;
      updates.normalizedUnit = null;
    } else if (clearsPackage) {
      const computed = normalizeQuantityAndUnit({
        quantity: nextQuantity,
        unit: nextUnit,
      });
      if (
        (targetDefaultUnit === 'kg' || targetDefaultUnit === 'l') &&
        (computed.normalizedUnit === 'pcs' || computed.normalizedUnit === null)
      ) {
        updates.normalizedQuantity = null;
        updates.normalizedUnit = null;
      } else {
        updates.normalizedQuantity = computed.normalizedQuantity;
        updates.normalizedUnit = computed.normalizedUnit;
      }
    } else if (hasPackage || quantity !== undefined || unit !== undefined) {
      const computed = normalizeReceiptItemQuantity({
        quantity: nextQuantity,
        unit: nextUnit,
        packageSize: hasPackage ? packageSize : undefined,
        packageUnit: hasPackage ? packageUnit : undefined,
        rawName: item.rawName,
      });
      if (
        !hasPackage &&
        (targetDefaultUnit === 'kg' || targetDefaultUnit === 'l') &&
        (computed.normalizedUnit === 'pcs' || computed.normalizedUnit === null)
      ) {
        updates.normalizedQuantity = null;
        updates.normalizedUnit = null;
      } else if (computed.normalizedQuantity !== null) {
        updates.normalizedQuantity = computed.normalizedQuantity;
        updates.normalizedUnit = computed.normalizedUnit;
      }
    }

    await item.update(updates, { transaction });

    const effectiveProductId = resolvedNewProductId !== undefined ? resolvedNewProductId : previousProductId;
    const shouldTeachAlias =
      effectiveProductId !== null &&
      item.rawName.trim().length > 0 &&
      ((resolvedNewProductId !== undefined && resolvedNewProductId !== previousProductId) || hasPackage || clearsPackage);

    if (shouldTeachAlias) {
      const normalizedName = normalizeProductText({ raw: item.rawName });
      if (normalizedName) {
        const payeeId = item.transaction.payeeId ?? null;
        const nextBrand = updates.brand !== undefined ? updates.brand : item.brand;
        const nextNormalizedBrand =
          updates.normalizedBrand !== undefined ? updates.normalizedBrand : item.normalizedBrand;
        const aliasPackageFields = hasPackage
          ? {
              defaultPackageSize: packageSize,
              defaultPackageUnit: packageUnit!.trim().toLowerCase(),
            }
          : clearsPackage
            ? {
                defaultPackageSize: null,
                defaultPackageUnit: null,
              }
            : {};

        const existingAlias = await ProductAliases.findOne({
          where: { userId, normalizedName, payeeId },
          transaction,
        });

        if (existingAlias) {
          await existingAlias.update(
            {
              productId: effectiveProductId,
              rawName: item.rawName,
              brand: nextBrand,
              normalizedBrand: nextNormalizedBrand,
              ...aliasPackageFields,
            },
            { transaction },
          );
        } else {
          const aliasUpdateFields = {
            productId: effectiveProductId,
            rawName: item.rawName,
            brand: nextBrand,
            normalizedBrand: nextNormalizedBrand,
            ...aliasPackageFields,
          };
          try {
            await connection.sequelize.transaction({ transaction }, async (savepoint) => {
              await ProductAliases.create(
                {
                  userId,
                  productId: effectiveProductId,
                  payeeId,
                  rawName: item.rawName,
                  normalizedName,
                  brand: nextBrand,
                  normalizedBrand: nextNormalizedBrand,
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
    }
  });

  await item.reload({ include });
  return serializeDetailItem({ item });
}
