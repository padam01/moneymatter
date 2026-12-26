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
  type ReceiptInflationMonthlyPoint,
  type ReceiptInflationSummary,
  type ReceiptSharedProductComparison,
  type ReceiptSharedProductStorePrice,
  type ReceiptStoreBasketRow,
  type ReceiptStoreComparisonRow,
  type ReceiptTagBreakdownRow,
  type ReceiptUnitWarning,
  type RecordId,
} from '@bt/shared/types';
import { getReportBaseCurrencyPrecision } from '@common/lib/currency-precision';
import { toUtcDateString, toZonedDateString } from '@common/utils/date';
import Categories from '@models/categories.model';
import Payees from '@models/payees.model';
import Products from '@models/products.model';
import ReceiptItems from '@models/receipt-items.model';
import Tags from '@models/tags.model';
import Transactions from '@models/transactions.model';
import { getUserTimezone } from '@services/user-settings/get-user-timezone';
import { Op, type WhereOptions } from 'sequelize';

import { normalizeProductText } from './normalize-text';
import { normalizeReceiptItemQuantity } from './normalize-units';

const roundMoney = ({ value, decimals = 2 }: { value: number; decimals?: number }): number =>
  Number(value.toFixed(decimals));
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
  excludeFromPriceAnalytics?: boolean;
  normalizedUnit?: BaseProductUnit | null;
  rawUnit?: string | null;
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
  decimals = 2,
}: {
  entries: AnalyticsNormalizedEntry[];
  decimals?: number;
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
        decimals,
      });

      const rawTotalSpent = storeEntries.reduce((sum, e) => sum + e.baseTotalSpent, 0);
      const rawUnitSpent = storeEntries.reduce((sum, e) => sum + (e.unitBasisSpent ?? e.baseTotalSpent), 0);
      const rawTotalQty = storeEntries.reduce((sum, e) => sum + e.effectiveQuantity, 0);
      const avgUnitPrice = roundMoney({ value: rawTotalQty > 0 ? rawUnitSpent / rawTotalQty : 0, decimals });
      const minUnitPrice = roundMoney({
        value: Math.min(...storeEntries.map((e) => e.effectiveUnitPrice)),
        decimals,
      });

      return {
        payeeId,
        storeName,
        purchaseCount: storeEntries.length,
        totalQuantity: roundQty({ value: rawTotalQty }),
        totalSpent: roundMoney({ value: rawTotalSpent, decimals }),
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
  decimals = 2,
}: {
  entries: AnalyticsNormalizedEntry[];
  grandTotalSpent: number;
  decimals?: number;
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
      totalSpent: roundMoney({ value: group.rawSpent, decimals }),
      itemCount: group.itemCount,
      sharePercent: grandTotalSpent > 0 ? roundPercent({ value: (group.rawSpent / grandTotalSpent) * 100 }) : 0,
    }))
    .toSorted((a, b) => b.totalSpent - a.totalSpent);
}

/**
 * Determines the dominant comparable base unit for a product's entries and separates
 * compatible entries from mismatched ones (e.g. `pcs` mixed into a `kg` product).
 */
