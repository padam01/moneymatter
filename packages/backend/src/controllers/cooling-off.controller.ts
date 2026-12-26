import type { CoolingOffItemModel, CoolingOffListResponse, CoolingOffSummary } from '@bt/shared/types';
import { createController } from './helpers/controller-factory';
import { NotFoundError, ValidationError } from '@js/errors';
import CoolingOffItems from '@models/cooling-off-items.model';
import { getBaseCurrency } from '@models/users-currencies.model';
import { getExchangeRate } from '@services/user-exchange-rate/get-exchange-rate.service';
import { addHours } from 'date-fns';
import { z } from 'zod';

const serializeItem = (row: CoolingOffItems): CoolingOffItemModel => ({
  id: row.id,
  name: row.name,
  amount: Math.round(Number(row.amount) * 100) / 100,
  currencyCode: row.currencyCode,
  waitHours: row.waitHours,
  unlockAt: new Date(row.unlockAt).toISOString(),
  status: row.status,
  note: row.note ?? null,
  resolvedAt: row.resolvedAt ? new Date(row.resolvedAt).toISOString() : null,
  createdAt: new Date(row.createdAt).toISOString(),
});

const buildSummary = (
  items: CoolingOffItemModel[],
  baseCurrencyCode: string,
  rateByCurrency: Map<string, number>,
): CoolingOffSummary => {
  let activeCount = 0;
  let activeTotalAmount = 0;
  let skippedCount = 0;
  let savedTotalAmount = 0;
  let boughtCount = 0;
  let boughtTotalAmount = 0;

  for (const item of items) {
    const code = item.currencyCode.toUpperCase();
    const rate = code === baseCurrencyCode.toUpperCase() ? 1 : (rateByCurrency.get(code) ?? 1);
    const convertedAmount = item.amount * rate;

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
    activeTotalAmount: Math.round(activeTotalAmount * 100) / 100,
    skippedCount,
    savedTotalAmount: Math.round(savedTotalAmount * 100) / 100,
    boughtCount,
    boughtTotalAmount: Math.round(boughtTotalAmount * 100) / 100,
    resistanceRatePct: resolvedTotal > 0 ? Math.round((skippedCount / resolvedTotal) * 1000) / 10 : null,
  };
};

export const listCoolingOffItems = createController(z.object({}), async ({ user }) => {
  const [baseCurrency, rows] = await Promise.all([
    getBaseCurrency({ userId: user.id }),
    CoolingOffItems.findAll({
      where: { userId: user.id },
      order: [['createdAt', 'DESC']],
    }),
  ]);

  const baseCode = baseCurrency?.currencyCode ?? 'EUR';
  const items = rows.map(serializeItem);

  const distinctForeignCodes = Array.from(
    new Set(
      items
        .map((item) => item.currencyCode.toUpperCase())
        .filter((code) => code !== baseCode.toUpperCase()),
    ),
  );
  const rateByCurrency = new Map<string, number>();
  if (distinctForeignCodes.length > 0) {
    const now = new Date();
    const rates = await Promise.all(
      distinctForeignCodes.map(async (code) => {
        try {
          const res = await getExchangeRate({
            userId: user.id,
            date: now,
            baseCode: code,
            quoteCode: baseCode,
          });
          return [code, res.rate] as const;
        } catch {
          return [code, 1] as const;
        }
      }),
    );
    for (const [code, rate] of rates) {
      rateByCurrency.set(code, rate);
    }
  }

  const data: CoolingOffListResponse = {
    currencyCode: baseCode,
    items,
    summary: buildSummary(items, baseCode, rateByCurrency),
  };

  return { data };
});

const createCoolingOffSchema = z.object({
  body: z.object({
    name: z.string().trim().min(1).max(200),
    amount: z.coerce.number().positive().max(1_000_000_000),
    waitHours: z.coerce.number().int().min(1).max(720).optional(),
    note: z.string().trim().max(1000).nullable().optional(),
  }),
});

export const createCoolingOffItem = createController(createCoolingOffSchema, async ({ user, body }) => {
  const baseCurrency = await getBaseCurrency({ userId: user.id });
  const waitHours = body.waitHours ?? 48;
  const unlockAt = addHours(new Date(), waitHours);

  const created = await CoolingOffItems.create({
    userId: user.id,
    name: body.name,
    amount: body.amount,
    currencyCode: baseCurrency?.currencyCode ?? 'EUR',
    waitHours,
    unlockAt,
    status: 'waiting',
    note: body.note ?? null,
    resolvedAt: null,
  });

  return { data: serializeItem(created) };
});

const resolveCoolingOffSchema = z.object({
  params: z.object({ id: z.string().uuid() }),
  body: z.object({ status: z.enum(['bought', 'skipped']) }),
});

export const resolveCoolingOffItem = createController(resolveCoolingOffSchema, async ({ user, params, body }) => {
  const row = await CoolingOffItems.findOne({ where: { id: params.id, userId: user.id } });
  if (!row) throw new NotFoundError({ message: 'Cooling-off item not found' });

  if (row.status !== 'waiting') {
    throw new ValidationError({ message: 'Cooling-off item is already resolved' });
  }
  if (body.status === 'bought' && new Date(row.unlockAt).getTime() > Date.now()) {
    throw new ValidationError({ message: 'Cooling-off period has not elapsed yet' });
  }

  await row.update({
    status: body.status,
    resolvedAt: new Date(),
  });

  return { data: serializeItem(row) };
});

const deleteCoolingOffSchema = z.object({
  params: z.object({ id: z.string().uuid() }),
});

export const deleteCoolingOffItem = createController(deleteCoolingOffSchema, async ({ user, params }) => {
  const deleted = await CoolingOffItems.destroy({ where: { id: params.id, userId: user.id } });
  if (!deleted) throw new NotFoundError({ message: 'Cooling-off item not found' });
  return { data: { deleted: true } };
});
