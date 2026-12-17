import {
  type BaseProductUnit,
  BASE_PRODUCT_UNITS,
  type ReceiptAnalyticsGranularity,
  type ReceiptAnalyticsMetric,
  type ReceiptAnalyticsPoint,
  type ReceiptAnalyticsPriceBasis,
  type ReceiptAnalyticsResponse,
  type ReceiptAnalyticsSeries,
  type ReceiptAnalyticsSeriesBy,
  type ReceiptCategoryBreakdownRow,
  type ReceiptInflationItem,
  type ReceiptInflationSummary,
  type ReceiptStoreComparisonRow,
  type ReceiptTagBreakdownRow,
  type RecordId,
} from '@bt/shared/types';
import Categories from '@models/categories.model';
import Payees from '@models/payees.model';
import Products from '@models/products.model';
import ReceiptItems from '@models/receipt-items.model';
import Tags from '@models/tags.model';
import Transactions from '@models/transactions.model';
import { getBaseCurrency } from '@models/users-currencies.model';
import { format, startOfMonth, startOfWeek } from 'date-fns';
import { Op, type WhereOptions } from 'sequelize';

import { normalizeProductText } from './normalize-text';

const roundMoney = ({ value }: { value: number }): number => Number(value.toFixed(2));
const roundQty = ({ value }: { value: number }): number => Number(value.toFixed(4));
const roundPercent = ({ value }: { value: number }): number => Number(value.toFixed(1));

const isBaseUnit = ({ unit }: { unit: string | null | undefined }): boolean =>
  Boolean(unit && (BASE_PRODUCT_UNITS as readonly string[]).includes(unit));

export interface AnalyticsNormalizedEntry {
  dateStr: string;
  payeeId: RecordId | null;
  storeName: string | null;
  productId: RecordId | null;
  productName: string | null;
  productDefaultUnit: BaseProductUnit | null;
  categoryId: RecordId | null;
  categoryName: string | null;
  categoryColor: string | null;
  tags?: Array<{ id: RecordId; name: string; color: string }>;
  baseTotalSpent: number;
  unitBasisSpent?: number;
  effectiveQuantity: number;
  effectiveUnitPrice: number;
}

/**
 * Compares stores for filtered receipt items, ranking cheapest latest unit price first.
 */
export function computeStoreComparison({
  entries,
}: {
  entries: AnalyticsNormalizedEntry[];
}): ReceiptStoreComparisonRow[] {
  if (!entries.length) return [];

  const byStore = new Map<
    string,
    {
      payeeId: RecordId | null;
      storeName: string;
      entries: AnalyticsNormalizedEntry[];
    }
  >();

  for (const entry of entries) {
    const key = entry.payeeId ?? 'unknown-store';
    const current = byStore.get(key);
    if (current) {
      current.entries.push(entry);
    } else {
      byStore.set(key, {
        payeeId: entry.payeeId,
        storeName: entry.storeName ?? 'Unknown store',
        entries: [entry],
      });
    }
  }

  const rows: ReceiptStoreComparisonRow[] = [...byStore.values()].map(
    ({ payeeId, storeName, entries: storeEntries }) => {
      const sorted = [...storeEntries].toSorted((a, b) => a.dateStr.localeCompare(b.dateStr));
      const latestDate = sorted.at(-1)!.dateStr;
      const latestDayEntries = sorted.filter((e) => e.dateStr === latestDate);
      const latestDaySpent = latestDayEntries.reduce((sum, e) => sum + (e.unitBasisSpent ?? e.baseTotalSpent), 0);
      const latestDayQty = latestDayEntries.reduce((sum, e) => sum + e.effectiveQuantity, 0);
      const latestUnitPrice = roundMoney({
        value: latestDayQty > 0 ? latestDaySpent / latestDayQty : sorted.at(-1)!.effectiveUnitPrice,
      });

      const rawTotalSpent = storeEntries.reduce((sum, e) => sum + e.baseTotalSpent, 0);
      const rawUnitSpent = storeEntries.reduce((sum, e) => sum + (e.unitBasisSpent ?? e.baseTotalSpent), 0);
      const rawTotalQty = storeEntries.reduce((sum, e) => sum + e.effectiveQuantity, 0);
      const avgUnitPrice = roundMoney({ value: rawTotalQty > 0 ? rawUnitSpent / rawTotalQty : 0 });
      const minUnitPrice = roundMoney({
        value: Math.min(...storeEntries.map((e) => e.effectiveUnitPrice)),
      });

      return {
        payeeId,
        storeName,
        purchaseCount: storeEntries.length,
        totalQuantity: roundQty({ value: rawTotalQty }),
        totalSpent: roundMoney({ value: rawTotalSpent }),
        latestUnitPrice,
        latestDate,
        avgUnitPrice,
        minUnitPrice,
        diffFromCheapestPercent: 0,
      };
    },
  );

  rows.sort((a, b) => {
    if (a.latestUnitPrice !== b.latestUnitPrice) return a.latestUnitPrice - b.latestUnitPrice;
    if (a.avgUnitPrice !== b.avgUnitPrice) return a.avgUnitPrice - b.avgUnitPrice;
    return a.storeName.localeCompare(b.storeName);
  });

  const cheapestLatest = rows[0]?.latestUnitPrice ?? 0;
  return rows.map((row) => ({
    ...row,
    diffFromCheapestPercent:
      cheapestLatest > 0 ? roundPercent({ value: ((row.latestUnitPrice - cheapestLatest) / cheapestLatest) * 100 }) : 0,
  }));
}

