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
import TransactionAttachments from '@models/transaction-attachments.model';
import Transactions from '@models/transactions.model';
import { uploadAttachment } from '@services/attachments/attachments.service';
import { deleteObject, getObjectStream } from '@services/attachments/storage';
import { autoExtractReceiptItemsForAttachment } from '@services/receipt-items/receipt-items.service';
import type { Readable } from 'node:stream';
import { Op, type WhereOptions, col, fn } from 'sequelize';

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

const extractBrandTokens = ({ sender, subject }: { sender: string | null; subject: string | null }): string[] => {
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
          // Also match shortened prefix e.g. "mavcsoport" -> "mav" is handled via substring in scorer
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

  return Array.from(tokens).slice(0, 12);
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

const scoreTransactionForReceipt = ({
  receipt,
  tokens,
  tx,
  attachmentCount,
}: {
  receipt: PendingEmailReceipts;
  tokens: string[];
  tx: Transactions;
  attachmentCount: number;
}): EmailReceiptCandidateMatch => {
  const reasons: EmailReceiptCandidateMatch['matchReasons'] = [];
  let score = 0;

  const parsedAmount = toNum(receipt.parsedAmount);
  const absTxAmount = Math.abs(tx.amount.toNumber());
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

  const haystack = stripAccentsLower(`${tx.payee?.name ?? ''} ${tx.note ?? ''}`);
  if (haystack.trim() && tokens.length) {
    const matched = tokens.some((tok) => {
      if (haystack.includes(tok)) return true;
      // Handle e.g. sender domain "mavcsoport" vs payee "MÁV"
      const payeeWords = stripAccentsLower(tx.payee?.name ?? '')
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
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
    transactionId: tx.id,
    time: toIso(tx.time) ?? new Date().toISOString(),
    amount: absTxAmount,
    currencyCode: tx.currencyCode,
    payeeName: tx.payee?.name ?? null,
    accountName: tx.account?.name ?? null,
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
  let candidatesPool: Transactions[] = [];
  let attCounts = new Map<string, number>();

  if (pendingRows.length > 0) {
    const timestamps = pendingRows.map((r) =>
      r.emailDate instanceof Date ? r.emailDate.getTime() : Date.parse(String(r.emailDate)),
    );
    const minTs = Math.min(...timestamps) - 14 * 86_400_000;
    const maxTs = Math.max(...timestamps) + 7 * 86_400_000;

    candidatesPool = await Transactions.findAll({
      where: {
        userId,
        transactionType: TRANSACTION_TYPES.expense,
        time: { [Op.gte]: new Date(minTs), [Op.lte]: new Date(maxTs) },
      },
      attributes: ['id', 'time', 'amount', 'currencyCode', 'note', 'payeeId', 'accountId', 'isPlanned'],
      include: [
        { model: Payees, as: 'payee', attributes: ['id', 'name'], required: false },
        { model: Accounts, as: 'account', attributes: ['id', 'name'], required: false },
      ],
      order: [['time', 'DESC']],
      limit: 500,
    });

    attCounts = await fetchAttachmentCounts(candidatesPool.map((tx) => String(tx.id)));
  }

  return rows.map((row) => {
    if (row.status !== 'pending' || !candidatesPool.length) {
      return serializeReceipt({ row });
    }
    const tokens = extractBrandTokens({ sender: row.sender, subject: row.subject });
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
          attachmentCount: attCounts.get(String(tx.id)) ?? 0,
        }),
      )
      .filter((c) => c.score >= 12)
      .sort((a, b) => b.score - a.score || b.time.localeCompare(a.time))
      .slice(0, 5);

    return serializeReceipt({ row, candidates: ranked });
  });
};

export const searchEmailInboxTransactions = async ({
  userId,
  query,
}: {
  userId: number;
  query?: string;
}): Promise<EmailReceiptCandidateMatch[]> => {
  const q = query?.trim() ?? '';
  const where: WhereOptions = {
    userId,
    transactionType: TRANSACTION_TYPES.expense,
  };

  const txs = await Transactions.findAll({
    where,
    attributes: ['id', 'time', 'amount', 'currencyCode', 'note', 'payeeId', 'accountId'],
    include: [
      { model: Payees, as: 'payee', attributes: ['id', 'name'], required: false },
      { model: Accounts, as: 'account', attributes: ['id', 'name'], required: false },
    ],
    order: [['time', 'DESC']],
    limit: q ? 300 : 40,
  });

  let filtered = txs;
  if (q) {
    const qNorm = stripAccentsLower(q);
    const numQuery = Number(q.replace(/[\s\u00A0]/g, '').replace(',', '.'));
    const hasNumeric = Number.isFinite(numQuery) && numQuery > 0;

    filtered = txs.filter((tx) => {
      const hay = stripAccentsLower(`${tx.payee?.name ?? ''} ${tx.note ?? ''} ${tx.account?.name ?? ''}`);
      if (hay.includes(qNorm)) return true;
      if (hasNumeric && Math.abs(Math.abs(tx.amount.toNumber()) - numQuery) <= Math.max(1, numQuery * 0.01)) {
        return true;
      }
      return false;
    });
  }

  const sliced = filtered.slice(0, 30);
  const attCounts = await fetchAttachmentCounts(sliced.map((tx) => String(tx.id)));

  return sliced.map((tx) => ({
    transactionId: tx.id,
    time: toIso(tx.time) ?? new Date().toISOString(),
    amount: Math.abs(tx.amount.toNumber()),
    currencyCode: tx.currencyCode,
    payeeName: tx.payee?.name ?? null,
    accountName: tx.account?.name ?? null,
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
  const receipt = await PendingEmailReceipts.findOne({ where: { id, userId } });
  if (!receipt) {
    throw new NotFoundError({ message: 'Email receipt not found.' });
  }
  if (receipt.status !== 'pending' || !receipt.storageKey) {
    throw new ValidationError({ message: 'This email receipt has already been processed.' });
  }

  const oldKey = receipt.storageKey;
  const stream = await getObjectStream({ key: oldKey });
  const bytes = await streamToBuffer(stream);

  const attachment = await uploadAttachment({
    userId,
    transactionId,
    filename: receipt.filename,
    bytes,
  });

  await receipt.update({
    status: 'attached',
    attachedTransactionId: attachment.transactionId,
    attachedAttachmentId: attachment.id,
    processedAt: new Date(),
    storageKey: null,
  });

  await deleteObject({ key: oldKey }).catch((err) => {
    logger.warn('[Email Inbox] Failed to delete temporary inbox blob after attach', {
      receiptId: id,
      error: err instanceof Error ? err.message : String(err),
    });
  });

  if (triggerExtract) {
    void autoExtractReceiptItemsForAttachment({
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

  const oldKey = receipt.storageKey;
  await receipt.update({
    status: 'dismissed',
    processedAt: new Date(),
    storageKey: null,
  });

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
