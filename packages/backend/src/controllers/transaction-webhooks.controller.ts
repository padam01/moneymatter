import { errorHandler } from '@controllers/helpers';
import { createController } from '@controllers/helpers/controller-factory';
import {
  createTransactionWebhook,
  deleteTransactionWebhook,
  ingestWebhookTransaction,
  listTransactionWebhooks,
  rotateTransactionWebhookToken,
  updateTransactionWebhook,
} from '@services/webhooks/ingest-notification.service';
import { getWidgetSummaryByToken } from '@services/webhooks/widget-summary.service';
import type { Request, Response } from 'express';
import { z } from 'zod';

const webhookIdParams = z.object({
  id: z.string().uuid(),
});

export const listTransactionWebhooksController = createController(z.object({}), async ({ user }) => ({
  data: await listTransactionWebhooks({ userId: user.id }),
}));

export const createTransactionWebhookController = createController(
  z.object({
    body: z.object({
      name: z.string().trim().min(1).max(120).optional(),
      defaultAccountId: z.string().uuid().nullable().optional(),
      saveAsPlannedOnSynced: z.boolean().optional(),
      allowSummaryRead: z.boolean().optional(),
      summaryFields: z.array(z.string().trim().min(1).max(64)).max(20).nullable().optional(),
    }),
  }),
  async ({ user, body }) => ({
    data: await createTransactionWebhook({ userId: user.id, payload: body }),
  }),
);

export const updateTransactionWebhookController = createController(
  z.object({
    params: webhookIdParams,
    body: z.object({
      name: z.string().trim().min(1).max(120).optional(),
      defaultAccountId: z.string().uuid().nullable().optional(),
      isEnabled: z.boolean().optional(),
      saveAsPlannedOnSynced: z.boolean().optional(),
      allowSummaryRead: z.boolean().optional(),
      summaryFields: z.array(z.string().trim().min(1).max(64)).max(20).nullable().optional(),
    }),
  }),
  async ({ user, params, body }) => ({
    data: await updateTransactionWebhook({ userId: user.id, webhookId: params.id, payload: body }),
  }),
);

export const rotateTransactionWebhookTokenController = createController(
  z.object({ params: webhookIdParams }),
  async ({ user, params }) => ({
    data: await rotateTransactionWebhookToken({ userId: user.id, webhookId: params.id }),
  }),
);

export const deleteTransactionWebhookController = createController(
  z.object({ params: webhookIdParams }),
  async ({ user, params }) => {
    await deleteTransactionWebhook({ userId: user.id, webhookId: params.id });
    return { data: { deleted: true } };
  },
);

/** Public token-authenticated endpoint for iOS Shortcuts (Apple Pay) and notification forwarders. */
export const handleIngestWebhook = async (req: Request, res: Response) => {
  try {
    const rawToken = typeof req.params.token === 'string' ? req.params.token : '';
    const result = await ingestWebhookTransaction({
      rawToken,
      rawBody: req.body,
    });
    return res.status(result.status === 'created' ? 201 : 200).json(result);
  } catch (error) {
    return errorHandler(res, error as Error);
  }
};

/** Public token-authenticated read-only summary endpoint for iOS Shortcuts / Scriptable / Widgy widgets. */
export const handleSummaryWebhook = async (req: Request, res: Response) => {
  try {
    const rawToken = typeof req.params.token === 'string' ? req.params.token : '';
    const fieldsParam = typeof req.query.fields === 'string' ? req.query.fields : undefined;
    const timezoneParam = typeof req.query.tz === 'string' ? req.query.tz : undefined;
    const summary = await getWidgetSummaryByToken({
      rawToken,
      fieldsParam,
      timezoneParam,
    });
    return res.status(200).json(summary);
  } catch (error) {
    return errorHandler(res, error as Error);
  }
};
