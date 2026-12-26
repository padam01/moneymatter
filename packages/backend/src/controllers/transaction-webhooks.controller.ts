import { ATTACHMENT_FILENAME_HEADER, WIDGET_SUMMARY_FIELDS } from '@bt/shared/types';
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
import { ingestWebhookReceipt } from '@services/webhooks/ingest-receipt.service';
import { generateScriptableWidgetJs } from '@services/webhooks/scriptable-template.service';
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
      summaryFields: z.array(z.enum(WIDGET_SUMMARY_FIELDS)).max(20).nullable().optional(),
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
      summaryFields: z.array(z.enum(WIDGET_SUMMARY_FIELDS)).max(20).nullable().optional(),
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

const safeDecodeHeader = (val: string | undefined): string | undefined => {
  if (!val) return undefined;
  try {
    return decodeURIComponent(val);
  } catch {
    return val;
  }
};

/** Public token-authenticated receipt/invoice upload endpoint (used by the standalone Python IMAP watcher). */
export const handleReceiptWebhook = async (req: Request, res: Response) => {
  try {
    const rawToken = typeof req.params.token === 'string' ? req.params.token : '';
    const queryStr = (key: string): string | undefined =>
      typeof req.query[key] === 'string' ? (req.query[key] as string) : undefined;

    const result = await ingestWebhookReceipt({
      rawToken,
      bytes: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
      filename: safeDecodeHeader(req.get(ATTACHMENT_FILENAME_HEADER)) ?? queryStr('filename'),
      subject: safeDecodeHeader(req.get('X-Email-Subject')) ?? queryStr('subject'),
      sender: safeDecodeHeader(req.get('X-Email-Sender')) ?? queryStr('sender'),
      messageId: safeDecodeHeader(req.get('X-Email-Message-Id')) ?? queryStr('messageId'),
      date: safeDecodeHeader(req.get('X-Email-Date')) ?? queryStr('date'),
      amountParam: queryStr('amount'),
      currencyParam: queryStr('currency'),
      autoExtract: queryStr('autoExtract') === '0' ? false : true,
    });

    return res.status(result.status === 'queued' ? 201 : 200).json(result);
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

const SAFE_HOST_RE = /^(?:\[[0-9a-fA-F:]+\]|[a-zA-Z0-9.-]+)(?::\d{1,5})?$/;

const resolveScriptableOrigin = (req: Request): string => {
  const configured = process.env.PUBLIC_APP_URL?.trim() || process.env.FRONTEND_URL?.trim();
  if (configured) {
    try {
      const parsed = new URL(configured);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.origin;
      }
    } catch {
      // Fall through to validated Host header if configured URL is malformed.
    }
  }

  const proto = req.protocol === 'http' || req.protocol === 'https' ? req.protocol : 'https';
  const rawHost = req.get('host')?.trim() ?? '';
  const host = SAFE_HOST_RE.test(rawHost) ? rawHost : 'localhost';
  return `${proto}://${host}`;
};

/** Serves a ready-to-run Scriptable iOS widget JS file tailored to the caller's token & style params. */
export const handleScriptableWidget = async (req: Request, res: Response) => {
  try {
    const rawToken = typeof req.params.token === 'string' ? req.params.token : '';
    const origin = resolveScriptableOrigin(req);

    const js = await generateScriptableWidgetJs({
      rawToken,
      origin,
      themeParam: typeof req.query.theme === 'string' ? req.query.theme : undefined,
      layoutParam: typeof req.query.layout === 'string' ? req.query.layout : undefined,
      fieldsParam: typeof req.query.fields === 'string' ? req.query.fields : undefined,
      timezoneParam: typeof req.query.tz === 'string' ? req.query.tz : undefined,
    });

    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    if (req.query.download === '1') {
      res.setHeader('Content-Disposition', 'attachment; filename="MoneyMatterWidget.js"');
    }
    return res.status(200).send(js);
  } catch (error) {
    return errorHandler(res, error as Error);
  }
};
