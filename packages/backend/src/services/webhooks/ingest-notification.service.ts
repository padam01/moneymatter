import {
  ACCOUNT_CATEGORIES,
  ACCOUNT_STATUSES,
  ACCOUNT_TYPES,
  type CreateTransactionWebhookPayload,
  type CreateTransactionWebhookResponse,
  PAYMENT_TYPES,
  type RecordId,
  TRANSACTION_TRANSFER_NATURE,
  TRANSACTION_TYPES,
  type TransactionWebhookInfo,
  type UpdateTransactionWebhookPayload,
  type WebhookIngestResult,
} from '@bt/shared/types';
import { getCurrencyDecimals } from '@common/lib/currency-precision';
import { Money } from '@common/types/money';
import { BadRequestError, ConflictError, NotFoundError, Unauthorized } from '@js/errors';
import Accounts from '@models/accounts.model';
import Payees from '@models/payees.model';
import TransactionWebhooks from '@models/transaction-webhooks.model';
import { findOneTransaction } from '@models/transactions-query';
import type Transactions from '@models/transactions.model';
import { calculateRefAmount } from '@services/calculate-ref-amount.service';
import { isBaseCurrencyChangeLocked } from '@services/currencies/base-currency-lock';
import { normalizePayeeName } from '@services/payees/normalize-name';
import { createTransaction } from '@services/transactions/create-transaction';
import crypto from 'node:crypto';
import { Op, UniqueConstraintError } from 'sequelize';
import { z } from 'zod';

export const hashToken = (token: string): string => crypto.createHash('sha256').update(token).digest('hex');

const generateSecretToken = (): { rawToken: string; tokenHash: string; tokenPrefix: string } => {
  const rawToken = crypto.randomBytes(24).toString('base64url');
  return {
    rawToken,
    tokenHash: hashToken(rawToken),
    tokenPrefix: rawToken.slice(0, 8),
  };
};

const serializeWebhook = (row: TransactionWebhooks): TransactionWebhookInfo => ({
  id: row.id,
  name: row.name,
  tokenPrefix: row.tokenPrefix,
  defaultAccountId: row.defaultAccountId ?? null,
  isEnabled: row.isEnabled,
  saveAsPlannedOnSynced: row.saveAsPlannedOnSynced,
  allowSummaryRead: row.allowSummaryRead,
  summaryFields: row.summaryFields ?? null,
  lastTriggeredAt: row.lastTriggeredAt ? row.lastTriggeredAt.toISOString() : null,
  lastStatus: row.lastStatus ?? null,
  lastPayloadSummary: row.lastPayloadSummary ?? null,
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
});

const buildIngestPath = (rawToken: string): string => `/api/v1/webhooks/ingest/${rawToken}`;
const buildSummaryPath = (rawToken: string): string => `/api/v1/webhooks/summary/${rawToken}`;

export const listTransactionWebhooks = async ({
  userId,
}: {
  userId: number;
}): Promise<TransactionWebhookInfo[]> => {
  const rows = await TransactionWebhooks.findAll({
    where: { userId },
    order: [['createdAt', 'DESC']],
  });
  return rows.map(serializeWebhook);
};

export const createTransactionWebhook = async ({
  userId,
  payload,
}: {
  userId: number;
  payload: CreateTransactionWebhookPayload;
}): Promise<CreateTransactionWebhookResponse> => {
  if (payload.defaultAccountId) {
    const account = await Accounts.findOne({ where: { id: payload.defaultAccountId, userId } });
    if (!account) throw new NotFoundError({ message: 'Default account not found' });
  }

  const { rawToken, tokenHash, tokenPrefix } = generateSecretToken();
  const created = await TransactionWebhooks.create({
    userId,
    name: payload.name?.trim() || 'Apple Pay / iOS Shortcut',
    tokenHash,
    tokenPrefix,
    defaultAccountId: payload.defaultAccountId ?? null,
    isEnabled: true,
    saveAsPlannedOnSynced: payload.saveAsPlannedOnSynced ?? true,
    allowSummaryRead: payload.allowSummaryRead ?? true,
    summaryFields: payload.summaryFields ?? null,
  });

  return {
    webhook: serializeWebhook(created),
    token: rawToken,
    ingestPath: buildIngestPath(rawToken),
    summaryPath: buildSummaryPath(rawToken),
  };
};

