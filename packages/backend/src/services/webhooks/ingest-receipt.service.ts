import {
  ACCOUNT_STATUSES,
  ACCOUNT_TYPES,
  ATTACHMENTS_MAX_PER_TRANSACTION,
  ATTACHMENT_MAX_FILE_BYTES,
  PAYMENT_TYPES,
  TRANSACTION_TRANSFER_NATURE,
  TRANSACTION_TYPES,
} from '@bt/shared/types';
import { Money } from '@common/types/money';
import { NotFoundError, Unauthorized, ValidationError } from '@js/errors';
import Accounts from '@models/accounts.model';
import TransactionAttachments from '@models/transaction-attachments.model';
import TransactionWebhooks from '@models/transaction-webhooks.model';
import Transactions from '@models/transactions.model';
import { detectMimeType, sanitizeFilename, uploadAttachment } from '@services/attachments/attachments.service';
import { autoExtractReceiptItemsForAttachment } from '@services/receipt-items/receipt-items.service';
import { createTransaction } from '@services/transactions/create-transaction';
import crypto from 'node:crypto';
import { Op } from 'sequelize';

import {
  extractFromText,
  hashToken,
  normalizeCurrency,
  parseLocalizedNumber,
  safeTokenEqual,
} from './ingest-notification.service';

export interface IngestWebhookReceiptResult {
  status: 'attached' | 'created' | 'duplicate';
  transactionId: string;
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
  const digest = crypto.createHash('sha256');
  if (messageId?.trim()) {
    digest.update(messageId.trim());
    digest.update('::');
    digest.update(filename.trim().toLowerCase());
  } else {
    digest.update(bytes);
  }
  return `imap:${digest.digest('hex').slice(0, 24)}`;
};