function partitionEntriesByProductUnit<T extends AnalyticsNormalizedEntry>({
  entries,
  defaultUnit,
}: {
  entries: T[];
  defaultUnit: BaseProductUnit | null;
}): {
  targetUnit: BaseProductUnit | null;
  compatible: T[];
  excluded: T[];
  detectedUnits: string[];
} {
  const unitCounts = new Map<BaseProductUnit, number>();
  const detectedSet = new Set<string>();

  for (const entry of entries) {
    const resolvedUnit = entry.normalizedUnit !== undefined ? entry.normalizedUnit : defaultUnit;
    if (resolvedUnit) {
      unitCounts.set(resolvedUnit, (unitCounts.get(resolvedUnit) ?? 0) + 1);
      detectedSet.add(resolvedUnit);
    } else if (entry.rawUnit?.trim()) {
      detectedSet.add(entry.rawUnit.trim().toLowerCase());
    }
  }

  let targetUnit = defaultUnit;
  if (!targetUnit && unitCounts.size > 0) {
    const ranked = [...unitCounts.entries()].toSorted((a, b) => b[1] - a[1]);
    targetUnit = ranked[0]?.[0] ?? null;
  }

  if (!targetUnit) {
    return {
      targetUnit: null,
      compatible: entries,
      excluded: [],
      detectedUnits: [...detectedSet].toSorted(),
    };
  }

  const compatible: T[] = [];
  const excluded: T[] = [];

  for (const entry of entries) {
    const resolvedUnit = entry.normalizedUnit !== undefined ? entry.normalizedUnit : defaultUnit;
    if (resolvedUnit === null || resolvedUnit === targetUnit) {
      if (resolvedUnit === targetUnit || entry.normalizedUnit === undefined) {
        compatible.push(entry);
      } else {
        excluded.push(entry);
      }
    } else {
      excluded.push(entry);
    }
  }

  return {
    targetUnit,
    compatible,
    excluded,
    detectedUnits: [...detectedSet].toSorted(),
  };
}

/**
 * Compares stores across all products purchased in 2+ stores using compatible base units.
 * Produces both a spend-weighted store ranking and a product-by-product price matrix.
 */
