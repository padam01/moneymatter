import {
  type BatchSyncReceiptsResult,
  type ReceiptTransactionTagSyncMode,
  type RecordId,
  SHARE_PERMISSIONS,
  type SyncReceiptTransactionResult,
  TRANSACTION_TRANSFER_NATURE,
} from '@bt/shared/types';
import { getCurrencyDecimals } from '@common/lib/currency-precision';
import { Money } from '@common/types/money';
import { findOrThrowNotFound } from '@common/utils/find-or-throw-not-found';
import { t } from '@i18n/index';
import { connection } from '@models/index';
import ProductTags from '@models/product-tags.model';
import Products from '@models/products.model';
import ReceiptItems from '@models/receipt-items.model';
import Tags from '@models/tags.model';
import TransactionSplits from '@models/transaction-splits.model';
import TransactionTags from '@models/transaction-tags.model';
import { MAX_TRANSACTION_TAGS, addTagsToTransactions } from '@services/tags/add-tags-to-transactions';
import { getTransactionById } from '@services/transactions/get-by-id';
import { syncLegsOfMains } from '@services/transactions/payment-legs';
import { manageSplits } from '@services/transactions/splits';
import { MAX_SPLITS_PER_TRANSACTION, MAX_SPLIT_NOTE_LENGTH } from '@services/transactions/splits/types';
import { validateRefundLinks } from '@services/tx-refunds/validate-refund-links';
import { getUserSettings } from '@services/user-settings/get-user-settings';
import { Op } from 'sequelize';

export interface ReceiptSyncPlanItem {
  totalPrice: number;
  productName: string | null;
  rawName: string;
  categoryId: RecordId | null;
  tagIds: RecordId[];
}

export interface ComputedSplitPlan {
  categoryId: RecordId;
  amount: number;
  note: string | null;
}

export interface ReceiptTransactionSyncPlan {
  primaryCategoryId: RecordId | null;
  splits: ComputedSplitPlan[];
  appliedTagIds: RecordId[];
}

/**
 * Pure planner: computes primary category, `TransactionSplits` (when 2+ categories appear),
 * and transaction tag ids from a transaction's receipt line items.
 */
export function computeReceiptTransactionSyncPlan({
  items,
  transactionAmount,
  minSplitAmount,
  decimals: explicitDecimals,
  tagSyncMode = 'dominant',
}: {
  items: ReceiptSyncPlanItem[];
  transactionAmount: number;
  minSplitAmount: number;
  decimals?: number;
  tagSyncMode?: ReceiptTransactionTagSyncMode;
}): ReceiptTransactionSyncPlan {
  const byCategory = new Map<RecordId, { categoryId: RecordId; total: number; labels: string[] }>();
  const byTag = new Map<RecordId, number>();

  for (const item of items) {
    const spend = item.totalPrice > 0 ? item.totalPrice : 0;

    if (item.categoryId && spend > 0) {
      const label = (item.productName ?? item.rawName).trim();
      const current = byCategory.get(item.categoryId);
      if (current) {
        current.total += spend;
        if (label && !current.labels.includes(label) && current.labels.length < 3) {
          current.labels.push(label);
        }
      } else {
        byCategory.set(item.categoryId, {
          categoryId: item.categoryId,
          total: spend,
          labels: label ? [label] : [],
        });
      }
    }

    const tagWeight = spend > 0 ? spend : 1;
    for (const tagId of item.tagIds) {
      byTag.set(tagId, (byTag.get(tagId) ?? 0) + tagWeight);
    }
  }

  // Categories -> primary + splits
  const sortedCategories = [...byCategory.values()].toSorted((a, b) => {
    if (b.total !== a.total) return b.total - a.total;
    return a.categoryId.localeCompare(b.categoryId);
  });

  let primaryCategoryId: RecordId | null = null;
  const splits: ComputedSplitPlan[] = [];

  if (sortedCategories.length === 1) {
    primaryCategoryId = sortedCategories[0]!.categoryId;
  } else if (sortedCategories.length >= 2) {
    const maxCategories = MAX_SPLITS_PER_TRANSACTION + 1;
    const kept = sortedCategories.slice(0, maxCategories);
    primaryCategoryId = kept[0]!.categoryId;

    if (transactionAmount > 0) {
      const decimals =
        explicitDecimals ?? (minSplitAmount > 0 && minSplitAmount <= 1 ? Math.max(0, Math.round(-Math.log10(minSplitAmount))) : 2);
      const roundToDecimals = (val: number): number => Number(val.toFixed(decimals));

      const overflow = sortedCategories.slice(maxCategories);
      const overflowTotal = overflow.reduce((sum, entry) => sum + entry.total, 0);
      const totalKeptPlusOverflow = kept.reduce((sum, entry) => sum + entry.total, 0) + overflowTotal;
      const scale = totalKeptPlusOverflow > transactionAmount ? transactionAmount / totalKeptPlusOverflow : 1;

      const maxNonPrimaryBudget = Math.max(0, roundToDecimals(transactionAmount - minSplitAmount));
      let allocatedSplits = 0;
      let includedRawTotal = 0;

      for (const entry of kept.slice(1)) {
        const scaled = entry.total * scale;
        const room = Math.max(0, roundToDecimals(maxNonPrimaryBudget - allocatedSplits));
        const quantized = roundToDecimals(Math.min(scaled, room));
        if (quantized < minSplitAmount) continue;

        allocatedSplits = roundToDecimals(allocatedSplits + quantized);
        includedRawTotal += scaled;
        const rawNote = entry.labels.join(', ');
        splits.push({
          categoryId: entry.categoryId,
          amount: quantized,
          note: rawNote ? rawNote.slice(0, MAX_SPLIT_NOTE_LENGTH) : null,
        });
      }

      if (splits.length > 0) {
        const idealNonPrimaryTotal = Math.min(
          maxNonPrimaryBudget,
          roundToDecimals(includedRawTotal),
        );
        const remainder = roundToDecimals(idealNonPrimaryTotal - allocatedSplits);
        if (remainder !== 0) {
          let largestIdx = 0;
          for (let i = 1; i < splits.length; i++) {
            if (splits[i]!.amount > splits[largestIdx]!.amount) {
              largestIdx = i;
            }
          }
          const adjusted = roundToDecimals(splits[largestIdx]!.amount + remainder);
          if (adjusted >= minSplitAmount) {
            splits[largestIdx]!.amount = adjusted;
          }
        }
      }
    }
  }

  // Tags -> dominant or all
  const sortedTags = [...byTag.entries()].toSorted((a, b) => {
    if (b[1] !== a[1]) return b[1] - a[1];
    return a[0].localeCompare(b[0]);
  });

  const appliedTagIds =
    tagSyncMode === 'all' ? sortedTags.map(([tagId]) => tagId) : sortedTags.length ? [sortedTags[0]![0]] : [];

  return { primaryCategoryId, splits, appliedTagIds };
}