export const updateTransactionWebhook = async ({
  userId,
  webhookId,
  payload,
}: {
  userId: number;
  webhookId: string;
  payload: UpdateTransactionWebhookPayload;
}): Promise<TransactionWebhookInfo> => {
  const webhook = await TransactionWebhooks.findOne({ where: { id: webhookId, userId } });
  if (!webhook) throw new NotFoundError({ message: 'Webhook not found' });

  if (payload.defaultAccountId) {
    const account = await Accounts.findOne({ where: { id: payload.defaultAccountId, userId } });
    if (!account) throw new NotFoundError({ message: 'Default account not found' });
  }

  if (payload.name !== undefined) webhook.name = payload.name.trim() || webhook.name;
  if (payload.defaultAccountId !== undefined) webhook.defaultAccountId = payload.defaultAccountId as RecordId | null;
  if (payload.isEnabled !== undefined) webhook.isEnabled = payload.isEnabled;
  if (payload.saveAsPlannedOnSynced !== undefined) webhook.saveAsPlannedOnSynced = payload.saveAsPlannedOnSynced;
  if (payload.allowSummaryRead !== undefined) webhook.allowSummaryRead = payload.allowSummaryRead;
  if (payload.summaryFields !== undefined) webhook.summaryFields = payload.summaryFields;

  await webhook.save();
  return serializeWebhook(webhook);
};

export const rotateTransactionWebhookToken = async ({
  userId,
  webhookId,
}: {
  userId: number;
  webhookId: string;
}): Promise<CreateTransactionWebhookResponse> => {
  const webhook = await TransactionWebhooks.findOne({ where: { id: webhookId, userId } });
  if (!webhook) throw new NotFoundError({ message: 'Webhook not found' });

  const { rawToken, tokenHash, tokenPrefix } = generateSecretToken();
  webhook.tokenHash = tokenHash;
  webhook.tokenPrefix = tokenPrefix;
  await webhook.save();

  return {
    webhook: serializeWebhook(webhook),
    token: rawToken,
    ingestPath: buildIngestPath(rawToken),
    summaryPath: buildSummaryPath(rawToken),
  };
};

export const deleteTransactionWebhook = async ({
  userId,
  webhookId,
}: {
  userId: number;
  webhookId: string;
}): Promise<void> => {
  const deleted = await TransactionWebhooks.destroy({ where: { id: webhookId, userId } });
  if (!deleted) throw new NotFoundError({ message: 'Webhook not found' });
};

// ============================================================================
// Notification & Apple Pay parsing helpers
// ============================================================================

const CURRENCY_ALIASES: Record<string, string> = {
  ft: 'HUF',
  huf: 'HUF',
  forint: 'HUF',
  '€': 'EUR',
  eur: 'EUR',
  '$': 'USD',
  usd: 'USD',
  '£': 'GBP',
  gbp: 'GBP',
  chf: 'CHF',
  pln: 'PLN',
  czk: 'CZK',
  ron: 'RON',
};

export const normalizeCurrency = (raw?: string | null): string | null => {
  if (!raw) return null;
  const key = raw.trim().toLowerCase();
  const aliased = CURRENCY_ALIASES[key];
  if (aliased) return aliased;
  if (/^[a-z]{3}$/.test(key)) return key.toUpperCase();
  return null;
};