/**
 * Aggregates spending by product group category (`Products.categoryId`).
 */
export function computeCategoryBreakdown({
  entries,
  grandTotalSpent,
}: {
  entries: AnalyticsNormalizedEntry[];
  grandTotalSpent: number;
}): ReceiptCategoryBreakdownRow[] {
  if (!entries.length) return [];

  const grouped = new Map<
    string,
    {
      categoryId: RecordId | null;
      categoryName: string | null;
      categoryColor: string | null;
      rawSpent: number;
      itemCount: number;
    }
  >();

  for (const entry of entries) {
    const key = entry.categoryId ?? '__uncategorized__';
    const current = grouped.get(key);
    if (current) {
      current.rawSpent += entry.baseTotalSpent;
      current.itemCount += 1;
    } else {
      grouped.set(key, {
        categoryId: entry.categoryId,
        categoryName: entry.categoryName,
        categoryColor: entry.categoryColor,
        rawSpent: entry.baseTotalSpent,
        itemCount: 1,
      });
    }
  }

  return [...grouped.values()]
    .map((group) => ({
      categoryId: group.categoryId,
      categoryName: group.categoryName,
      categoryColor: group.categoryColor,
      totalSpent: roundMoney({ value: group.rawSpent }),
      itemCount: group.itemCount,
      sharePercent: grandTotalSpent > 0 ? roundPercent({ value: (group.rawSpent / grandTotalSpent) * 100 }) : 0,
    }))
    .toSorted((a, b) => b.totalSpent - a.totalSpent);
}

/**
 * Calculates a spend-weighted personal inflation index across products purchased on at least two distinct dates.
 */
