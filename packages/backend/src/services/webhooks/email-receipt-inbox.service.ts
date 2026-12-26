import {
  type AttachEmailReceiptResult,
  type EmailReceiptCandidateMatch,
  type EmailReceiptStatus,
  type PendingEmailReceiptModel,
  TRANSACTION_TYPES,
} from '@bt/shared/types';
import { NotFoundError, ValidationError } from '@js/errors';
import { logger } from '@js/utils/logger';
import Accounts from '@models/accounts.model';
import Payees from '@models/payees.model';
import PendingEmailReceipts from '@models/pending-email-receipts.model';
import ReceiptItems from '@models/receipt-items.model';
import TransactionAttachments from '@models/transaction-attachments.model';
import { findTransactions } from '@models/transactions-query';
import { uploadAttachment } from '@services/attachments/attachments.service';
import { deleteObject, getObjectStream } from '@services/attachments/storage';
import { withTransaction } from '@services/common/with-transaction';
import {
  extractItemsFromAttachment,
  saveTransactionReceiptItems,
} from '@services/receipt-items/receipt-items.service';
import { getAccessibleAccountIdsForUser } from '@services/sharing/auth/get-accessible-account-ids.service';
import type { Readable } from 'node:stream';
import { Op, Transaction, type WhereOptions, col, fn } from 'sequelize';

import { extractInvoiceAmountFromPdf } from './extract-pdf-invoice-amount';

const attemptedPdfBackfillIds = new Set<string>();
const MAX_ATTEMPTED_PDF_BACKFILL_IDS = 1000;
const MAX_PDF_BACKFILL_PER_LIST = 12;

const recordAttemptedPdfBackfill = (id: string): void => {
  if (attemptedPdfBackfillIds.has(id)) {
    attemptedPdfBackfillIds.delete(id);
  }
  attemptedPdfBackfillIds.add(id);
  while (attemptedPdfBackfillIds.size > MAX_ATTEMPTED_PDF_BACKFILL_IDS) {
    const oldest = attemptedPdfBackfillIds.values().next().value;
    if (oldest === undefined) break;
    attemptedPdfBackfillIds.delete(oldest);
  }
};

/** Kept outside `STORAGE_KEY_PATTERN` so the attachment orphan sweep never deletes inbox blobs. */
export const emailInboxStorageKey = ({ userId, id }: { userId: number; id: string }): string =>
  `email-inbox/${userId}/${id}`;

const STOP_WORDS = new Set([
  'noreply',
  'no-reply',
  'donotreply',
  'info',
  'hello',
  'support',
  'help',
  'billing',
  'invoice',
  'invoices',
  'receipt',
  'receipts',
  'order',
  'orders',
  'mail',
  'email',
  'admin',
  'sales',
  'shop',
  'store',
  'online',
  'segito',
  'ugyfelszolgalat',
  'szamla',
  'szamlazas',
  'nyugta',
  'rendeles',
  'csoport',
  'sikeres',
  'koszonjuk',
  'megrendeles',
  'fizetes',
  'dolgozunk',
  'rajta',
  'gmail',
  'outlook',
  'hotmail',
  'proton',
  'protonmail',
  'yahoo',
  'icloud',
  'com',
  'net',
  'org',
  'hu',
  'eu',
  'de',
  'at',
  'co',
  'uk',
]);

const stripAccentsLower = (raw: string): string =>
  raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

