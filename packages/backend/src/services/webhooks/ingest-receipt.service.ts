import { ATTACHMENT_MAX_FILE_BYTES } from '@bt/shared/types';
import { Unauthorized, ValidationError } from '@js/errors';
import { logger } from '@js/utils/logger';
import PendingEmailReceipts from '@models/pending-email-receipts.model';
import TransactionWebhooks from '@models/transaction-webhooks.model';
import { findOneTransaction } from '@models/transactions-query';
import { detectMimeType, sanitizeFilename } from '@services/attachments/attachments.service';
import { deleteObject, putObject } from '@services/attachments/storage';
import crypto from 'node:crypto';
import { UniqueConstraintError } from 'sequelize';
import { v7 as uuidv7 } from 'uuid';

import { emailInboxStorageKey } from './email-receipt-inbox.service';
import { extractInvoiceAmountFromPdf } from './extract-pdf-invoice-amount';
import {
  extractFromText,
  hashToken,
  normalizeCurrency,
  parseLocalizedNumber,
  safeTokenEqual,
} from './ingest-notification.service';

export interface IngestWebhookReceiptResult {
  status: 'queued' | 'duplicate';
  receiptId: string | null;
  transactionId: string | null;
  attachmentId: string | null;
  matchedExisting: boolean;
  isPlanned: boolean;
  mimeType: string;
  filename: string;
}

const buildExternalRef = ({
  messageId,
  filename,
  bytes,
}: {
  messageId?: string;
  filename: string;
  bytes: Buffer;
}): string => {
  const payloadHash = crypto.createHash('sha256').update(bytes).digest('hex');
  const digest = crypto.createHash('sha256');
  if (messageId?.trim()) {
    digest.update(messageId.trim());
    digest.update('::');
    digest.update(filename.trim().toLowerCase());
    digest.update('::');
    digest.update(payloadHash);
  } else {
    digest.update(payloadHash);
  }
  return `imap:${digest.digest('hex').slice(0, 24)}`;
};

/**
 * Public token-authenticated receipt/invoice upload endpoint designed for a lightweight
 * external IMAP watcher (or iOS Shortcut).
 *
 * Safety-first inbox design (Option A): NEVER auto-attaches to an existing transaction and
 * NEVER creates a 0-amount planned placeholder transaction in the ledger. Every unique
 * file lands in `PendingEmailReceipts` for preview and 1-click manual approval inside
 * Analytics -> Receipt Items -> Email Inbox.
 */