export function computePersonalInflation({
  entries,
}: {
  entries: AnalyticsNormalizedEntry[];
}): ReceiptInflationSummary | null {
  const byProduct = new Map<
    RecordId,
    {
      productId: RecordId;
      productName: string;
      unitLabel: BaseProductUnit | null;
      entries: AnalyticsNormalizedEntry[];
    }
  >();

  for (const entry of entries) {
    if (!entry.productId) continue;
    const current = byProduct.get(entry.productId);
    if (current) {
      current.entries.push(entry);
    } else {
      byProduct.set(entry.productId, {
        productId: entry.productId,
        productName: entry.productName ?? 'Unknown',
        unitLabel: entry.productDefaultUnit,
        entries: [entry],
      });
    }
  }

  const trackedItems: ReceiptInflationItem[] = [];

  for (const group of byProduct.values()) {
    const byDate = new Map<string, { spent: number; qty: number }>();
    let totalSpentRaw = 0;

    for (const entry of group.entries) {
      totalSpentRaw += entry.baseTotalSpent;
      const bucket = byDate.get(entry.dateStr) ?? { spent: 0, qty: 0 };
      bucket.spent += entry.unitBasisSpent ?? entry.baseTotalSpent;
      bucket.qty += entry.effectiveQuantity;
      byDate.set(entry.dateStr, bucket);
    }

    const sortedDates = [...byDate.entries()].toSorted(([a], [b]) => a.localeCompare(b));
    if (sortedDates.length < 2) continue;

    const [firstDate, firstBucket] = sortedDates[0]!;
    const [latestDate, latestBucket] = sortedDates.at(-1)!;
    const firstPriceRaw = firstBucket.qty > 0 ? firstBucket.spent / firstBucket.qty : 0;
    const latestPriceRaw = latestBucket.qty > 0 ? latestBucket.spent / latestBucket.qty : 0;
    if (firstPriceRaw <= 0) continue;

    const changePercent = roundPercent({ value: ((latestPriceRaw - firstPriceRaw) / firstPriceRaw) * 100 });
    trackedItems.push({
      productId: group.productId,
      productName: group.productName,
      unitLabel: group.unitLabel,
      firstPrice: roundMoney({ value: firstPriceRaw }),
      firstDate,
      latestPrice: roundMoney({ value: latestPriceRaw }),
      latestDate,
      changePercent,
      totalSpent: roundMoney({ value: totalSpentRaw }),
      purchaseCount: group.entries.length,
    });
  }

  if (!trackedItems.length) return null;

  const totalTrackedSpent = trackedItems.reduce((sum, item) => sum + item.totalSpent, 0);
  const basketChangePercent =
    totalTrackedSpent > 0
      ? roundPercent({
          value: trackedItems.reduce((sum, item) => sum + item.totalSpent * item.changePercent, 0) / totalTrackedSpent,
        })
      : 0;

  let increasedCount = 0;
  let decreasedCount = 0;
  let unchangedCount = 0;
  for (const item of trackedItems) {
    if (item.changePercent > 0.5) increasedCount += 1;
    else if (item.changePercent < -0.5) decreasedCount += 1;
    else unchangedCount += 1;
  }

  const items = [...trackedItems]
    .toSorted((a, b) => Math.abs(b.changePercent) - Math.abs(a.changePercent))
    .slice(0, 10);

  return {
    basketChangePercent,
    trackedProductCount: trackedItems.length,
    increasedCount,
    decreasedCount,
    unchangedCount,
    items,
  };
}

/**
 * Aggregates paid spending by product group tag (plus an untagged bucket when applicable).
 */
export function computeTagBreakdown({
  entries,
  grandTotalSpent,
}: {
  entries: AnalyticsNormalizedEntry[];
  grandTotalSpent: number;
}): ReceiptTagBreakdownRow[] {
  if (!entries.length) return [];

  const grouped = new Map<
    string,
    {
      tagId: RecordId | null;
      tagName: string | null;
      tagColor: string | null;
      rawSpent: number;
      itemCount: number;
    }
  >();

  for (const entry of entries) {
    const tags = entry.tags ?? [];
    if (!tags.length) {
      const current = grouped.get('__untagged__');
      if (current) {
        current.rawSpent += entry.baseTotalSpent;
        current.itemCount += 1;
      } else {
        grouped.set('__untagged__', {
          tagId: null,
          tagName: null,
          tagColor: null,
          rawSpent: entry.baseTotalSpent,
          itemCount: 1,
        });
      }
      continue;
    }

    for (const tag of tags) {
      const current = grouped.get(tag.id);
      if (current) {
        current.rawSpent += entry.baseTotalSpent;
        current.itemCount += 1;
      } else {
        grouped.set(tag.id, {
          tagId: tag.id,
          tagName: tag.name,
          tagColor: tag.color,
          rawSpent: entry.baseTotalSpent,
          itemCount: 1,
        });
      }
    }
  }

  return [...grouped.values()]
    .map((group) => ({
      tagId: group.tagId,
      tagName: group.tagName,
      tagColor: group.tagColor,
      totalSpent: roundMoney({ value: group.rawSpent }),
      itemCount: group.itemCount,
      sharePercent: grandTotalSpent > 0 ? roundPercent({ value: (group.rawSpent / grandTotalSpent) * 100 }) : 0,
    }))
    .toSorted((a, b) => b.totalSpent - a.totalSpent);
}