const extractBrandTokens = ({
  sender,
  subject,
  filename,
}: {
  sender: string | null;
  subject: string | null;
  filename?: string | null;
}): string[] => {
  const tokens = new Set<string>();
  const addWords = (text: string) => {
    for (const part of stripAccentsLower(text).split(/[^a-z0-9]+/)) {
      if (part.length >= 3 && !STOP_WORDS.has(part) && !/^\d+$/.test(part)) {
        tokens.add(part);
      }
    }
  };

  if (sender) {
    const emailMatch = sender.match(/<([^>]+)>/);
    const addr = emailMatch ? emailMatch[1]! : sender;
    const atIndex = addr.lastIndexOf('@');
    if (atIndex !== -1) {
      const domain = addr.slice(atIndex + 1).replace(/[>\s].*$/, '');
      const domainParts = stripAccentsLower(domain).split('.');
      for (const part of domainParts) {
        if (part.length >= 3 && !STOP_WORDS.has(part)) {
          tokens.add(part);
        }
      }
    }
    const displayName = emailMatch ? sender.slice(0, sender.indexOf('<')) : '';
    if (displayName.trim()) {
      addWords(displayName);
    }
  }

  if (subject) {
    addWords(subject);
  }

  if (filename) {
    const withoutExt = filename.replace(/\.[a-z0-9]{2,5}$/i, '');
    addWords(withoutExt);
  }

  return Array.from(tokens).slice(0, 16);
};

const toIso = (val: Date | string | null | undefined): string | null => {
  if (!val) return null;
  return val instanceof Date ? val.toISOString() : String(val);
};

const toNum = (val: string | number | null | undefined): number | null => {
  if (val === null || val === undefined) return null;
  const parsed = Number(val);
  return Number.isFinite(parsed) ? parsed : null;
};

const streamToBuffer = async (stream: Readable): Promise<Buffer> => {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
};

const serializeReceipt = ({
  row,
  candidates = [],
}: {
  row: PendingEmailReceipts;
  candidates?: EmailReceiptCandidateMatch[];
}): PendingEmailReceiptModel => ({
  id: row.id,
  status: row.status,
  filename: row.filename,
  mimeType: row.mimeType,
  size: row.size,
  subject: row.subject ?? null,
  sender: row.sender ?? null,
  emailDate: toIso(row.emailDate) ?? new Date().toISOString(),
  parsedAmount: toNum(row.parsedAmount),
  parsedCurrencyCode: row.parsedCurrencyCode ?? null,
  attachedTransactionId: row.attachedTransactionId ?? null,
  attachedAttachmentId: row.attachedAttachmentId ?? null,
  processedAt: toIso(row.processedAt),
  createdAt: toIso(row.createdAt) ?? new Date().toISOString(),
  candidates,
});

const fetchAttachmentCounts = async (txIds: string[]): Promise<Map<string, number>> => {
  const counts = new Map<string, number>();
  if (!txIds.length) return counts;
  const rows = (await TransactionAttachments.findAll({
    attributes: ['transactionId', [fn('COUNT', col('id')), 'count']],
    where: { transactionId: { [Op.in]: txIds } },
    group: ['transactionId'],
    raw: true,
  })) as unknown as Array<{ transactionId: string; count: string | number }>;
  for (const r of rows) {
    counts.set(String(r.transactionId), Number(r.count));
  }
  return counts;
};

interface FlatExpenseTx {
  id: string;
  time: Date | string;
  amount: string | number;
  currencyCode: string;
  note: string | null;
  payeeId: string | null;
  accountId: string | null;
}