export const parseLocalizedNumber = (raw: string): number | null => {
  let cleaned = raw.replace(/[\s\u00A0\u202F]/g, '').replace(/[−–]/g, '-');
  const sign = cleaned.startsWith('-') ? -1 : 1;
  cleaned = cleaned.replace(/^[+-]/, '');

  const hasComma = cleaned.includes(',');
  const hasDot = cleaned.includes('.');

  if (hasComma && hasDot) {
    // Whichever separator appears last is the decimal mark.
    if (cleaned.lastIndexOf(',') > cleaned.lastIndexOf('.')) {
      cleaned = cleaned.replace(/\./g, '').replace(',', '.');
    } else {
      cleaned = cleaned.replace(/,/g, '');
    }
  } else if (hasComma) {
    const parts = cleaned.split(',');
    if (parts.length === 2 && parts[1]!.length <= 2) {
      cleaned = `${parts[0]}.${parts[1]}`;
    } else {
      cleaned = cleaned.replace(/,/g, '');
    }
  } else if (hasDot) {
    const parts = cleaned.split('.');
    // e.g. "12.500" -> thousands separator in Hungarian formatting
    if (parts.length > 2 || (parts.length === 2 && parts[1]!.length === 3)) {
      cleaned = cleaned.replace(/\./g, '');
    }
  }

  const parsed = Number(cleaned);
  if (!Number.isFinite(parsed) || parsed === 0) return null;
  return sign * parsed;
};

interface RawIngestInput {
  amount?: string | number | null;
  currency?: string | null;
  merchant?: string | null;
  name?: string | null;
  card?: string | null;
  note?: string | null;
  title?: string | null;
  body?: string | null;
  text?: string | null;
  date?: string | null;
  timestamp?: string | null;
  transactionType?: 'expense' | 'income' | null;
  externalReference?: string | null;
  accountId?: string | null;
  isApplePay?: boolean;
}

const INCOME_KEYWORDS = [
  'jóváírás',
  'jovairas',
  'beérkez',
  'beerkez',
  'kaptál',
  'kaptal',
  'érkezett',
  'erkezett',
  'visszatérítés',
  'visszaterites',
  'received',
  'deposited',
  'refund',
  'credited',
];

const EXPENSE_KEYWORDS = [
  'fizetés',
  'fizetes',
  'vásárlás',
  'vasarlas',
  'terhelés',
  'terheles',
  'levonva',
  'paid',
  'spent',
  'purchase',
  'charged',
  'card payment',
  'debit',
];