function resolveFxRate({ tx }: { tx: Transactions }): number {
  if (tx.currencyCode === tx.refCurrencyCode) return 1;
  const nativeAbs = Math.abs(tx.amount.toNumber());
  const refAbs = Math.abs(tx.refAmount.toNumber());
  if (nativeAbs > 0 && refAbs > 0) {
    return refAbs / nativeAbs;
  }
  return 1;
}

function resolveSeriesKeyAndLabel({
  seriesBy,
  payeeId,
  storeName,
  normalizedBrand,
  brand,
}: {
  seriesBy: ReceiptAnalyticsSeriesBy;
  payeeId: RecordId | null;
  storeName: string | null;
  normalizedBrand: string | null;
  brand: string | null;
}): { key: string; label: string } {
  const safeStore = storeName ?? 'Unknown store';
  const safeBrand = brand ?? 'Unbranded';

  switch (seriesBy) {
    case 'store':
      return { key: payeeId ?? 'unknown-store', label: safeStore };
    case 'brand':
      return { key: normalizedBrand ?? 'unbranded', label: safeBrand };
    case 'store_brand':
      return {
        key: `${payeeId ?? 'unknown-store'}::${normalizedBrand ?? 'unbranded'}`,
        label: `${safeStore} · ${safeBrand}`,
      };
    case 'total':
    default:
      return { key: 'total', label: 'All' };
  }
}

function bucketDate({ date, granularity }: { date: Date; granularity: ReceiptAnalyticsGranularity }): string {
  if (granularity === 'week') {
    return format(startOfWeek(date, { weekStartsOn: 1 }), 'yyyy-MM-dd');
  }
  if (granularity === 'month') {
    return format(startOfMonth(date), 'yyyy-MM-dd');
  }
  return format(date, 'yyyy-MM-dd');
}