const loadFlatExpensesAndLookups = async ({
  userId,
  minDate,
  maxDate,
}: {
  userId: number;
  minDate?: Date;
  maxDate?: Date;
}): Promise<{
  txs: FlatExpenseTx[];
  payeeNames: Map<string, string>;
  accountNames: Map<string, string>;
}> => {
  const accessibleAccountIds = await getAccessibleAccountIdsForUser({ userId });
  if (accessibleAccountIds.length === 0) {
    return { txs: [], payeeNames: new Map(), accountNames: new Map() };
  }

  const baseWhere: WhereOptions = {
    accountId: { [Op.in]: accessibleAccountIds },
    transactionType: TRANSACTION_TYPES.expense,
  };
  const where: WhereOptions =
    minDate && maxDate
      ? {
          ...baseWhere,
          time: { [Op.gte]: minDate, [Op.lte]: maxDate },
        }
      : baseWhere;

  const [txs, payees, accounts] = await Promise.all([
    findTransactions({
      planned: 'exclude',
      access: 'unscoped-internal',
      balanceAdjustments: 'exclude',
      transfers: 'exclude',
      completeness: { cap: { limit: 15000, onTruncated: 'log', context: { userId } } },
      where,
      attributes: ['id', 'time', 'amount', 'currencyCode', 'note', 'payeeId', 'accountId'],
      order: [['time', 'DESC']],
      raw: true,
    }) as unknown as Promise<FlatExpenseTx[]>,
    Payees.findAll({
      where: { userId },
      attributes: ['id', 'name'],
      raw: true,
    }) as unknown as Promise<Array<{ id: string; name: string }>>,
    Accounts.findAll({
      where: { id: { [Op.in]: accessibleAccountIds } },
      attributes: ['id', 'name'],
      raw: true,
    }) as unknown as Promise<Array<{ id: string; name: string }>>,
  ]);

  const payeeNames = new Map<string, string>();
  for (const p of payees) payeeNames.set(String(p.id), p.name);

  const accountNames = new Map<string, string>();
  for (const a of accounts) accountNames.set(String(a.id), a.name);

  return { txs, payeeNames, accountNames };
};

const scoreTransactionForReceipt = ({
  receipt,
  tokens,
  tx,
  payeeName,
  accountName,
  attachmentCount,
}: {
  receipt: PendingEmailReceipts;
  tokens: string[];
  tx: FlatExpenseTx;
  payeeName: string | null;
  accountName: string | null;
  attachmentCount: number;
}): EmailReceiptCandidateMatch => {
  const reasons: EmailReceiptCandidateMatch['matchReasons'] = [];
  let score = 0;

  const parsedAmount = toNum(receipt.parsedAmount);
  const absTxAmount = Math.abs(Number(tx.amount));
  const parsedCurr = receipt.parsedCurrencyCode?.toUpperCase() ?? null;
  const txCurr = tx.currencyCode.toUpperCase();

  if (parsedAmount !== null && parsedAmount > 0 && (!parsedCurr || parsedCurr === txCurr)) {
    const diff = Math.abs(absTxAmount - Math.abs(parsedAmount));
    if (diff <= Math.max(0.5, Math.abs(parsedAmount) * 0.005)) {
      score += 60;
      reasons.push('exact_amount');
    } else if (diff <= Math.max(5, Math.abs(parsedAmount) * 0.05)) {
      score += 30;
      reasons.push('near_amount');
    }
  }

  const haystack = stripAccentsLower(`${payeeName ?? ''} ${tx.note ?? ''}`);
  if (haystack.trim() && tokens.length) {
    const payeeWords = stripAccentsLower(payeeName ?? '')
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
    const matched = tokens.some((tok) => {
      if (haystack.includes(tok)) return true;
      return payeeWords.some((pw) => tok.includes(pw) || pw.includes(tok));
    });
    if (matched) {
      score += 45;
      reasons.push('store_match');
    }
  }

  const emailTime = receipt.emailDate instanceof Date ? receipt.emailDate.getTime() : Date.parse(String(receipt.emailDate));
  const txTime = tx.time instanceof Date ? tx.time.getTime() : Date.parse(String(tx.time));
  const daysApart = Number.isFinite(emailTime) && Number.isFinite(txTime) ? Math.abs(emailTime - txTime) / 86_400_000 : 99;
  if (daysApart <= 2) {
    score += 20;
    reasons.push('date_close');
  } else if (daysApart <= 5) {
    score += 12;
    reasons.push('date_close');
  } else if (daysApart <= 10) {
    score += 5;
  }

  if (attachmentCount > 0) {
    score -= 15;
  }

  return {
    transactionId: tx.id as EmailReceiptCandidateMatch['transactionId'],
    time: toIso(tx.time) ?? new Date().toISOString(),
    amount: absTxAmount,
    currencyCode: tx.currencyCode,
    payeeName,
    accountName,
    note: tx.note?.trim() || null,
    attachmentCount,
    score,
    matchReasons: reasons,
  };
};

