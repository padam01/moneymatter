import type { CoolingOffItemModel, CoolingOffListResponse, CoolingOffStatus, CoolingOffSummary } from '@bt/shared/types';
import { getCurrencyDecimals, getReportBaseCurrencyPrecision } from '@common/lib/currency-precision';
import { Money } from '@common/types/money';
import { t } from '@i18n/index';
import { NotFoundError, ValidationError } from '@js/errors';
import CoolingOffItems from '@models/cooling-off-items.model';
import { getExchangeRate } from '@services/user-exchange-rate/get-exchange-rate.service';
import { addHours } from 'date-fns';

const roundAmount = (value: number, decimals: number): number => {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
};

export const serializeCoolingOffItem = (row: CoolingOffItems, decimals: number): CoolingOffItemModel => ({
  id: row.id,
  name: row.name,
  amount: roundAmount(row.amount.toNumber(), decimals),
  currencyCode: row.currencyCode,
  waitHours: row.waitHours,
  unlockAt: new Date(row.unlockAt).toISOString(),
  status: row.status,
  note: row.note ?? null,
  resolvedAt: row.resolvedAt ? new Date(row.resolvedAt).toISOString() : null,
  createdAt: new Date(row.createdAt).toISOString(),
});

const buildCoolingOffSummary = (
  items: CoolingOffItemModel[],
  baseCurrencyCode: string,
  rateByCurrency: Map<string, number>,
  decimals: number,
): CoolingOffSummary => {
  let activeCount = 0;
  let activeTotalAmount = 0;
  let skippedCount = 0;
  let savedTotalAmount = 0;
  let boughtCount = 0;
  let boughtTotalAmount = 0;

  const baseUpper = baseCurrencyCode.toUpperCase();
  for (const item of items) {
    const code = item.currencyCode.toUpperCase();
    const rate = code === baseUpper ? 1 : rateByCurrency.get(code);
    const convertedAmount = rate !== undefined ? item.amount * rate : 0;

    if (item.status === 'waiting') {
      activeCount += 1;
      activeTotalAmount += convertedAmount;
    } else if (item.status === 'skipped') {
      skippedCount += 1;
      savedTotalAmount += convertedAmount;
    } else if (item.status === 'bought') {
      boughtCount += 1;
      boughtTotalAmount += convertedAmount;
    }
  }

  const resolvedTotal = skippedCount + boughtCount;
  return {
    activeCount,
    activeTotalAmount: roundAmount(activeTotalAmount, decimals),
    skippedCount,
    savedTotalAmount: roundAmount(savedTotalAmount, decimals),
    boughtCount,
    boughtTotalAmount: roundAmount(boughtTotalAmount, decimals),
    resistanceRatePct: resolvedTotal > 0 ? Math.round((skippedCount / resolvedTotal) * 1000) / 10 : null,
  };
};

export const listCoolingOffItemsService = async ({ userId }: { userId: number }): Promise<CoolingOffListResponse> => {
  const [precision, rows] = await Promise.all([
    getReportBaseCurrencyPrecision({ userId }),
    CoolingOffItems.findAll({
      where: { userId },
      order: [['createdAt', 'DESC']],
    }),
  ]);

  const baseCode = precision.code ?? 'EUR';
  const distinctCodes = Array.from(new Set(rows.map((row) => row.currencyCode.toUpperCase())));
  const decimalsByCode = new Map<string, number>([[baseCode.toUpperCase(), precision.decimals]]);
  const foreignCodes = distinctCodes.filter((code) => code !== baseCode.toUpperCase());
  if (foreignCodes.length > 0) {
    const resolved = await Promise.all(
      foreignCodes.map(async (code) => {
        const dec = await getCurrencyDecimals({ userId, code }).catch(() => 2);
        return [code, dec] as const;
      }),
    );
    for (const [code, dec] of resolved) {
      decimalsByCode.set(code, dec);
    }
  }

  const items = rows.map((row) =>
    serializeCoolingOffItem(row, decimalsByCode.get(row.currencyCode.toUpperCase()) ?? precision.decimals),
  );

  const distinctForeignCodes = foreignCodes;
  const rateByCurrency = new Map<string, number>();
  if (distinctForeignCodes.length > 0) {
    const now = new Date();
    const rates = await Promise.all(
      distinctForeignCodes.map(async (code) => {
        try {
          const res = await getExchangeRate({
            userId,
            date: now,
            baseCode: code,
            quoteCode: baseCode,
          });
          return [code, res.rate] as const;
        } catch {
          return [code, null] as const;
        }
      }),
    );
    for (const [code, rate] of rates) {
      if (rate !== null && Number.isFinite(rate)) {
        rateByCurrency.set(code, rate);
      }
    }
  }

  return {
    currencyCode: baseCode,
    items,
    summary: buildCoolingOffSummary(items, baseCode, rateByCurrency, precision.decimals),
  };
};

export const createCoolingOffItemService = async ({
  userId,
  name,
  amount,
  waitHours = 48,
  note = null,
}: {
  userId: number;
  name: string;
  amount: number;
  waitHours?: number;
  note?: string | null;
}): Promise<CoolingOffItemModel> => {
  const precision = await getReportBaseCurrencyPrecision({ userId });
  const unlockAt = addHours(new Date(), waitHours);

  const created = await CoolingOffItems.create({
    userId,
    name,
    amount: Money.fromDecimal(amount).round(precision.decimals),
    currencyCode: precision.code ?? 'EUR',
    waitHours,
    unlockAt,
    status: 'waiting',
    note,
    resolvedAt: null,
  });

  return serializeCoolingOffItem(created, precision.decimals);
};

export const resolveCoolingOffItemService = async ({
  userId,
  id,
  status,
}: {
  userId: number;
  id: string;
  status: Extract<CoolingOffStatus, 'bought' | 'skipped'>;
}): Promise<CoolingOffItemModel> => {
  const [precision, row] = await Promise.all([
    getReportBaseCurrencyPrecision({ userId }),
    CoolingOffItems.findOne({ where: { id, userId } }),
  ]);

  if (!row) {
    throw new NotFoundError({
      message: t({ key: 'coolingOff.notFound' }),
    });
  }

  if (row.status !== 'waiting') {
    throw new ValidationError({
      message: t({ key: 'coolingOff.alreadyResolved' }),
    });
  }

  if (status === 'bought' && new Date(row.unlockAt).getTime() > Date.now()) {
    throw new ValidationError({
      message: t({ key: 'coolingOff.periodNotElapsed' }),
    });
  }

  const [affectedCount, updatedRows] = await CoolingOffItems.update(
    { status, resolvedAt: new Date() },
    { where: { id, userId, status: 'waiting' }, returning: true },
  );

  if (affectedCount === 0 || !updatedRows[0]) {
    throw new ValidationError({
      message: t({ key: 'coolingOff.alreadyResolved' }),
    });
  }

  const itemDecimals =
    row.currencyCode.toUpperCase() === (precision.code ?? 'EUR').toUpperCase()
      ? precision.decimals
      : await getCurrencyDecimals({ userId, code: row.currencyCode }).catch(() => 2);

  return serializeCoolingOffItem(updatedRows[0], itemDecimals);
};

export const deleteCoolingOffItemService = async ({
  userId,
  id,
}: {
  userId: number;
  id: string;
}): Promise<{ deleted: true }> => {
  const deleted = await CoolingOffItems.destroy({ where: { id, userId } });
  if (!deleted) {
    throw new NotFoundError({
      message: t({ key: 'coolingOff.notFound' }),
    });
  }
  return { deleted: true };
};