export const ingestWebhookReceipt = async ({
  rawToken,
  bytes,
  filename: rawFilename,
  subject,
  sender,
  messageId,
  date,
  amountParam,
  currencyParam,
}: {
  rawToken: string;
  bytes: Buffer;
  filename?: string;
  subject?: string;
  sender?: string;
  messageId?: string;
  date?: string;
  amountParam?: string;
  currencyParam?: string;
  autoExtract?: boolean;
}): Promise<IngestWebhookReceiptResult> => {
  if (!rawToken || rawToken.length < 16) {
    throw new Unauthorized({ message: 'Invalid webhook token' });
  }

  const incomingHash = hashToken(rawToken);
  const webhook = await TransactionWebhooks.findOne({ where: { tokenHash: incomingHash } });
  if (!webhook || !safeTokenEqual(webhook.tokenHash, incomingHash)) {
    throw new Unauthorized({ message: 'Invalid webhook token' });
  }
  if (!webhook.isEnabled) {
    throw new Unauthorized({ message: 'Webhook is disabled' });
  }

  if (!Buffer.isBuffer(bytes) || bytes.length === 0) {
    throw new ValidationError({ message: 'Empty receipt file uploaded' });
  }
  if (bytes.length > ATTACHMENT_MAX_FILE_BYTES) {
    throw new ValidationError({ message: 'Receipt file exceeds maximum allowed size' });
  }

  const mimeType = detectMimeType({ bytes });
  if (!mimeType) {
    throw new ValidationError({ message: 'Unsupported file type (allowed: PDF, JPEG, PNG, WebP)' });
  }

  const filename = sanitizeFilename({
    filename: rawFilename || `receipt.${mimeType === 'application/pdf' ? 'pdf' : mimeType.split('/')[1] || 'bin'}`,
  });

  const externalReference = buildExternalRef({ messageId, filename, bytes });

  const buildDuplicateResult = async ({
    receiptId,
    transactionId,
    attachmentId,
  }: {
    receiptId: string | null;
    transactionId: string | null;
    attachmentId: string | null;
  }): Promise<IngestWebhookReceiptResult> => {
    webhook.lastTriggeredAt = new Date();
    webhook.lastStatus = 'receipt_duplicate';
    webhook.lastPayloadSummary = `${filename} (duplicate)`.slice(0, 480);
    await webhook.save();
    return {
      status: 'duplicate',
      receiptId,
      transactionId,
      attachmentId,
      matchedExisting: Boolean(transactionId),
      isPlanned: false,
      mimeType,
      filename,
    };
  };

  // Deduplicate across both the Email Inbox (pending, attached, or dismissed) and legacy Transactions rows.
  const existingInbox = await PendingEmailReceipts.findOne({
    where: { userId: webhook.userId, externalReference },
    attributes: ['id', 'attachedTransactionId', 'attachedAttachmentId'],
  });
  if (existingInbox) {
    return buildDuplicateResult({
      receiptId: existingInbox.id,
      transactionId: existingInbox.attachedTransactionId ?? null,
      attachmentId: existingInbox.attachedAttachmentId ?? null,
    });
  }

  const existingLegacyTx = await findOneTransaction({
    planned: 'include',
    access: { creator: webhook.userId },
    balanceAdjustments: 'include',
    where: { externalReference },
    attributes: ['id'],
  });
  if (existingLegacyTx) {
    return buildDuplicateResult({
      receiptId: null,
      transactionId: existingLegacyTx.id,
      attachmentId: null,
    });
  }

  const parsedFromSubject = subject
    ? extractFromText(subject)
    : { amount: null, currencyCode: null, merchant: null, transactionType: null };

  let parsedAmount: number | null = null;
  if (amountParam?.trim()) {
    parsedAmount = parseLocalizedNumber(amountParam.trim());
  } else if (parsedFromSubject.amount !== null) {
    parsedAmount = parsedFromSubject.amount;
  }
  let absAmount = parsedAmount !== null && parsedAmount !== 0 ? Math.abs(parsedAmount) : null;
  let parsedCurrencyCode = normalizeCurrency(currencyParam) ?? parsedFromSubject.currencyCode ?? null;

  // Prefer the actual payable total extracted locally from PDF invoices (zero AI cost).
  if (mimeType === 'application/pdf') {
    const pdfTotal = await extractInvoiceAmountFromPdf(bytes);
    if (pdfTotal) {
      absAmount = pdfTotal.amount;
      parsedCurrencyCode = pdfTotal.currencyCode ?? parsedCurrencyCode;
    }
  }

  const emailDate = date && !Number.isNaN(Date.parse(date)) ? new Date(date) : new Date();

  const id = uuidv7();
  const key = emailInboxStorageKey({ userId: webhook.userId, id });
  await putObject({ key, body: bytes, contentType: mimeType });

  try {
    await PendingEmailReceipts.create({
      id,
      userId: webhook.userId,
      webhookId: webhook.id,
      status: 'pending',
      externalReference,
      filename,
      mimeType,
      size: bytes.length,
      storageKey: key,
      subject: subject?.trim().slice(0, 500) || null,
      sender: sender?.trim().slice(0, 300) || null,
      emailDate,
      parsedAmount: absAmount,
      parsedCurrencyCode,
    });
  } catch (error) {
    await deleteObject({ key }).catch((cleanupErr) => {
      logger.error(cleanupErr as Error, { context: 'failed to remove inbox blob after insert failure' });
    });
    if (error instanceof UniqueConstraintError) {
      const concurrentExisting = await PendingEmailReceipts.findOne({
        where: { userId: webhook.userId, externalReference },
        attributes: ['id', 'attachedTransactionId', 'attachedAttachmentId'],
      });
      return buildDuplicateResult({
        receiptId: concurrentExisting?.id ?? null,
        transactionId: concurrentExisting?.attachedTransactionId ?? null,
        attachmentId: concurrentExisting?.attachedAttachmentId ?? null,
      });
    }
    throw error;
  }

  webhook.lastTriggeredAt = new Date();
  webhook.lastStatus = 'receipt_queued';
  webhook.lastPayloadSummary = `${filename} -> inbox${absAmount !== null ? ` (${absAmount} ${parsedCurrencyCode ?? ''})` : ''}`
    .trim()
    .slice(0, 480);
  await webhook.save();

  return {
    status: 'queued',
    receiptId: id,
    transactionId: null,
    attachmentId: null,
    matchedExisting: false,
    isPlanned: false,
    mimeType,
    filename,
  };
};