export const listPendingEmailReceipts = async ({
  userId,
  status = 'pending',
}: {
  userId: number;
  status?: EmailReceiptStatus | 'all';
}): Promise<PendingEmailReceiptModel[]> => {
  const where: WhereOptions = status === 'all' ? { userId } : { userId, status };

  const rows = await PendingEmailReceipts.findAll({
    where,
    order: [
      ['emailDate', 'DESC'],
      ['createdAt', 'DESC'],
    ],
    limit: 200,
  });

  if (!rows.length) return [];

  const pendingRows = rows.filter((r) => r.status === 'pending');

  // Lazily parse payable totals from existing pending PDFs (capped per request, persisted once to DB).
  const pdfsNeedingAmount = pendingRows
    .filter(
      (r) =>
        r.mimeType === 'application/pdf' &&
        r.storageKey &&
        r.parsedAmount == null &&
        !attemptedPdfBackfillIds.has(String(r.id)),
    )
    .slice(0, MAX_PDF_BACKFILL_PER_LIST);

  for (const row of pdfsNeedingAmount) {
    try {
      const stream = await getObjectStream({ key: row.storageKey! });
      const bytes = await streamToBuffer(stream);
      recordAttemptedPdfBackfill(String(row.id));
      const pdfTotal = await extractInvoiceAmountFromPdf(bytes);
      if (pdfTotal) {
        await row.update({
          parsedAmount: pdfTotal.amount,
          parsedCurrencyCode: pdfTotal.currencyCode ?? row.parsedCurrencyCode ?? null,
        });
      }
    } catch (err) {
      logger.warn('[Email Inbox] PDF amount backfill failed', {
        receiptId: row.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  let candidatesPool: FlatExpenseTx[] = [];
  let payeeNames = new Map<string, string>();
  let accountNames = new Map<string, string>();
  let attCounts = new Map<string, number>();

  if (pendingRows.length > 0) {
    const timestamps = pendingRows.map((r) =>
      r.emailDate instanceof Date ? r.emailDate.getTime() : Date.parse(String(r.emailDate)),
    );
    const minTs = Math.min(...timestamps) - 14 * 86_400_000;
    const maxTs = Math.max(...timestamps) + 7 * 86_400_000;

    // Flat query without a 500-row cap so older 2024/2025 emails still see their matching transactions.
    const pool = await loadFlatExpensesAndLookups({
      userId,
      minDate: new Date(minTs),
      maxDate: new Date(maxTs),
    });
    candidatesPool = pool.txs;
    payeeNames = pool.payeeNames;
    accountNames = pool.accountNames;
  }

  const candidateIdsToCount = new Set<string>();
  const prelimByReceipt = new Map<string, EmailReceiptCandidateMatch[]>();

  for (const row of pendingRows) {
    if (!candidatesPool.length) continue;
    const tokens = extractBrandTokens({ sender: row.sender, subject: row.subject, filename: row.filename });
    const emailTs = row.emailDate instanceof Date ? row.emailDate.getTime() : Date.parse(String(row.emailDate));
    const winStart = emailTs - 14 * 86_400_000;
    const winEnd = emailTs + 7 * 86_400_000;

    const ranked = candidatesPool
      .filter((tx) => {
        const t = tx.time instanceof Date ? tx.time.getTime() : Date.parse(String(tx.time));
        return t >= winStart && t <= winEnd;
      })
      .map((tx) =>
        scoreTransactionForReceipt({
          receipt: row,
          tokens,
          tx,
          payeeName: tx.payeeId ? (payeeNames.get(String(tx.payeeId)) ?? null) : null,
          accountName: tx.accountId ? (accountNames.get(String(tx.accountId)) ?? null) : null,
          attachmentCount: 0,
        }),
      )
      // Require an actual store or amount signal — never suggest random unrelated stores on date alone.
      .filter((c) => c.matchReasons.some((reason) => reason !== 'date_close'))
      .sort((a, b) => b.score - a.score || b.time.localeCompare(a.time))
      .slice(0, 5);

    prelimByReceipt.set(String(row.id), ranked);
    for (const c of ranked) candidateIdsToCount.add(String(c.transactionId));
  }

  if (candidateIdsToCount.size > 0) {
    attCounts = await fetchAttachmentCounts(Array.from(candidateIdsToCount));
  }

  return rows.map((row) => {
    const prelim = prelimByReceipt.get(String(row.id));
    if (row.status !== 'pending' || !prelim) {
      return serializeReceipt({ row });
    }
    const candidates = prelim
      .map((c) => {
        const attachmentCount = attCounts.get(String(c.transactionId)) ?? 0;
        return {
          ...c,
          attachmentCount,
          score: attachmentCount > 0 ? c.score - 15 : c.score,
        };
      })
      .sort((a, b) => b.score - a.score || b.time.localeCompare(a.time));
    return serializeReceipt({ row, candidates });
  });
};

export const searchEmailInboxTransactions = async ({
  userId,
  query,
  aroundDate,
}: {
  userId: number;
  query?: string;
  aroundDate?: string;
}): Promise<EmailReceiptCandidateMatch[]> => {
  const q = query?.trim() ?? '';
  const aroundMs = aroundDate && !Number.isNaN(Date.parse(aroundDate)) ? Date.parse(aroundDate) : null;

  const { txs, payeeNames, accountNames } = await loadFlatExpensesAndLookups({ userId });

  let filtered = txs;
  if (q) {
    const terms = stripAccentsLower(q).split(/\s+/).filter(Boolean);
    const numQuery = Number(q.replace(/[\s\u00A0]/g, '').replace(',', '.'));
    const hasSingleNumeric = terms.length === 1 && Number.isFinite(numQuery) && numQuery > 0;

    filtered = txs.filter((tx) => {
      const payeeName = tx.payeeId ? (payeeNames.get(String(tx.payeeId)) ?? '') : '';
      const accountName = tx.accountId ? (accountNames.get(String(tx.accountId)) ?? '') : '';
      const dateStr = toIso(tx.time)?.slice(0, 10) ?? '';
      const absAmount = Math.abs(Number(tx.amount));
      const amountStr = String(Math.round(absAmount));
      const hay = stripAccentsLower(`${payeeName} ${tx.note ?? ''} ${accountName} ${dateStr} ${amountStr}`);

      if (hasSingleNumeric && Math.abs(absAmount - numQuery) <= Math.max(1, numQuery * 0.01)) {
        return true;
      }
      return terms.every((term) => hay.includes(term));
    });
  }

  if (aroundMs !== null) {
    filtered = [...filtered].sort((a, b) => {
      const ta = a.time instanceof Date ? a.time.getTime() : Date.parse(String(a.time));
      const tb = b.time instanceof Date ? b.time.getTime() : Date.parse(String(b.time));
      return Math.abs(ta - aroundMs) - Math.abs(tb - aroundMs);
    });
  }

  const sliced = filtered.slice(0, 40);
  const attCounts = await fetchAttachmentCounts(sliced.map((tx) => String(tx.id)));

  return sliced.map((tx) => ({
    transactionId: tx.id as EmailReceiptCandidateMatch['transactionId'],
    time: toIso(tx.time) ?? new Date().toISOString(),
    amount: Math.abs(Number(tx.amount)),
    currencyCode: tx.currencyCode,
    payeeName: tx.payeeId ? (payeeNames.get(String(tx.payeeId)) ?? null) : null,
    accountName: tx.accountId ? (accountNames.get(String(tx.accountId)) ?? null) : null,
    note: tx.note?.trim() || null,
    attachmentCount: attCounts.get(String(tx.id)) ?? 0,
    score: 0,
    matchReasons: [],
  }));
};

export const getPendingEmailReceiptFile = async ({
  userId,
  id,
}: {
  userId: number;
  id: string;
}): Promise<{ receipt: PendingEmailReceipts; stream: Readable }> => {
  const receipt = await PendingEmailReceipts.findOne({ where: { id, userId } });
  if (!receipt || !receipt.storageKey) {
    throw new NotFoundError({ message: 'Email receipt file not found or already processed.' });
  }
  const stream = await getObjectStream({ key: receipt.storageKey });
  return { receipt, stream };
};

const triggerForcedReceiptExtract = async ({
  userId,
  attachmentId,
  transactionId,
}: {
  userId: number;
  attachmentId: string;
  transactionId: string;
}): Promise<void> => {
  try {
    const existingCount = await ReceiptItems.count({ where: { transactionId } });
    if (existingCount > 0) return;

    const typedAttachmentId = attachmentId as Parameters<typeof extractItemsFromAttachment>[0]['attachmentId'];
    const typedTransactionId = transactionId as Parameters<typeof saveTransactionReceiptItems>[0]['transactionId'];

    const result = await extractItemsFromAttachment({ userId, attachmentId: typedAttachmentId });
    if (!result.items.length) return;

    await saveTransactionReceiptItems({
      userId,
      transactionId: typedTransactionId,
      attachmentId: typedAttachmentId,
      items: result.items.map((item) => ({
        rawName: item.rawName,
        productId: item.suggestedProductId,
        newProductName: item.suggestedProductId ? null : item.suggestedProductName,
        defaultUnit: item.normalizedUnit,
        categoryId: item.suggestedCategoryId,
        brand: item.brand,
        quantity: item.quantity,
        unit: item.unit,
        packageSize: item.packageSize ?? null,
        packageUnit: item.packageUnit ?? null,
        normalizedQuantity: item.normalizedQuantity,
        normalizedUnit: item.normalizedUnit,
        unitPrice: item.unitPrice,
        totalPrice: item.totalPrice,
        originalUnitPrice: item.originalUnitPrice,
        originalTotalPrice: item.originalTotalPrice,
        discountAmount: item.discountAmount,
        position: item.position,
      })),
    });
  } catch (err) {
    logger.warn('[Email Inbox] Forced receipt item extraction failed', {
      userId,
      attachmentId,
      transactionId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};

const STALE_CLAIM_MS = 5 * 60_000;

const claimPendingReceiptForAttach = withTransaction(
  async ({ userId, id }: { userId: number; id: string }): Promise<{ oldKey: string; filename: string }> => {
    const receipt = await PendingEmailReceipts.findOne({
      where: { id, userId },
      lock: Transaction.LOCK.UPDATE,
    });
    if (!receipt) {
      throw new NotFoundError({ message: 'Email receipt not found.' });
    }
    const isStaleClaim =
      receipt.processedAt !== null && Date.now() - new Date(receipt.processedAt).getTime() > STALE_CLAIM_MS;
    if (receipt.status !== 'pending' || !receipt.storageKey || (receipt.processedAt !== null && !isStaleClaim)) {
      throw new ValidationError({ message: 'This email receipt has already been processed.' });
    }

    await receipt.update({ processedAt: new Date() });
    return { oldKey: receipt.storageKey, filename: receipt.filename };
  },
);

const finalizePendingReceiptAttach = withTransaction(
  async ({
    userId,
    id,
    transactionId,
    attachmentId,
  }: {
    userId: number;
    id: string;
    transactionId: string;
    attachmentId: string;
  }): Promise<PendingEmailReceipts> => {
    const receipt = await PendingEmailReceipts.findOne({
      where: { id, userId },
      lock: Transaction.LOCK.UPDATE,
    });
    if (!receipt || receipt.status !== 'pending') {
      throw new ValidationError({ message: 'This email receipt has already been processed.' });
    }

    await receipt.update({
      status: 'attached',
      attachedTransactionId: transactionId,
      attachedAttachmentId: attachmentId,
      processedAt: new Date(),
      storageKey: null,
    });
    return receipt;
  },
);

export const attachPendingEmailReceipt = async ({
  userId,
  id,
  transactionId,
  triggerExtract = false,
}: {
  userId: number;
  id: string;
  transactionId: string;
  triggerExtract?: boolean;
}): Promise<AttachEmailReceiptResult> => {
  // Phase 1: short FOR UPDATE lock to claim the row, then release before S3 I/O.
  const { oldKey, filename } = await claimPendingReceiptForAttach({ userId, id });

  let attachment: Awaited<ReturnType<typeof uploadAttachment>>;
  try {
    // Phase 2: copy blob outside the DB transaction.
    const stream = await getObjectStream({ key: oldKey });
    const bytes = await streamToBuffer(stream);

    attachment = await uploadAttachment({
      userId,
      transactionId,
      filename,
      bytes,
    });
  } catch (err) {
    await PendingEmailReceipts.update(
      { processedAt: null },
      { where: { id, userId, status: 'pending' } },
    ).catch(() => undefined);
    throw err;
  }

  // Phase 3: finalize DB state in a short transaction.
  const receipt = await finalizePendingReceiptAttach({
    userId,
    id,
    transactionId: attachment.transactionId,
    attachmentId: attachment.id,
  });

  await deleteObject({ key: oldKey }).catch((err) => {
    logger.warn('[Email Inbox] Failed to delete temporary inbox blob after attach', {
      receiptId: id,
      error: err instanceof Error ? err.message : String(err),
    });
  });

  if (triggerExtract) {
    void triggerForcedReceiptExtract({
      userId,
      attachmentId: attachment.id,
      transactionId: attachment.transactionId,
    });
  }

  return {
    receipt: serializeReceipt({ row: receipt }),
    transactionId: attachment.transactionId,
    attachmentId: attachment.id,
  };
};

export const dismissPendingEmailReceipt = async ({
  userId,
  id,
}: {
  userId: number;
  id: string;
}): Promise<PendingEmailReceiptModel> => {
  const receipt = await PendingEmailReceipts.findOne({ where: { id, userId } });
  if (!receipt) {
    throw new NotFoundError({ message: 'Email receipt not found.' });
  }
  if (receipt.status !== 'pending') {
    throw new ValidationError({ message: 'This email receipt has already been processed.' });
  }

  const oldKey = receipt.storageKey;
  const [updatedCount] = await PendingEmailReceipts.update(
    {
      status: 'dismissed',
      processedAt: new Date(),
      storageKey: null,
    },
    { where: { id, userId, status: 'pending' } },
  );
  if (updatedCount === 0) {
    throw new ValidationError({ message: 'This email receipt has already been processed.' });
  }

  await receipt.reload();

  if (oldKey) {
    await deleteObject({ key: oldKey }).catch((err) => {
      logger.warn('[Email Inbox] Failed to delete temporary inbox blob after dismiss', {
        receiptId: id,
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }

  return serializeReceipt({ row: receipt });
};

export const dismissAllPendingEmailReceipts = async ({ userId }: { userId: number }): Promise<{ dismissed: number }> => {
  const rows = await PendingEmailReceipts.findAll({
    where: { userId, status: 'pending' },
    attributes: ['id', 'storageKey'],
  });
  if (!rows.length) return { dismissed: 0 };

  await PendingEmailReceipts.update(
    { status: 'dismissed', processedAt: new Date(), storageKey: null },
    { where: { userId, status: 'pending' } },
  );

  for (const row of rows) {
    if (row.storageKey) {
      await deleteObject({ key: row.storageKey }).catch(() => undefined);
    }
  }

  return { dismissed: rows.length };
};