export const extractFromText = (
  text: string,
): {
  amount: number | null;
  currencyCode: string | null;
  merchant: string | null;
  transactionType: TRANSACTION_TYPES | null;
} => {
  const normalizedText = text.replace(/\s+/g, ' ').trim();
  const lower = normalizedText.toLowerCase();

  // Pattern 1: "1 250 Ft", "-12,50 EUR", "3.490,00 HUF", "15 €"
  const afterCurrencyMatch = normalizedText.match(
    /([+\-−–]?\s?\d{1,3}(?:[\s.,\u00A0\u202F]\d{3})*(?:[.,]\d{1,2})?|[+\-−–]?\s?\d+(?:[.,]\d{1,2})?)\s*(Ft|HUF|EUR|USD|GBP|CHF|PLN|CZK|RON|€|\$|£)(?![A-Za-z])/i,
  );
  // Pattern 2: "HUF 4 500", "EUR 12.50", "$19.99", "€ 8,90"
  const beforeCurrencyMatch = normalizedText.match(
    /(HUF|EUR|USD|GBP|CHF|PLN|CZK|RON|€|\$|£)\s*([+\-−–]?\s?\d{1,3}(?:[\s.,\u00A0\u202F]\d{3})*(?:[.,]\d{1,2})?|[+\-−–]?\s?\d+(?:[.,]\d{1,2})?)/i,
  );

  let amount: number | null = null;
  let currencyCode: string | null = null;

  if (afterCurrencyMatch) {
    amount = parseLocalizedNumber(afterCurrencyMatch[1]!);
    currencyCode = normalizeCurrency(afterCurrencyMatch[2]);
  } else if (beforeCurrencyMatch) {
    currencyCode = normalizeCurrency(beforeCurrencyMatch[1]);
    amount = parseLocalizedNumber(beforeCurrencyMatch[2]!);
  }

  let transactionType: TRANSACTION_TYPES | null = null;
  if (amount !== null && amount < 0) {
    transactionType = TRANSACTION_TYPES.expense;
  } else if (INCOME_KEYWORDS.some((kw) => lower.includes(kw))) {
    transactionType = TRANSACTION_TYPES.income;
  } else if (EXPENSE_KEYWORDS.some((kw) => lower.includes(kw))) {
    transactionType = TRANSACTION_TYPES.expense;
  }

  // Try extracting merchant after common Hungarian/English prepositions
  let merchant: string | null = null;
  const merchantPatterns = [
    /(?:itt|nál|nél|helyszín|kereskedő)\s*[:-]?\s*([A-Za-zÀ-ÿ0-9 .,'&/-]{2,60})/i,
    /\b(?:at|to|from)\s+([A-Za-zÀ-ÿ0-9 .,'&/-]{2,60})/i,
    /kártyás vásárlás\s*[:-]\s*([A-Za-zÀ-ÿ0-9 .,'&/-]{2,60})/i,
  ];
  for (const regex of merchantPatterns) {
    const match = normalizedText.match(regex);
    if (match?.[1]) {
      const candidate = match[1].replace(/\s+(?:összeg|kártya|dátum|egyenleg|with|on|for).*$/i, '').trim();
      if (candidate.length >= 2) {
        merchant = candidate;
        break;
      }
    }
  }

  return { amount, currencyCode, merchant, transactionType };
};

export const safeTokenEqual = (hashA: string, hashB: string): boolean => {
  const bufA = Buffer.from(hashA, 'hex');
  const bufB = Buffer.from(hashB, 'hex');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
};

export const ingestWebhookTransaction = async ({
  rawToken,
  rawBody,
}: {
  rawToken: string;
  rawBody: unknown;
}): Promise<WebhookIngestResult> => {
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

  if (await isBaseCurrencyChangeLocked({ userId: webhook.userId })) {
    throw new ConflictError({ message: 'Base currency change is currently in progress.' });
  }

  const input: RawIngestInput =
    typeof rawBody === 'string'
      ? { text: rawBody }
      : typeof rawBody === 'object' && rawBody !== null
        ? (rawBody as RawIngestInput)
        : {};

  if (input.accountId !== undefined && input.accountId !== null && input.accountId !== '') {
    if (!z.string().uuid().safeParse(input.accountId).success) {
      throw new BadRequestError({ message: 'Invalid accountId UUID' });
    }
  }

  const combinedText = [input.title, input.body, input.text].filter(Boolean).join(' — ').trim();
  const parsedFromText = combinedText
    ? extractFromText(combinedText)
    : { amount: null, currencyCode: null, merchant: null, transactionType: null };

  let rawAmount: number | null = null;
  let inlineCurrency: string | null = null;

  if (typeof input.amount === 'number' && Number.isFinite(input.amount) && input.amount !== 0) {
    rawAmount = input.amount;
  } else if (typeof input.amount === 'string' && input.amount.trim()) {
    const inlineMatch = extractFromText(input.amount);
    if (inlineMatch.amount !== null) {
      rawAmount = inlineMatch.amount;
      inlineCurrency = inlineMatch.currencyCode;
    } else {
      rawAmount = parseLocalizedNumber(input.amount);
    }
  } else {
    rawAmount = parsedFromText.amount;
  }

  if (rawAmount === null || rawAmount === 0) {
    webhook.lastTriggeredAt = new Date();
    webhook.lastStatus = 'parse_error';
    webhook.lastPayloadSummary = (combinedText || JSON.stringify(input)).slice(0, 480);
    await webhook.save();
    throw new BadRequestError({ message: 'Could not determine transaction amount from webhook payload' });
  }

  const absAmount = Math.abs(rawAmount);
  const merchant = (input.merchant || input.name || parsedFromText.merchant || '').trim() || null;
  const transactionType: TRANSACTION_TYPES =
    input.transactionType === 'income'
      ? TRANSACTION_TYPES.income
      : input.transactionType === 'expense'
        ? TRANSACTION_TYPES.expense
        : parsedFromText.transactionType ?? TRANSACTION_TYPES.expense;

  const accountIdCandidate = input.accountId || webhook.defaultAccountId;
  const account = accountIdCandidate
    ? await Accounts.findOne({
        where: { id: accountIdCandidate, userId: webhook.userId, status: ACCOUNT_STATUSES.active },
      })
    : await Accounts.findOne({
        where: {
          userId: webhook.userId,
          status: ACCOUNT_STATUSES.active,
          accountCategory: {
            [Op.notIn]: [ACCOUNT_CATEGORIES.loan, ACCOUNT_CATEGORIES.vehicle, ACCOUNT_CATEGORIES.asset],
          },
        },
        order: [['id', 'ASC']],
      });

  if (!account) {
    webhook.lastTriggeredAt = new Date();
    webhook.lastStatus = 'no_account';
    webhook.lastPayloadSummary = (combinedText || merchant || '').slice(0, 480);
    await webhook.save();
    throw new NotFoundError({ message: 'No active target account found for webhook' });
  }

  const currencyCode =
    normalizeCurrency(input.currency) ?? inlineCurrency ?? parsedFromText.currencyCode ?? account.currencyCode;

  const rawDate = input.date || input.timestamp;
  const txTime = rawDate && !Number.isNaN(Date.parse(rawDate)) ? new Date(rawDate) : new Date();

  const noteParts = [input.note?.trim(), merchant, input.card ? `(${input.card.trim()})` : null].filter(Boolean);
  const note =
    noteParts.join(' · ') ||
    combinedText.slice(0, 300) ||
    (input.isApplePay ? 'Apple Pay' : 'Webhook transaction');

  const isSyncedAccount = account.type !== ACCOUNT_TYPES.system;
  const saveAsPlanned = isSyncedAccount && webhook.saveAsPlannedOnSynced;
  const normalizedCurrencyCode = currencyCode.toUpperCase();
  const isCrossCurrency = normalizedCurrencyCode !== account.currencyCode.toUpperCase();

  const accountDecimals = await getCurrencyDecimals({ userId: webhook.userId, code: account.currencyCode });
  let accountAmount = Money.fromDecimal(absAmount).round(accountDecimals).toNumber();
  if (isCrossCurrency) {
    try {
      const converted = await calculateRefAmount({
        amount: Money.fromDecimal(absAmount),
        userId: webhook.userId,
        definitionOwnerUserId: webhook.userId,
        baseCode: normalizedCurrencyCode,
        quoteCode: account.currencyCode.toUpperCase(),
        date: txTime,
      });
      accountAmount = converted.round(accountDecimals).toNumber();
    } catch (error) {
      webhook.lastTriggeredAt = new Date();
      webhook.lastStatus = 'fx_error';
      webhook.lastPayloadSummary = `${absAmount} ${normalizedCurrencyCode} -> ${account.currencyCode}`.slice(0, 480);
      await webhook.save();
      throw error;
    }
  }

  // Deduplication: check externalReference or identical amount/type/account within ±30 min
  const windowStart = new Date(txTime.getTime() - 30 * 60_000);
  const windowEnd = new Date(txTime.getTime() + 30 * 60_000);
  const dedupeTolerance = accountDecimals === 0 ? 1 : 10 ** -accountDecimals;

  const findDuplicateTransaction = async () =>
    input.externalReference
      ? findOneTransaction({
          planned: 'include',
          access: { creator: webhook.userId },
          balanceAdjustments: 'include',
          where: { externalReference: input.externalReference },
          attributes: ['id', 'isPlanned'],
        })
      : findOneTransaction({
          planned: 'include',
          access: { creator: webhook.userId },
          balanceAdjustments: 'include',
          where: {
            accountId: account.id,
            transactionType,
            time: { [Op.gte]: windowStart, [Op.lte]: windowEnd },
            amount: {
              [Op.between]: [Math.max(0, accountAmount - dedupeTolerance), accountAmount + dedupeTolerance],
            },
          },
          order: [['time', 'DESC']],
          attributes: ['id', 'amount', 'isPlanned'],
        });

  const buildDuplicateResult = async (dup: { id: string; isPlanned?: boolean | null }): Promise<WebhookIngestResult> => {
    webhook.lastTriggeredAt = new Date();
    webhook.lastStatus = 'duplicate';
    webhook.lastPayloadSummary = `${absAmount} ${currencyCode}${merchant ? ` @ ${merchant}` : ''} (duplicate)`.slice(
      0,
      480,
    );
    await webhook.save();

    return {
      status: 'duplicate',
      transactionId: dup.id,
      isPlanned: Boolean(dup.isPlanned),
      parsed: {
        amount: absAmount,
        currencyCode,
        transactionType: transactionType === TRANSACTION_TYPES.income ? 'income' : 'expense',
        merchant,
        note,
        time: txTime.toISOString(),
      },
    };
  };

  const duplicate = await findDuplicateTransaction();
  if (duplicate) {
    return buildDuplicateResult(duplicate);
  }

  // Case-insensitive payee match
  let matchedPayeeId: RecordId | undefined;
  let matchedCategoryId: RecordId | undefined;
  const normalizedMerchant = merchant ? normalizePayeeName({ raw: merchant }) : '';
  if (normalizedMerchant) {
    const existingPayee = await Payees.findOne({
      where: {
        userId: webhook.userId,
        normalizedName: normalizedMerchant,
      },
      attributes: ['id', 'defaultCategoryId'],
    });
    if (existingPayee) {
      matchedPayeeId = existingPayee.id;
      if (existingPayee.defaultCategoryId) {
        matchedCategoryId = existingPayee.defaultCategoryId;
      }
    }
  }

  let createdTx: Transactions;
  try {
    [createdTx] = await createTransaction({
      userId: webhook.userId,
      accountId: account.id,
      amount: Money.fromDecimal(accountAmount),
      transactionType,
      paymentType: input.isApplePay || input.card ? PAYMENT_TYPES.mobilePayment : PAYMENT_TYPES.bankTransfer,
      transferNature: TRANSACTION_TRANSFER_NATURE.not_transfer,
      time: txTime,
      note,
      rawMerchantName: merchant,
      externalReference: input.externalReference ?? null,
      isPlanned: saveAsPlanned,
      payeeId: matchedPayeeId,
      categoryId: matchedCategoryId,
      ...(isCrossCurrency
        ? {
            originalAmount: Money.fromDecimal(absAmount),
            originalCurrencyCode: normalizedCurrencyCode,
          }
        : {}),
    });
  } catch (error) {
    if (error instanceof UniqueConstraintError) {
      const concurrentDup = await findDuplicateTransaction();
      if (concurrentDup) {
        return buildDuplicateResult(concurrentDup);
      }
    }
    throw error;
  }

  webhook.lastTriggeredAt = new Date();
  webhook.lastStatus = saveAsPlanned ? 'created_planned' : 'created';
  webhook.lastPayloadSummary = `${transactionType === TRANSACTION_TYPES.income ? '+' : '-'}${absAmount} ${currencyCode}${merchant ? ` @ ${merchant}` : ''}`.slice(
    0,
    480,
  );
  await webhook.save();

  return {
    status: 'created',
    transactionId: createdTx.id,
    isPlanned: saveAsPlanned,
    parsed: {
      amount: absAmount,
      currencyCode,
      transactionType: transactionType === TRANSACTION_TYPES.income ? 'income' : 'expense',
      merchant,
      note,
      time: txTime.toISOString(),
    },
  };
};