/**
 * Public token-authenticated receipt/invoice upload endpoint designed for a lightweight
 * external IMAP watcher (or iOS Shortcut). Validates magic bytes, deduplicates by email
 * messageId/content hash, attaches to a matching expense within ±5 days when the amount
 * matches, or otherwise creates a planned placeholder transaction without altering synced balances.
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
  autoExtract,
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

  // Idempotency guard: skip duplicate email attachments
  const existingByRef = await Transactions.findOne({
    where: { userId: webhook.userId, externalReference },
    attributes: ['id', 'isPlanned'],
  });
  if (existingByRef) {
    webhook.lastTriggeredAt = new Date();
    webhook.lastStatus = 'receipt_duplicate';
    webhook.lastPayloadSummary = `${filename} (duplicate)`.slice(0, 480);
    await webhook.save();
    return {
      status: 'duplicate',
      transactionId: existingByRef.id,
      attachmentId: null,
      matchedExisting: true,
      isPlanned: Boolean(existingByRef.isPlanned),
      mimeType,
      filename,
    };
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
  const absAmount = parsedAmount !== null && parsedAmount !== 0 ? Math.abs(parsedAmount) : null;

  const txTime = date && !Number.isNaN(Date.parse(date)) ? new Date(date) : new Date();

  const defaultAccount = webhook.defaultAccountId
    ? await Accounts.findOne({ where: { id: webhook.defaultAccountId, userId: webhook.userId } })
    : await Accounts.findOne({
        where: { userId: webhook.userId, status: ACCOUNT_STATUSES.active },
        order: [['id', 'ASC']],
      });

  if (!defaultAccount) {
    throw new NotFoundError({ message: 'No active target account found for webhook' });
  }

  const currencyCode =
    normalizeCurrency(currencyParam) ?? parsedFromSubject.currencyCode ?? defaultAccount.currencyCode;

  // Try matching an existing expense transaction within ±5 days when amount is known
  let matchedTx: Transactions | null = null;
  if (absAmount !== null) {
    const windowStart = new Date(txTime.getTime() - 5 * 86_400_000);
    const windowEnd = new Date(txTime.getTime() + 5 * 86_400_000);
    const candidates = await Transactions.findAll({
      where: {
        userId: webhook.userId,
        transactionType: TRANSACTION_TYPES.expense,
        time: { [Op.gte]: windowStart, [Op.lte]: windowEnd },
      },
      attributes: ['id', 'amount', 'currencyCode', 'isPlanned', 'time'],
      order: [['time', 'DESC']],
      limit: 50,
    });

    const tol = Math.max(0.5, absAmount * 0.01);
    for (const candidate of candidates) {
      const sameCurrency = candidate.currencyCode.toUpperCase() === currencyCode.toUpperCase();
      if (!sameCurrency) continue;
      if (Math.abs(Math.abs(candidate.amount.toNumber()) - absAmount) <= tol) {
        const attCount = await TransactionAttachments.count({ where: { transactionId: candidate.id } });
        if (attCount < ATTACHMENTS_MAX_PER_TRANSACTION) {
          matchedTx = candidate;
          break;
        }
      }
    }
  }

  if (matchedTx) {
    const attachment = await uploadAttachment({
      userId: webhook.userId,
      transactionId: matchedTx.id,
      filename,
      bytes,
    });

    if (autoExtract !== false) {
      void autoExtractReceiptItemsForAttachment({
        userId: webhook.userId,
        attachmentId: attachment.id,
        transactionId: matchedTx.id,
      });
    }

    webhook.lastTriggeredAt = new Date();
    webhook.lastStatus = 'receipt_attached';
    webhook.lastPayloadSummary = `${filename} -> attached (${absAmount ?? '?'} ${currencyCode})`.slice(0, 480);
    await webhook.save();

    return {
      status: 'attached',
      transactionId: matchedTx.id,
      attachmentId: attachment.id,
      matchedExisting: true,
      isPlanned: Boolean(matchedTx.isPlanned),
      mimeType,
      filename,
    };
  }

  // Otherwise create a safe planned placeholder transaction so balances aren't corrupted
  const isSyncedAccount = defaultAccount.type !== ACCOUNT_TYPES.system;
  const saveAsPlanned = absAmount === null ? true : isSyncedAccount && webhook.saveAsPlannedOnSynced;
  const isCrossCurrency = currencyCode.toUpperCase() !== defaultAccount.currencyCode.toUpperCase();

  const noteParts = [
    '[Email Receipt]',
    subject?.trim(),
    sender?.trim() ? `(${sender.trim()})` : null,
    !subject?.trim() ? filename : null,
  ].filter(Boolean);

  const [createdTx] = await createTransaction({
    userId: webhook.userId,
    accountId: defaultAccount.id,
    amount: Money.fromDecimal(absAmount ?? 0),
    transactionType: TRANSACTION_TYPES.expense,
    paymentType: PAYMENT_TYPES.bankTransfer,
    transferNature: TRANSACTION_TRANSFER_NATURE.not_transfer,
    time: txTime,
    note: noteParts.join(' ').slice(0, 480),
    rawMerchantName: sender?.trim() || parsedFromSubject.merchant || null,
    externalReference,
    isPlanned: saveAsPlanned,
    ...(isCrossCurrency
      ? {
          originalAmount: Money.fromDecimal(absAmount ?? 0),
          originalCurrencyCode: currencyCode.toUpperCase(),
        }
      : {}),
  });

  const attachment = await uploadAttachment({
    userId: webhook.userId,
    transactionId: createdTx.id,
    filename,
    bytes,
  });

  if (autoExtract !== false) {
    void autoExtractReceiptItemsForAttachment({
      userId: webhook.userId,
      attachmentId: attachment.id,
      transactionId: createdTx.id,
    });
  }

  webhook.lastTriggeredAt = new Date();
  webhook.lastStatus = 'receipt_created';
  webhook.lastPayloadSummary = `${filename}${absAmount !== null ? ` (${absAmount} ${currencyCode})` : ' (pending amount)'}`.slice(
    0,
    480,
  );
  await webhook.save();

  return {
    status: 'created',
    transactionId: createdTx.id,
    attachmentId: attachment.id,
    matchedExisting: false,
    isPlanned: saveAsPlanned,
    mimeType,
    filename,
  };
};