/**
 * Applies a transaction's receipt item categories (as primary category + `TransactionSplits`)
 * and product tags (`dominant` or `all` mode) back onto the transaction itself.
 */
export async function syncTransactionFromReceiptItems({
  userId,
  transactionId,
  tagSyncModeOverride,
}: {
  userId: number;
  transactionId: RecordId;
  tagSyncModeOverride?: ReceiptTransactionTagSyncMode;
}): Promise<SyncReceiptTransactionResult> {
  const { tx, access } = await findOrThrowNotFound({
    query: getTransactionById({ id: transactionId, userId, requiredPermission: SHARE_PERMISSIONS.write }),
    message: t({ key: 'attachments.transactionNotFound' }),
  });

  if (
    tx.transferNature !== TRANSACTION_TRANSFER_NATURE.not_transfer ||
    tx.paymentParentId != null
  ) {
    return {
      transactionId,
      updated: false,
      skippedReason: tx.paymentParentId != null ? 'payment_leg' : 'transfer',
      primaryCategoryId: null,
      splitCount: 0,
      appliedTagIds: [],
    };
  }

  const items = await ReceiptItems.findAll({
    where: { transactionId },
    include: [
      {
        model: Products,
        as: 'product',
        attributes: ['id', 'name', 'categoryId'],
        required: false,
        include: [{ model: Tags, as: 'tags', attributes: ['id'], through: { attributes: [] }, required: false }],
      },
    ],
    order: [['position', 'ASC']],
  });

  if (!items.length) {
    return {
      transactionId,
      updated: false,
      skippedReason: 'no_items',
      primaryCategoryId: null,
      splitCount: 0,
      appliedTagIds: [],
    };
  }

  const settings = await getUserSettings({ userId });
  const tagSyncMode = tagSyncModeOverride ?? settings.receiptItems?.transactionTagSyncMode ?? 'dominant';
  const decimals = await getCurrencyDecimals({ userId: access.ownerUserId, code: tx.currencyCode });
  const minSplitAmount = Math.pow(10, -decimals);

  const plan = computeReceiptTransactionSyncPlan({
    items: items.map((item) => ({
      totalPrice: item.totalPrice.toNumber(),
      productName: item.product?.name ?? null,
      rawName: item.rawName,
      categoryId: item.product?.categoryId ?? null,
      tagIds: (item.product?.tags ?? []).map((tag) => tag.id),
    })),
    transactionAmount: Math.abs(tx.amount.toNumber()),
    minSplitAmount,
    decimals,
    tagSyncMode,
  });

  let updated = false;
  let categoryChanged = false;

  await connection.sequelize.transaction(async (transaction) => {
    if (plan.primaryCategoryId) {
      if (tx.categoryId !== plan.primaryCategoryId) {
        await tx.update({ categoryId: plan.primaryCategoryId }, { transaction });
        categoryChanged = true;
        updated = true;
      }

      const existingSplits = await TransactionSplits.findAll({
        where: { transactionId: tx.id },
        attributes: ['categoryId', 'amount', 'note'],
        transaction,
      });
      const existingSplitKeys = existingSplits
        .map((split) => `${split.categoryId}|${split.amount.toNumber()}|${split.note ?? ''}`)
        .toSorted();
      const plannedSplitKeys = plan.splits
        .map((split) => `${split.categoryId}|${split.amount}|${split.note ?? ''}`)
        .toSorted();
      const splitsMatch =
        existingSplitKeys.length === plannedSplitKeys.length &&
        existingSplitKeys.every((key, index) => key === plannedSplitKeys[index]);

      if (!splitsMatch) {
        await manageSplits({
          transactionId: tx.id,
          userId,
          accountOwnerUserId: access.ownerUserId,
          splits: plan.splits.map((split) => ({
            categoryId: split.categoryId,
            amount: Money.fromDecimal(split.amount),
            note: split.note,
          })),
          transactionAmount: tx.amount.abs(),
          transactionCurrencyCode: tx.currencyCode,
          transactionTime: tx.time instanceof Date ? tx.time : new Date(tx.time),
          transferNature: tx.transferNature,
        });
        await validateRefundLinks({ userId: tx.userId, txId: tx.id });
        updated = true;
      }
    } else {
      const existingSplitCount = await TransactionSplits.count({
        where: { transactionId: tx.id },
        transaction,
      });
      if (existingSplitCount > 0) {
        await manageSplits({
          transactionId: tx.id,
          userId,
          accountOwnerUserId: access.ownerUserId,
          splits: [],
          transactionAmount: tx.amount.abs(),
          transactionCurrencyCode: tx.currencyCode,
          transactionTime: tx.time instanceof Date ? tx.time : new Date(tx.time),
          transferNature: tx.transferNature,
        });
        await validateRefundLinks({ userId: tx.userId, txId: tx.id });
        updated = true;
      }
    }

    // Only manage tags that belong to ProductTags for this account owner so manual tags are preserved.
    const targetTagTransactionId = tx.paymentParentId ?? tx.id;
    const ownerProducts = await Products.findAll({
      where: { userId: access.ownerUserId },
      attributes: ['id'],
      transaction,
    });
    const ownerProductIds = ownerProducts.map((p) => p.id);
    const managedProductTags = ownerProductIds.length
      ? await ProductTags.findAll({
          where: { productId: { [Op.in]: ownerProductIds } },
          attributes: ['tagId'],
          transaction,
        })
      : [];
    const managedTagIds = [...new Set(managedProductTags.map((row) => row.tagId))];
    const desiredTagSet = new Set(plan.appliedTagIds);
    const staleManagedTagIds = managedTagIds.filter((tagId) => !desiredTagSet.has(tagId));

    if (staleManagedTagIds.length) {
      const destroyed = await TransactionTags.destroy({
        where: {
          transactionId: targetTagTransactionId,
          tagId: { [Op.in]: staleManagedTagIds },
        },
        transaction,
      });
      if (destroyed > 0) updated = true;
    }

    if (plan.appliedTagIds.length) {
      const existingTags = await TransactionTags.findAll({
        where: {
          transactionId: targetTagTransactionId,
        },
        attributes: ['tagId'],
        transaction,
      });
      const existingTagSet = new Set(existingTags.map((row) => row.tagId));
      const remainingCapacity = Math.max(0, MAX_TRANSACTION_TAGS - existingTagSet.size);
      const missingTagIds = plan.appliedTagIds
        .filter((tagId) => !existingTagSet.has(tagId))
        .slice(0, remainingCapacity);

      if (missingTagIds.length) {
        await addTagsToTransactions({
          userId,
          tagIds: missingTagIds,
          transactionIds: [targetTagTransactionId],
        });
        updated = true;
      }
    }
  });

  if (categoryChanged) {
    await syncLegsOfMains({ mainIds: [tx.id] });
  }

  return {
    transactionId: tx.id,
    updated,
    primaryCategoryId: plan.primaryCategoryId,
    splitCount: plan.splits.length,
    appliedTagIds: plan.appliedTagIds,
  };
}

/**
 * Synchronizes categories (splits) and product tags across all existing transactions that have saved receipt items.
 */
export async function syncAllTransactionsFromReceiptItems({
  userId,
  tagSyncModeOverride,
}: {
  userId: number;
  tagSyncModeOverride?: ReceiptTransactionTagSyncMode;
}): Promise<BatchSyncReceiptsResult> {
  const rows = await ReceiptItems.findAll({
    where: { userId },
    attributes: ['transactionId'],
    group: ['transactionId'],
  });

  let updatedCount = 0;
  let skippedCount = 0;

  for (const row of rows) {
    try {
      const result = await syncTransactionFromReceiptItems({
        userId,
        transactionId: row.transactionId,
        tagSyncModeOverride,
      });
      if (result.updated) updatedCount += 1;
      else skippedCount += 1;
    } catch {
      skippedCount += 1;
    }
  }

  return {
    scannedCount: rows.length,
    updatedCount,
    skippedCount,
  };
}
