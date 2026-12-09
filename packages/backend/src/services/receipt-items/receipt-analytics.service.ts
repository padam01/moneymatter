import {
  type BaseProductUnit,
  BASE_PRODUCT_UNITS,
  type ReceiptAnalyticsGranularity,
  type ReceiptAnalyticsMetric,
  type ReceiptAnalyticsPoint,
  type ReceiptAnalyticsResponse,
  type ReceiptAnalyticsSeries,
  type ReceiptAnalyticsSeriesBy,
  type RecordId,
} from '@bt/shared/types';
import Payees from '@models/payees.model';
import Products from '@models/products.model';
import ReceiptItems from '@models/receipt-items.model';
import Transactions from '@models/transactions.model';
import { getBaseCurrency } from '@models/users-currencies.model';
import { format, startOfMonth, startOfWeek } from 'date-fns';
import { Op, type WhereOptions } from 'sequelize';

import { normalizeProductText } from './normalize-text';

const roundMoney = ({ value }: { value: number }): number => Number(value.toFixed(2));
const roundQty = ({ value }: { value: number }): number => Number(value.toFixed(4));

const isBaseUnit = ({ unit }: { unit: string | null | undefined }): boolean =>
  Boolean(unit && (BASE_PRODUCT_UNITS as readonly string[]).includes(unit));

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
  payeeIds,
  brands,
  dateFrom,
  dateTo,
  metric = 'unitPrice',
  seriesBy = 'store',
  granularity = 'purchase',
}: {
  userId: number;
  productIds?: RecordId[];
  payeeIds?: RecordId[];
  brands?: string[];
  dateFrom?: Date;
  dateTo?: Date;
  metric?: ReceiptAnalyticsMetric;
  seriesBy?: ReceiptAnalyticsSeriesBy;
  granularity?: ReceiptAnalyticsGranularity;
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
        attributes: ['id', 'name', 'defaultUnit'],
        required: false,
      },
    ],
    order: [
      [{ model: Transactions, as: 'transaction' }, 'time', 'ASC'],
      ['position', 'ASC'],
    ],
  });

  const baseCurrency = await getBaseCurrency({ userId });
  const currencyCode = rows[0]?.transaction.refCurrencyCode ?? baseCurrency?.currency.code ?? 'USD';

  const normalizedRows = rows.map((row) => {
    const tx = row.transaction;
    const fxRate = resolveFxRate({ tx });
    const baseTotalSpent = row.totalPrice.toNumber() * fxRate;
    const effectiveQuantity =
      row.normalizedQuantity && row.normalizedQuantity > 0 ? row.normalizedQuantity : row.quantity;
    const effectiveUnitPrice = effectiveQuantity > 0 ? baseTotalSpent / effectiveQuantity : baseTotalSpent;
    const txDate = tx.time instanceof Date ? tx.time : new Date(tx.time);

    return {
      row,
      tx,
      txDate,
      dateStr: format(txDate, 'yyyy-MM-dd'),
      storeName: tx.payee?.name ?? null,
      baseTotalSpent,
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
      buckets: Map<string, { totalSpent: number; totalQuantity: number; itemCount: number }>;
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
      const bucket = seriesEntry.buckets.get(bucketKey) ?? { totalSpent: 0, totalQuantity: 0, itemCount: 0 };
      bucket.totalSpent += entry.baseTotalSpent;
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
            ? roundMoney({ value: bucket.totalQuantity > 0 ? bucket.totalSpent / bucket.totalQuantity : 0 })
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
          (((lastEntry.effectiveUnitPrice - firstEntry.effectiveUnitPrice) / firstEntry.effectiveUnitPrice) * 100).toFixed(
            1,
          ),
        )
      : null;

  return {
    metric,
    seriesBy,
    granularity,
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
    },
  };
}