export async function getReceiptItemsAnalytics({
  userId,
  productIds,
  categoryIds,
  tagIds,
  payeeIds,
  brands,
  dateFrom,
  dateTo,
  metric = 'unitPrice',
  seriesBy = 'store',
  granularity = 'purchase',
  priceBasis = 'paid',
}: {
  userId: number;
  productIds?: RecordId[];
  categoryIds?: RecordId[];
  tagIds?: RecordId[];
  payeeIds?: RecordId[];
  brands?: string[];
  dateFrom?: Date;
  dateTo?: Date;
  metric?: ReceiptAnalyticsMetric;
  seriesBy?: ReceiptAnalyticsSeriesBy;
  granularity?: ReceiptAnalyticsGranularity;
  priceBasis?: ReceiptAnalyticsPriceBasis;
}): Promise<ReceiptAnalyticsResponse> {
  const itemWhere: WhereOptions<ReceiptItems> = { userId };
  if (productIds?.length) {
    itemWhere.productId = { [Op.in]: productIds };
  }
  if (brands?.length) {
    const normalizedBrands = brands
      .map((brand) => normalizeProductText({ raw: brand }))
      .filter((brand) => brand.length > 0);
    if (normalizedBrands.length) {
      itemWhere.normalizedBrand = { [Op.in]: normalizedBrands };
    }
  }

  const txWhere: WhereOptions<Transactions> = {};
  if (payeeIds?.length) {
    txWhere.payeeId = { [Op.in]: payeeIds };
  }
  if (dateFrom || dateTo) {
    const timeFilter: Record<symbol, Date> = {};
    if (dateFrom) timeFilter[Op.gte] = dateFrom;
    if (dateTo) timeFilter[Op.lte] = dateTo;
    txWhere.time = timeFilter;
  }

  const rows = await ReceiptItems.findAll({
    where: itemWhere,
    include: [
      {
        model: Transactions,
        as: 'transaction',
        required: true,
        where: txWhere,
        include: [{ model: Payees, as: 'payee', attributes: ['id', 'name'], required: false }],
      },
      {
        model: Products,
        as: 'product',
        attributes: ['id', 'name', 'defaultUnit', 'categoryId'],
        where: categoryIds?.length ? { categoryId: { [Op.in]: categoryIds } } : undefined,
        required: Boolean(categoryIds?.length),
        include: [
          { model: Categories, as: 'category', attributes: ['id', 'name', 'color'], required: false },
          {
            model: Tags,
            as: 'tags',
            attributes: ['id', 'name', 'color'],
            through: { attributes: [] },
            required: false,
          },
        ],
      },
    ],
    order: [
      [{ model: Transactions, as: 'transaction' }, 'time', 'ASC'],
      ['position', 'ASC'],
    ],
  });

  const tagFilterSet = tagIds?.length ? new Set(tagIds) : null;
  const filteredRows = tagFilterSet
    ? rows.filter((row) => (row.product?.tags ?? []).some((tag) => tagFilterSet.has(tag.id)))
    : rows;

  const baseCurrency = await getBaseCurrency({ userId });
  const currencyCode = filteredRows[0]?.transaction.refCurrencyCode ?? baseCurrency?.currency.code ?? 'USD';

  const normalizedRows = filteredRows.map((row) => {
    const tx = row.transaction;
    const fxRate = resolveFxRate({ tx });
    const baseTotalSpent = row.totalPrice.toNumber() * fxRate;
    const baseOriginalTotalSpent =
      (row.originalTotalPrice ? row.originalTotalPrice.toNumber() : row.totalPrice.toNumber()) * fxRate;
    const baseDiscountSaved = row.discountAmount
      ? row.discountAmount.toNumber() * fxRate
      : Math.max(0, baseOriginalTotalSpent - baseTotalSpent);
    const unitBasisSpent = priceBasis === 'original' ? baseOriginalTotalSpent : baseTotalSpent;
    const effectiveQuantity =
      row.normalizedQuantity && row.normalizedQuantity > 0 ? row.normalizedQuantity : row.quantity;
    const effectiveUnitPrice = effectiveQuantity > 0 ? unitBasisSpent / effectiveQuantity : unitBasisSpent;
    const txDate = tx.time instanceof Date ? tx.time : new Date(tx.time);

    return {
      row,
      tx,
      txDate,
      dateStr: format(txDate, 'yyyy-MM-dd'),
      payeeId: tx.payeeId ?? null,
      storeName: tx.payee?.name ?? null,
      productId: row.productId ?? null,
      productName: row.product?.name ?? null,
      productDefaultUnit: isBaseUnit({ unit: row.product?.defaultUnit })
        ? (row.product!.defaultUnit as BaseProductUnit)
        : null,
      categoryId: row.product?.categoryId ?? null,
      categoryName: row.product?.category?.name ?? null,
      categoryColor: row.product?.category?.color ?? null,
      tags: (row.product?.tags ?? []).map((tag) => ({ id: tag.id, name: tag.name, color: tag.color })),
      baseTotalSpent,
      unitBasisSpent,
      baseDiscountSaved,
      effectiveQuantity,
      effectiveUnitPrice,
    };
  });

  // Build series
  const seriesMap = new Map<
    string,
    {
      label: string;
      purchasePoints: ReceiptAnalyticsPoint[];
      buckets: Map<string, { totalSpent: number; unitBasisSpent: number; totalQuantity: number; itemCount: number }>;
    }
  >();

  for (const entry of normalizedRows) {
    const { key, label } = resolveSeriesKeyAndLabel({
      seriesBy,
      payeeId: entry.tx.payeeId ?? null,
      storeName: entry.storeName,
      normalizedBrand: entry.row.normalizedBrand,
      brand: entry.row.brand,
    });

    let seriesEntry = seriesMap.get(key);
    if (!seriesEntry) {
      seriesEntry = { label, purchasePoints: [], buckets: new Map() };
      seriesMap.set(key, seriesEntry);
    }

    if (granularity === 'purchase') {
      const value =
        metric === 'unitPrice'
          ? roundMoney({ value: entry.effectiveUnitPrice })
          : metric === 'totalSpent'
            ? roundMoney({ value: entry.baseTotalSpent })
            : roundQty({ value: entry.effectiveQuantity });

      seriesEntry.purchasePoints.push({
        date: entry.dateStr,
        value,
        itemCount: 1,
        transactionId: entry.tx.id,
        storeName: entry.storeName,
        brand: entry.row.brand,
        rawName: entry.row.rawName,
        quantity: entry.row.quantity,
        unit: entry.row.unit,
      });
    } else {
      const bucketKey = bucketDate({ date: entry.txDate, granularity });
      const bucket = seriesEntry.buckets.get(bucketKey) ?? {
        totalSpent: 0,
        unitBasisSpent: 0,
        totalQuantity: 0,
        itemCount: 0,
      };
      bucket.totalSpent += entry.baseTotalSpent;
      bucket.unitBasisSpent += entry.unitBasisSpent;
      bucket.totalQuantity += entry.effectiveQuantity;
      bucket.itemCount += 1;
      seriesEntry.buckets.set(bucketKey, bucket);
    }
  }

  const series: ReceiptAnalyticsSeries[] = [...seriesMap.entries()].map(([key, data]) => {
    if (granularity === 'purchase') {
      return { key, label: data.label, points: data.purchasePoints };
    }

    const points: ReceiptAnalyticsPoint[] = [...data.buckets.entries()]
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([date, bucket]) => {
        const value =
          metric === 'unitPrice'
            ? roundMoney({ value: bucket.totalQuantity > 0 ? bucket.unitBasisSpent / bucket.totalQuantity : 0 })
            : metric === 'totalSpent'
              ? roundMoney({ value: bucket.totalSpent })
              : roundQty({ value: bucket.totalQuantity });

        return { date, value, itemCount: bucket.itemCount };
      });

    return { key, label: data.label, points };
  });

  // Summary cards
  const totalSpent = roundMoney({ value: normalizedRows.reduce((sum, entry) => sum + entry.baseTotalSpent, 0) });
  const totalQuantity = roundQty({ value: normalizedRows.reduce((sum, entry) => sum + entry.effectiveQuantity, 0) });

  const units = new Set(
    normalizedRows.map((entry) => entry.row.product?.defaultUnit).filter((unit) => isBaseUnit({ unit })),
  );
  const unitLabel = units.size === 1 ? ([...units][0] as BaseProductUnit) : null;

  let minEntry = normalizedRows[0] ?? null;
  let maxEntry = normalizedRows[0] ?? null;
  for (const entry of normalizedRows) {
    if (minEntry && entry.effectiveUnitPrice < minEntry.effectiveUnitPrice) minEntry = entry;
    if (maxEntry && entry.effectiveUnitPrice > maxEntry.effectiveUnitPrice) maxEntry = entry;
  }

  const firstEntry = normalizedRows[0] ?? null;
  const lastEntry = normalizedRows.at(-1) ?? null;
  const latestUnitPrice = lastEntry ? roundMoney({ value: lastEntry.effectiveUnitPrice }) : null;

  const priceChangePercent =
    normalizedRows.length >= 2 && firstEntry && lastEntry && firstEntry.effectiveUnitPrice > 0
      ? Number(
          (
            ((lastEntry.effectiveUnitPrice - firstEntry.effectiveUnitPrice) / firstEntry.effectiveUnitPrice) *
            100
          ).toFixed(1),
        )
      : null;

  const rawTotalSpent = normalizedRows.reduce((sum, entry) => sum + entry.baseTotalSpent, 0);
  const totalDiscountSaved = roundMoney({
    value: normalizedRows.reduce((sum, entry) => sum + entry.baseDiscountSaved, 0),
  });
  const storeComparison = computeStoreComparison({ entries: normalizedRows });
  const categoryBreakdown = computeCategoryBreakdown({ entries: normalizedRows, grandTotalSpent: rawTotalSpent });
  const tagBreakdown = computeTagBreakdown({ entries: normalizedRows, grandTotalSpent: rawTotalSpent });
  const inflation = computePersonalInflation({ entries: normalizedRows });

  return {
    metric,
    seriesBy,
    granularity,
    priceBasis,
    series,
    summary: {
      currencyCode,
      unitLabel,
      itemCount: normalizedRows.length,
      totalSpent,
      totalQuantity,
      latestUnitPrice,
      minUnitPrice: minEntry
        ? {
            value: roundMoney({ value: minEntry.effectiveUnitPrice }),
            date: minEntry.dateStr,
            storeName: minEntry.storeName,
            brand: minEntry.row.brand,
          }
        : null,
      maxUnitPrice: maxEntry
        ? {
            value: roundMoney({ value: maxEntry.effectiveUnitPrice }),
            date: maxEntry.dateStr,
            storeName: maxEntry.storeName,
            brand: maxEntry.row.brand,
          }
        : null,
      priceChangePercent,
      totalDiscountSaved,
    },
    storeComparison,
    categoryBreakdown,
    tagBreakdown,
    inflation,
  };
}