export function computeStoreBasketComparison({
  entries,
  decimals = 2,
}: {
  entries: AnalyticsNormalizedEntry[];
  decimals?: number;
}): {
  storeBasketComparison: ReceiptStoreBasketRow[];
  sharedProducts: ReceiptSharedProductComparison[];
} {
  const byProduct = new Map<
    RecordId,
    {
      productId: RecordId;
      productName: string;
      productDefaultUnit: BaseProductUnit | null;
      entries: AnalyticsNormalizedEntry[];
    }
  >();

  for (const entry of entries) {
    if (!entry.productId || !entry.payeeId || entry.excludeFromPriceAnalytics) continue;
    const current = byProduct.get(entry.productId);
    if (current) {
      current.entries.push(entry);
    } else {
      byProduct.set(entry.productId, {
        productId: entry.productId,
        productName: entry.productName ?? 'Unknown',
        productDefaultUnit: entry.productDefaultUnit,
        entries: [entry],
      });
    }
  }

  const sharedProducts: ReceiptSharedProductComparison[] = [];
  const storeStats = new Map<
    RecordId,
    {
      payeeId: RecordId;
      storeName: string;
      sharedProductCount: number;
      cheapestWinsCount: number;
      weightedRatioSum: number;
      totalSharedSpent: number;
    }
  >();

  for (const group of byProduct.values()) {
    const { targetUnit, compatible } = partitionEntriesByProductUnit({
      entries: group.entries,
      defaultUnit: group.productDefaultUnit,
    });
    if (!compatible.length) continue;

    const byStore = new Map<
      RecordId,
      {
        payeeId: RecordId;
        storeName: string;
        spent: number;
        unitSpent: number;
        qty: number;
        latestDate: string;
        latestUnitSpent: number;
        latestQty: number;
        purchaseCount: number;
      }
    >();

    for (const entry of compatible) {
      if (!entry.payeeId) continue;
      const unitSpent = entry.unitBasisSpent ?? entry.baseTotalSpent;
      const current = byStore.get(entry.payeeId);
      if (current) {
        current.spent += entry.baseTotalSpent;
        current.unitSpent += unitSpent;
        current.qty += entry.effectiveQuantity;
        current.purchaseCount += 1;
        if (entry.dateStr > current.latestDate) {
          current.latestDate = entry.dateStr;
          current.latestUnitSpent = unitSpent;
          current.latestQty = entry.effectiveQuantity;
        } else if (entry.dateStr === current.latestDate) {
          current.latestUnitSpent += unitSpent;
          current.latestQty += entry.effectiveQuantity;
        }
      } else {
        byStore.set(entry.payeeId, {
          payeeId: entry.payeeId,
          storeName: entry.storeName ?? 'Unknown store',
          spent: entry.baseTotalSpent,
          unitSpent,
          qty: entry.effectiveQuantity,
          latestDate: entry.dateStr,
          latestUnitSpent: unitSpent,
          latestQty: entry.effectiveQuantity,
          purchaseCount: 1,
        });
      }
    }

    if (byStore.size < 2) continue;

    const storeRowsRaw = [...byStore.values()]
      .map((s) => ({
        ...s,
        avgUnitPriceRaw: s.qty > 0 ? s.unitSpent / s.qty : 0,
        latestUnitPriceRaw: s.latestQty > 0 ? s.latestUnitSpent / s.latestQty : 0,
      }))
      .filter((s) => s.avgUnitPriceRaw > 0)
      .toSorted((a, b) => a.avgUnitPriceRaw - b.avgUnitPriceRaw);

    if (storeRowsRaw.length < 2) continue;

    const cheapestRaw = storeRowsRaw[0]!.avgUnitPriceRaw;
    const highestRaw = storeRowsRaw.at(-1)!.avgUnitPriceRaw;
    const productTotalSpent = storeRowsRaw.reduce((sum, s) => sum + s.spent, 0);
    const spreadPercent =
      cheapestRaw > 0 ? roundPercent({ value: ((highestRaw - cheapestRaw) / cheapestRaw) * 100 }) : 0;

    const stores: ReceiptSharedProductStorePrice[] = storeRowsRaw.map((s, idx) => ({
      payeeId: s.payeeId,
      storeName: s.storeName,
      avgUnitPrice: roundMoney({ value: s.avgUnitPriceRaw, decimals }),
      latestUnitPrice: roundMoney({ value: s.latestUnitPriceRaw, decimals }),
      latestDate: s.latestDate,
      purchaseCount: s.purchaseCount,
      isCheapest: idx === 0 || Math.abs(s.avgUnitPriceRaw - cheapestRaw) / cheapestRaw <= 0.001,
      diffFromCheapestPercent:
        cheapestRaw > 0 ? roundPercent({ value: ((s.avgUnitPriceRaw - cheapestRaw) / cheapestRaw) * 100 }) : 0,
    }));

    sharedProducts.push({
      productId: group.productId,
      productName: group.productName,
      unitLabel: targetUnit,
      cheapestStoreName: storeRowsRaw[0]!.storeName,
      cheapestUnitPrice: roundMoney({ value: cheapestRaw, decimals }),
      highestUnitPrice: roundMoney({ value: highestRaw, decimals }),
      spreadPercent,
      totalSpent: roundMoney({ value: productTotalSpent, decimals }),
      stores,
    });

    for (const s of storeRowsRaw) {
      const ratio = cheapestRaw > 0 ? s.avgUnitPriceRaw / cheapestRaw : 1;
      const isWinner = Math.abs(s.avgUnitPriceRaw - cheapestRaw) / cheapestRaw <= 0.001;
      const existing = storeStats.get(s.payeeId) ?? {
        payeeId: s.payeeId,
        storeName: s.storeName,
        sharedProductCount: 0,
        cheapestWinsCount: 0,
        weightedRatioSum: 0,
        totalSharedSpent: 0,
      };
      existing.sharedProductCount += 1;
      if (isWinner) existing.cheapestWinsCount += 1;
      existing.weightedRatioSum += ratio * s.spent;
      existing.totalSharedSpent += s.spent;
      storeStats.set(s.payeeId, existing);
    }
  }

  const rawBasketRows: ReceiptStoreBasketRow[] = [...storeStats.values()].map((stat) => {
    const weightedRatio = stat.totalSharedSpent > 0 ? stat.weightedRatioSum / stat.totalSharedSpent : 1;
    const basketIndex = Number((weightedRatio * 100).toFixed(1));
    return {
      payeeId: stat.payeeId,
      storeName: stat.storeName,
      sharedProductCount: stat.sharedProductCount,
      cheapestWinsCount: stat.cheapestWinsCount,
      avgDiffVsCheapestPercent: roundPercent({ value: (weightedRatio - 1) * 100 }),
      basketIndex,
      totalSharedSpent: roundMoney({ value: stat.totalSharedSpent, decimals }),
    };
  });

  // Require at least 3 shared products (when any store reaches 3) so 1-item outliers
  // cannot steal "Cheapest store overall" from stores with broad overlapping baskets.
  const maxSharedCount = rawBasketRows.reduce((max, row) => Math.max(max, row.sharedProductCount), 0);
  const minSharedForRanking = Math.min(3, maxSharedCount);

  const storeBasketComparison = rawBasketRows.toSorted((a, b) => {
    const aQualified = a.sharedProductCount >= minSharedForRanking;
    const bQualified = b.sharedProductCount >= minSharedForRanking;
    if (aQualified !== bQualified) {
      return aQualified ? -1 : 1;
    }
    if (a.avgDiffVsCheapestPercent !== b.avgDiffVsCheapestPercent) {
      return a.avgDiffVsCheapestPercent - b.avgDiffVsCheapestPercent;
    }
    if (b.sharedProductCount !== a.sharedProductCount) {
      return b.sharedProductCount - a.sharedProductCount;
    }
    return a.storeName.localeCompare(b.storeName);
  });

  sharedProducts.sort((a, b) => {
    if (b.spreadPercent !== a.spreadPercent) return b.spreadPercent - a.spreadPercent;
    return b.totalSpent - a.totalSpent;
  });

  return { storeBasketComparison, sharedProducts };
}

