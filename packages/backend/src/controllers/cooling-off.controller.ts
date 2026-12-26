import { createController } from './helpers/controller-factory';
import {
  createCoolingOffItemService,
  deleteCoolingOffItemService,
  listCoolingOffItemsService,
  resolveCoolingOffItemService,
} from '@services/cooling-off/cooling-off.service';
import { z } from 'zod';

export const listCoolingOffItems = createController(z.object({}), async ({ user }) => ({
  data: await listCoolingOffItemsService({ userId: user.id }),
}));

const createCoolingOffSchema = z.object({
  body: z.object({
    name: z.string().trim().min(1).max(200),
    amount: z.coerce.number().positive().max(1_000_000_000),
    waitHours: z.coerce.number().int().min(1).max(720).optional(),
    note: z.string().trim().max(1000).nullable().optional(),
  }),
});

export const createCoolingOffItem = createController(createCoolingOffSchema, async ({ user, body }) => ({
  data: await createCoolingOffItemService({
    userId: user.id,
    name: body.name,
    amount: body.amount,
    waitHours: body.waitHours,
    note: body.note,
  }),
}));

const resolveCoolingOffSchema = z.object({
  params: z.object({ id: z.string().uuid() }),
  body: z.object({ status: z.enum(['bought', 'skipped']) }),
});

export const resolveCoolingOffItem = createController(resolveCoolingOffSchema, async ({ user, params, body }) => ({
  data: await resolveCoolingOffItemService({
    userId: user.id,
    id: params.id,
    status: body.status,
  }),
}));

const deleteCoolingOffSchema = z.object({
  params: z.object({ id: z.string().uuid() }),
});

export const deleteCoolingOffItem = createController(deleteCoolingOffSchema, async ({ user, params }) => ({
  data: await deleteCoolingOffItemService({ userId: user.id, id: params.id }),
}));
