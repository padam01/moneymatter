import { ATTACHMENT_MAX_FILE_BYTES } from '@bt/shared/types';
import {
  createTransactionWebhookController,
  deleteTransactionWebhookController,
  handleIngestWebhook,
  handleReceiptWebhook,
  handleScriptableWidget,
  handleSummaryWebhook,
  listTransactionWebhooksController,
  rotateTransactionWebhookTokenController,
  updateTransactionWebhookController,
} from '@controllers/transaction-webhooks.controller';
import { handleAppleWebhook, handleBillingWebhook, handleGitHubWebhook } from '@controllers/webhooks.controller';
import { authenticateSession } from '@middlewares/better-auth';
import { checkBaseCurrencyLock } from '@middlewares/check-base-currency-lock';
import { cloudOnly } from '@middlewares/cloud-only';
import { verifyGitHubWebhook } from '@middlewares/github-webhook';
import { billingWebhookRateLimit, webhookIngestRateLimit } from '@middlewares/rate-limit';
import { verifyStripeWebhook } from '@middlewares/stripe-webhook';
import express, { Router } from 'express';

const router = Router({});

/**
 * GitHub webhook endpoint for release notifications.
 * No authentication required - uses signature verification instead.
 *
 * Configure in GitHub:
 * 1. Go to repo Settings > Webhooks > Add webhook
 * 2. Payload URL: https://your-domain.com/api/v1/webhooks/github
 * 3. Content type: application/json
 * 4. Secret: same as GITHUB_WEBHOOK_SECRET env var
 * 5. Events: Select "Releases" only
 */
router.post('/github', verifyGitHubWebhook, handleGitHubWebhook);

router.post('/billing', cloudOnly, billingWebhookRateLimit, verifyStripeWebhook, handleBillingWebhook);

/** App Store Server Notifications V2. Set as both the Production and Sandbox URL in App Store Connect. */
router.post('/apple', cloudOnly, billingWebhookRateLimit, handleAppleWebhook);

/**
 * Public token-authenticated ingest endpoint for iOS Shortcuts (Apple Pay)
 * and bank/notification forwarders. Accepts JSON or plain text.
 */
router.post('/ingest/:token', webhookIngestRateLimit, express.text({ type: 'text/plain', limit: '64kb' }), handleIngestWebhook);

/**
 * Public token-authenticated raw-binary upload endpoint for receipts/invoices (PDF, JPEG, PNG, WebP).
 * Designed for the standalone Python IMAP watcher (scripts/imap-receipt-watcher).
 */
router.post(
  '/receipt/:token',
  webhookIngestRateLimit,
  express.raw({
    type: ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'application/octet-stream'],
    limit: ATTACHMENT_MAX_FILE_BYTES,
  }),
  handleReceiptWebhook,
);

/**
 * Public token-authenticated read-only JSON summary endpoint for Apple Shortcuts,
 * Scriptable, Widgy, or any universal widget consumer. Supports ?fields=a,b&tz=Europe/Budapest.
 */
router.get('/summary/:token', webhookIngestRateLimit, handleSummaryWebhook);

/**
 * Serves a dynamic, ready-to-run iOS Scriptable widget JS script with the user's
 * token, style (?theme=dark|purple|emerald|light&layout=auto|grid|list), and optional ?download=1.
 */
router.get('/scriptable/:token', webhookIngestRateLimit, handleScriptableWidget);

/** Authenticated CRUD routes to manage transaction ingest webhooks. */
router.get('/ingest-configs', authenticateSession, listTransactionWebhooksController);
router.post('/ingest-configs', authenticateSession, checkBaseCurrencyLock, createTransactionWebhookController);
router.patch('/ingest-configs/:id', authenticateSession, checkBaseCurrencyLock, updateTransactionWebhookController);
router.post(
  '/ingest-configs/:id/rotate-token',
  authenticateSession,
  checkBaseCurrencyLock,
  rotateTransactionWebhookTokenController,
);
router.delete('/ingest-configs/:id', authenticateSession, checkBaseCurrencyLock, deleteTransactionWebhookController);

export default router;