/**
 * Calculates a spend-weighted personal inflation index using monthly averages
 * (falling back to distinct purchase dates when a product was only bought within one month),
 * excluding incompatible mixed units per product.
 */
export function computePersonalInflation({
  entries,
  decimals = 2,
}: {
  entries: AnalyticsNormalizedEntry[];
  decimals?: number;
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
  const monthlySeriesInputs: Array<{
    totalSpent: number;
    monthPrices: Map<string, number>;
    firstPrice: number;
  }> = [];
  const allMonthsSet = new Set<string>();

  for (const group of byProduct.values()) {
    const { targetUnit, compatible } = partitionEntriesByProductUnit({
      entries: group.entries,
      defaultUnit: group.unitLabel,
    });
    if (!compatible.length) continue;

    const byMonth = new Map<string, { spent: number; qty: number }>();
    const byDate = new Map<string, { spent: number; qty: number }>();
    let totalSpentRaw = 0;

    for (const entry of compatible) {
      totalSpentRaw += entry.baseTotalSpent;
      const monthKey = entry.dateStr.slice(0, 7);
      const unitSpent = entry.unitBasisSpent ?? entry.baseTotalSpent;

      const mBucket = byMonth.get(monthKey) ?? { spent: 0, qty: 0 };
      mBucket.spent += unitSpent;
      mBucket.qty += entry.effectiveQuantity;
      byMonth.set(monthKey, mBucket);

      const dBucket = byDate.get(entry.dateStr) ?? { spent: 0, qty: 0 };
      dBucket.spent += unitSpent;
      dBucket.qty += entry.effectiveQuantity;
      byDate.set(entry.dateStr, dBucket);
    }

    const sortedMonths = [...byMonth.entries()].toSorted(([a], [b]) => a.localeCompare(b));
    const sortedDates = [...byDate.entries()].toSorted(([a], [b]) => a.localeCompare(b));

    const useMonthly = sortedMonths.length >= 2;
    if (!useMonthly && sortedDates.length < 2) continue;

    const firstPeriod = useMonthly ? sortedMonths[0]! : sortedDates[0]!;
    const latestPeriod = useMonthly ? sortedMonths.at(-1)! : sortedDates.at(-1)!;
    const firstPriceRaw = firstPeriod[1].qty > 0 ? firstPeriod[1].spent / firstPeriod[1].qty : 0;
    const latestPriceRaw = latestPeriod[1].qty > 0 ? latestPeriod[1].spent / latestPeriod[1].qty : 0;
    if (firstPriceRaw <= 0) continue;

    const changePercent = roundPercent({ value: ((latestPriceRaw - firstPriceRaw) / firstPriceRaw) * 100 });
    trackedItems.push({
      productId: group.productId,
      productName: group.productName,
      unitLabel: targetUnit,
      firstPrice: roundMoney({ value: firstPriceRaw, decimals }),
      firstDate: firstPeriod[0],
      latestPrice: roundMoney({ value: latestPriceRaw, decimals }),
      latestDate: latestPeriod[0],
      changePercent,
      totalSpent: roundMoney({ value: totalSpentRaw, decimals }),
      purchaseCount: compatible.length,
    });

    if (useMonthly) {
      const monthPrices = new Map<string, number>();
      for (const [m, bucket] of sortedMonths) {
        if (bucket.qty > 0) {
          monthPrices.set(m, bucket.spent / bucket.qty);
          allMonthsSet.add(m);
        }
      }
      monthlySeriesInputs.push({
        totalSpent: totalSpentRaw,
        monthPrices,
        firstPrice: firstPriceRaw,
      });
    }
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

  // Monthly basket index (carry forward last observed monthly avg price; base = 100 at first month)
  const sortedAllMonths = [...allMonthsSet].toSorted((a, b) => a.localeCompare(b));
  const monthlyIndex: ReceiptInflationMonthlyPoint[] = [];
  if (sortedAllMonths.length >= 2 && monthlySeriesInputs.length > 0) {
    const lastPrice = new Map<number, number>();
    let baseRawIndex: number | null = null;

    for (const month of sortedAllMonths) {
      let weightedSum = 0;
      let weightTotal = 0;
      let activeCount = 0;

      for (const [idx, product] of monthlySeriesInputs.entries()) {
        const observed = product.monthPrices.get(month);
        if (observed !== undefined) {
          lastPrice.set(idx, observed);
        }
        const currentPrice = lastPrice.get(idx);
        if (currentPrice !== undefined && product.firstPrice > 0) {
          weightedSum += product.totalSpent * (currentPrice / product.firstPrice) * 100;
          weightTotal += product.totalSpent;
          activeCount += 1;
        }
      }

      if (weightTotal > 0) {
        const rawIndex = weightedSum / weightTotal;
        if (baseRawIndex === null) baseRawIndex = rawIndex;
        const normalizedIndex = Number(((rawIndex / baseRawIndex) * 100).toFixed(1));
        monthlyIndex.push({
          month,
          index: normalizedIndex,
          changeFromBasePercent: roundPercent({ value: normalizedIndex - 100 }),
          trackedProductCount: activeCount,
        });
      }
    }
  }

  const items = [...trackedItems].toSorted((a, b) => Math.abs(b.changePercent) - Math.abs(a.changePercent));

  return {
    basketChangePercent,
    trackedProductCount: trackedItems.length,
    increasedCount,
    decreasedCount,
    unchangedCount,
    items,
    monthlyIndex,
  };
}

/**
 * Aggregates paid spending by product group tag (plus an untagged bucket when applicable).
 */
export function computeTagBreakdown({
  entries,
  grandTotalSpent,
  decimals = 2,
}: {
  entries: AnalyticsNormalizedEntry[];
  grandTotalSpent: number;
  decimals?: number;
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
      totalSpent: roundMoney({ value: group.rawSpent, decimals }),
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

function bucketDate({ dateStr, granularity }: { dateStr: string; granularity: ReceiptAnalyticsGranularity }): string {
  if (granularity === 'week') {
    const d = new Date(`${dateStr}T00:00:00Z`);
    const diff = (d.getUTCDay() + 6) % 7;
    d.setUTCDate(d.getUTCDate() - diff);
    return toUtcDateString(d);
  }
  if (granularity === 'month') {
    return `${dateStr.slice(0, 7)}-01`;
  }
  return dateStr;
}

export async function getReceiptItemsAnalytics({
  userId,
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
}: {
  userId: number;
  productIds?: RecordId[];
  categoryIds?: RecordId[];
  excludeCategoryIds?: RecordId[];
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

  const txWhere: WhereOptions<Transactions> = {
    isPlanned: false,
    excludeFromStats: false,
  };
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
        attributes: ['id', 'name', 'defaultUnit', 'categoryId', 'excludeFromPriceAnalytics'],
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
  const excludeCategorySet = excludeCategoryIds?.length ? new Set(excludeCategoryIds) : null;
  const filteredRows = rows.filter((row) => {
    if (tagFilterSet && !(row.product?.tags ?? []).some((tag) => tagFilterSet.has(tag.id))) {
      return false;
    }
    if (excludeCategorySet && row.product?.categoryId && excludeCategorySet.has(row.product.categoryId)) {
      return false;
    }
    return true;
  });

  const [baseCurrencyPrecision, timezone] = await Promise.all([
    getReportBaseCurrencyPrecision({ userId }),
    getUserTimezone({ userId }),
  ]);
  const decimals = baseCurrencyPrecision.decimals;
  const currencyCode = filteredRows[0]?.transaction.refCurrencyCode ?? baseCurrencyPrecision.code ?? 'USD';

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
    const explicit = normalizeReceiptItemQuantity({
      quantity: row.quantity,
      unit: row.unit,
    });
    const productDefaultUnit = isBaseUnit({ unit: row.product?.defaultUnit })
      ? (row.product!.defaultUnit as BaseProductUnit)
      : null;
    const rowNormalizedUnit = isBaseUnit({ unit: row.normalizedUnit })
      ? (row.normalizedUnit as BaseProductUnit)
      : null;
    // Keep count/unlabeled items on `pcs` products as `pcs` so names like "KINDER BUENO 39G"
    // or legacy `unit: NULL` rows aren't silently hijacked to `kg` or excluded as unknown.
    const isCountLikeForPcsProduct =
      productDefaultUnit === 'pcs' && (!row.unit?.trim() || explicit.normalizedUnit === 'pcs');
    const inferred = isCountLikeForPcsProduct
      ? { normalizedQuantity: row.quantity, normalizedUnit: 'pcs' as BaseProductUnit }
      : normalizeReceiptItemQuantity({
          quantity: row.quantity,
          unit: row.unit,
          rawName: row.rawName,
        });
    // Trust a saved normalizedQuantity on kg/l products when normalizedUnit matches productDefaultUnit,
    // or for pre-migration rows (normalizedUnit === null) where normalizedQuantity differs from raw quantity
    // (proving it was converted from a package/mass/volume unit, not a bare piece count).
    const hasConvertedStoredQty =
      rowNormalizedUnit === productDefaultUnit ||
      (rowNormalizedUnit === null &&
        row.normalizedQuantity !== null &&
        Math.abs(row.normalizedQuantity - row.quantity) > 1e-6);
    const useStoredPackageQuantity =
      !isCountLikeForPcsProduct &&
      Boolean(row.normalizedQuantity && row.normalizedQuantity > 0) &&
      productDefaultUnit !== null &&
      productDefaultUnit !== 'pcs' &&
      hasConvertedStoredQty &&
      (inferred.normalizedUnit === null || inferred.normalizedUnit === 'pcs' || !row.unit?.trim() || explicit.normalizedUnit === 'pcs');
    const useInferred =
      isCountLikeForPcsProduct ||
      (!useStoredPackageQuantity &&
        inferred.normalizedQuantity !== null &&
        inferred.normalizedUnit !== null &&
        (!row.normalizedQuantity || inferred.normalizedUnit !== 'pcs'));
    const effectiveQuantity = useInferred
      ? inferred.normalizedQuantity!
      : row.normalizedQuantity && row.normalizedQuantity > 0
        ? row.normalizedQuantity
        : row.quantity;
    const normalizedUnit: BaseProductUnit | null = useStoredPackageQuantity
      ? productDefaultUnit
      : useInferred
        ? inferred.normalizedUnit
        : (inferred.normalizedUnit ?? rowNormalizedUnit);
    const effectiveUnitPrice = effectiveQuantity > 0 ? unitBasisSpent / effectiveQuantity : 0;
    const txDate = tx.time instanceof Date ? tx.time : new Date(tx.time);

    return {
      row,
      tx,
      txDate,
      dateStr: toZonedDateString({ date: txDate, timezone }),
      payeeId: tx.payeeId ?? null,
      storeName: tx.payee?.name ?? null,
      productId: row.productId ?? null,
      productName: row.product?.name ?? null,
      productDefaultUnit,
      excludeFromPriceAnalytics: Boolean(row.product?.excludeFromPriceAnalytics),
      normalizedUnit,
      rawUnit: row.unit,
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

  const priceAnalyticsRows = normalizedRows.filter((entry) => !entry.row.product?.excludeFromPriceAnalytics);

  // Detect mixed/incompatible units per product group
  const unitWarnings: ReceiptUnitWarning[] = [];
  const entriesByProductForWarnings = new Map<
    RecordId,
    { productName: string; defaultUnit: BaseProductUnit | null; entries: typeof normalizedRows }
  >();
  for (const entry of priceAnalyticsRows) {
    if (!entry.productId) continue;
    const group = entriesByProductForWarnings.get(entry.productId) ?? {
      productName: entry.productName ?? 'Unknown',
      defaultUnit: entry.productDefaultUnit,
      entries: [],
    };
    group.entries.push(entry);
    entriesByProductForWarnings.set(entry.productId, group);
  }
  let excludedFromUnitPriceCount = 0;
  for (const [productId, group] of entriesByProductForWarnings.entries()) {
    const { targetUnit, excluded, detectedUnits } = partitionEntriesByProductUnit({
      entries: group.entries,
      defaultUnit: group.defaultUnit,
    });
    if (excluded.length > 0) {
      excludedFromUnitPriceCount += excluded.length;
    }
    if (detectedUnits.length > 1) {
      unitWarnings.push({
        productId,
        productName: group.productName,
        defaultUnit: targetUnit,
        detectedUnits,
        excludedItemCount: excluded.length,
      });
    }
  }
  unitWarnings.sort((a, b) => b.excludedItemCount - a.excludedItemCount || a.productName.localeCompare(b.productName));

  // For single-product unit price comparison, drop incompatible rows so apples are compared with apples
  const singleProductPartition =
    productIds?.length === 1
      ? partitionEntriesByProductUnit({
          entries: priceAnalyticsRows,
          defaultUnit: priceAnalyticsRows[0]?.productDefaultUnit ?? null,
        })
      : null;
  const compatibleSeriesRows =
    metric === 'unitPrice'
      ? singleProductPartition
        ? singleProductPartition.compatible
        : priceAnalyticsRows
      : normalizedRows;

  // Build series
  const seriesMap = new Map<
    string,
    {
      label: string;
      purchasePoints: ReceiptAnalyticsPoint[];
      buckets: Map<string, { totalSpent: number; unitBasisSpent: number; totalQuantity: number; itemCount: number }>;
    }
  >();

  for (const entry of compatibleSeriesRows) {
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
          ? roundMoney({ value: entry.effectiveUnitPrice, decimals })
          : metric === 'totalSpent'
            ? roundMoney({ value: entry.baseTotalSpent, decimals })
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
      const bucketKey = bucketDate({ dateStr: entry.dateStr, granularity });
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
            ? roundMoney({ value: bucket.totalQuantity > 0 ? bucket.unitBasisSpent / bucket.totalQuantity : 0, decimals })
            : metric === 'totalSpent'
              ? roundMoney({ value: bucket.totalSpent, decimals })
              : roundQty({ value: bucket.totalQuantity });

        return { date, value, itemCount: bucket.itemCount };
      });

    return { key, label: data.label, points };
  });

  // Summary cards
  const totalSpent = roundMoney({ value: normalizedRows.reduce((sum, entry) => sum + entry.baseTotalSpent, 0), decimals });
  const totalQuantity = roundQty({ value: normalizedRows.reduce((sum, entry) => sum + entry.effectiveQuantity, 0) });

  const units = new Set(
    compatibleSeriesRows.map((entry) => entry.row.product?.defaultUnit).filter((unit) => isBaseUnit({ unit })),
  );
  const unitLabel =
    units.size === 1
      ? ([...units][0] as BaseProductUnit)
      : singleProductPartition?.targetUnit ?? null;

  const priceStatsRows = singleProductPartition ? singleProductPartition.compatible : priceAnalyticsRows;
  let minEntry = priceStatsRows[0] ?? null;
  let maxEntry = priceStatsRows[0] ?? null;
  for (const entry of priceStatsRows) {
    if (minEntry && entry.effectiveUnitPrice < minEntry.effectiveUnitPrice) minEntry = entry;
    if (maxEntry && entry.effectiveUnitPrice > maxEntry.effectiveUnitPrice) maxEntry = entry;
  }

  const firstEntry = priceStatsRows[0] ?? null;
  const lastEntry = priceStatsRows.at(-1) ?? null;
  let latestUnitPrice: number | null = null;
  if (lastEntry) {
    const latestDateStr = priceStatsRows.reduce(
      (max, entry) => (entry.dateStr > max ? entry.dateStr : max),
      priceStatsRows[0]!.dateStr,
    );
    const latestDayRows = priceStatsRows.filter((entry) => entry.dateStr === latestDateStr);
    const latestDaySpent = latestDayRows.reduce((sum, entry) => sum + entry.unitBasisSpent, 0);
    const latestDayQty = latestDayRows.reduce((sum, entry) => sum + entry.effectiveQuantity, 0);
    latestUnitPrice = roundMoney({
      value: latestDayQty > 0 ? latestDaySpent / latestDayQty : lastEntry.effectiveUnitPrice,
      decimals,
    });
  }

  const priceChangePercent =
    productIds?.length === 1 &&
    priceStatsRows.length >= 2 &&
    firstEntry &&
    lastEntry &&
    firstEntry.effectiveUnitPrice > 0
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
    decimals,
  });
  const storeComparison = computeStoreComparison({ entries: priceStatsRows, decimals });
  const { storeBasketComparison, sharedProducts } = computeStoreBasketComparison({
    entries: priceAnalyticsRows,
    decimals,
  });
  const categoryBreakdown = computeCategoryBreakdown({
    entries: normalizedRows,
    grandTotalSpent: rawTotalSpent,
    decimals,
  });
  const tagBreakdown = computeTagBreakdown({
    entries: normalizedRows,
    grandTotalSpent: rawTotalSpent,
    decimals,
  });
  const inflation = computePersonalInflation({ entries: priceAnalyticsRows, decimals });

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
            value: roundMoney({ value: minEntry.effectiveUnitPrice, decimals }),
            date: minEntry.dateStr,
            storeName: minEntry.storeName,
            brand: minEntry.row.brand,
          }
        : null,
      maxUnitPrice: maxEntry
        ? {
            value: roundMoney({ value: maxEntry.effectiveUnitPrice, decimals }),
            date: maxEntry.dateStr,
            storeName: maxEntry.storeName,
            brand: maxEntry.row.brand,
          }
        : null,
      priceChangePercent,
      totalDiscountSaved,
      mixedUnitCount: unitWarnings.length,
      excludedFromUnitPriceCount,
    },
    storeComparison,
    storeBasketComparison,
    sharedProducts,
    unitWarnings,
    categoryBreakdown,
    tagBreakdown,
    inflation,
  };
}
