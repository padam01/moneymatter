import {
  type DataQualityDuplicatePair,
  type DataQualityProductItem,
  type DataQualityResponse,
  type DataQualityTransferItem,
  type DataQualityTxItem,
  type ProductMissingField,
  TRANSACTION_TRANSFER_NATURE,
  TRANSACTION_TYPES,
} from '@bt/shared/types';
import { toZonedDateString } from '@common/utils/date';
import Accounts from '@models/accounts.model';
import Categories from '@models/categories.model';
import PortfolioTransfers from '@models/investments/portfolio-transfers.model';
import Portfolios from '@models/investments/portfolios.model';
import ProductTags from '@models/product-tags.model';
import Products from '@models/products.model';
import ReceiptItems from '@models/receipt-items.model';
import TransactionSplits from '@models/transaction-splits.model';
import Transactions from '@models/transactions.model';
import { getBaseCurrency } from '@models/users-currencies.model';
import { getUserSettings } from '@services/user-settings/get-user-settings';
import { Op } from 'sequelize';

interface GetDataQualityParams {
  userId: number;
  receiptThreshold?: number;
  strictDuplicates?: boolean;
  excludedCategoryIds?: string[];
  timezone?: string;
}

const normalizeNote = (raw: string | null | undefined): string =>
  (raw ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

const notesMatch = (a: string, b: string): boolean => {
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.length >= 5 && b.length >= 5) {
    return a.includes(b) || b.includes(a);
  }
  return false;
};

interface RawDataQualityTx {
  id: string;
  time: Date | string;
  amount: string | number;
  refAmount: string | number;
  currencyCode: string;
  note: string | null;
  categoryId: string | null;
  accountId: string;
  payeeId: string | null;
  transactionType: string;
}

const mapTx = (
  tx: RawDataQualityTx,
  timezone: string,
  categoryNameMap: Map<string, string>,
  accountNameMap: Map<string, string>,
): DataQualityTxItem => ({
  id: tx.id,
  date: toZonedDateString({ date: new Date(tx.time), timezone }),
  amount: Math.abs(Number(tx.amount)),
  refAmount: Math.abs(Number(tx.refAmount)),
  currencyCode: tx.currencyCode,
  note: tx.note ?? '',
  categoryId: tx.categoryId ?? null,
  categoryName: tx.categoryId ? (categoryNameMap.get(tx.categoryId) ?? null) : null,
  accountId: tx.accountId,
  accountName: accountNameMap.get(tx.accountId) ?? null,
  transactionType: tx.transactionType === TRANSACTION_TYPES.income ? 'income' : 'expense',
});

/**
 * Runs a read-only ledger & receipt data quality audit for the current user.
 * Surfaces actionable gaps: uncategorized rows, missing payees, large expenses
 * without receipt items, potential duplicates, incomplete products, and
 * unlinked external portfolio cash transfers.
 */
export const getDataQualityReport = async ({
  userId,
  receiptThreshold = 20000,
  strictDuplicates,
  excludedCategoryIds,
  timezone = 'UTC',
}: GetDataQualityParams): Promise<DataQualityResponse> => {
  const userSettings = await getUserSettings({ userId });
  const effectiveStrictDuplicates =
    strictDuplicates !== undefined ? strictDuplicates : (userSettings.dataQuality?.strictDuplicateMatch ?? true);
  const excludedCategorySet = new Set<string>(
    excludedCategoryIds ?? userSettings.dataQuality?.excludedReceiptCategoryIds ?? [],
  );

  const [baseCurrency, allNonTransferTxs, receiptTxIdsRaw, splitTxIdsRaw, products, portfolios, categories, accounts] =
    await Promise.all([
      getBaseCurrency({ userId }),
      Transactions.findAll({
        where: {
          userId,
          transferNature: TRANSACTION_TRANSFER_NATURE.not_transfer,
          transactionType: { [Op.in]: [TRANSACTION_TYPES.expense, TRANSACTION_TYPES.income] },
          isPlanned: false,
        },
        attributes: [
          'id',
          'time',
          'amount',
          'refAmount',
          'currencyCode',
          'note',
          'categoryId',
          'accountId',
          'payeeId',
          'transactionType',
        ],
        order: [['time', 'DESC']],
        raw: true,
      }) as unknown as Promise<RawDataQualityTx[]>,
      ReceiptItems.findAll({
        where: { userId },
        attributes: ['transactionId'],
        group: ['transactionId'],
        raw: true,
      }),
      TransactionSplits.findAll({
        where: { userId },
        attributes: ['transactionId'],
        group: ['transactionId'],
        raw: true,
      }),
      Products.findAll({
        where: { userId },
        attributes: ['id', 'name', 'defaultUnit', 'categoryId'],
        order: [['name', 'ASC']],
        raw: true,
      }),
      Portfolios.findAll({
        where: { userId },
        attributes: ['id', 'name'],
        raw: true,
      }),
      Categories.findAll({
        where: { userId },
        attributes: ['id', 'name'],
        raw: true,
      }),
      Accounts.findAll({
        where: { userId },
        attributes: ['id', 'name'],
        raw: true,
      }),
    ]);

  const productIds = products.map((p) => p.id);
  const productTags =
    productIds.length > 0
      ? await ProductTags.findAll({
          where: { productId: { [Op.in]: productIds } },
          attributes: ['productId', 'tagId'],
          raw: true,
        })
      : [];

  const categoryNameMap = new Map<string, string>(categories.map((c) => [c.id, c.name]));
  const accountNameMap = new Map<string, string>(accounts.map((a) => [a.id, a.name]));
  const currencyCode = baseCurrency?.currencyCode ?? 'HUF';
  const txWithReceiptSet = new Set<string>(receiptTxIdsRaw.map((r) => String(r.transactionId)));
  const splitTxIdSet = new Set<string>(splitTxIdsRaw.map((s) => String(s.transactionId)));

  const tagIdsByProduct = new Map<string, string[]>();
  for (const pt of productTags) {
    const pid = String(pt.productId);
    const list = tagIdsByProduct.get(pid) ?? [];
    list.push(String(pt.tagId));
    tagIdsByProduct.set(pid, list);
  }

  // 1. Uncategorized transactions (exclude split transactions whose categories live on TransactionSplits)
  const uncategorizedAll = allNonTransferTxs.filter(
    (tx) =>
      !splitTxIdSet.has(tx.id) &&
      (!tx.categoryId || (categoryNameMap.get(tx.categoryId) ?? '').toLowerCase().includes('uncategorized')),
  );

  // 2. Expenses without payee
  const noPayeeAll = allNonTransferTxs
    .filter((tx) => tx.transactionType === TRANSACTION_TYPES.expense && !tx.payeeId)
    .sort((a, b) => Math.abs(Number(b.refAmount)) - Math.abs(Number(a.refAmount)));

  // 3. Large expenses without receipt line items (skip excluded categories)
  const largeNoReceiptAll = allNonTransferTxs
    .filter(
      (tx) =>
        tx.transactionType === TRANSACTION_TYPES.expense &&
        Math.abs(Number(tx.refAmount)) >= receiptThreshold &&
        !txWithReceiptSet.has(tx.id) &&
        !(tx.categoryId && excludedCategorySet.has(tx.categoryId)),
    )
    .sort((a, b) => Math.abs(Number(b.refAmount)) - Math.abs(Number(a.refAmount)));

  // 4. Potential duplicates: same accountId, transactionType, and amount within ±2 days.
  // In strict mode (default), also require matching payee, similar note, or both blank.
  const duplicatePairs: DataQualityDuplicatePair[] = [];
  const usedPairKeys = new Set<string>();
  const byBucket = new Map<string, RawDataQualityTx[]>();

  for (const tx of allNonTransferTxs) {
    const roundedAmt = Math.abs(Number(tx.amount)).toFixed(2);
    const key = `${tx.accountId}|${tx.transactionType}|${roundedAmt}`;
    const bucket = byBucket.get(key) ?? [];
    bucket.push(tx);
    byBucket.set(key, bucket);
  }

  for (const bucket of byBucket.values()) {
    if (bucket.length < 2) continue;
    const sorted = [...bucket].sort((a, b) => new Date(a.time).getTime() - new Date(b.time).getTime());
    for (let i = 0; i < sorted.length - 1; i++) {
      const a = sorted[i]!;
      for (let j = i + 1; j < sorted.length; j++) {
        const b = sorted[j]!;
        const diffMs = Math.abs(new Date(b.time).getTime() - new Date(a.time).getTime());
        const diffDays = Math.round(diffMs / 86_400_000);
        if (diffDays > 2) break;
        if (effectiveStrictDuplicates) {
          const samePayee = Boolean(a.payeeId && b.payeeId && a.payeeId === b.payeeId);
          const noteA = normalizeNote(a.note);
          const noteB = normalizeNote(b.note);
          const sameNote = notesMatch(noteA, noteB);
          const bothBlank = !a.payeeId && !b.payeeId && !noteA && !noteB;
          if (!samePayee && !sameNote && !bothBlank) continue;
        }
        const pairKey = `${a.id}|${b.id}`;
        if (!usedPairKeys.has(pairKey)) {
          usedPairKeys.add(pairKey);
          duplicatePairs.push({
            dateDiffDays: diffDays,
            amount: Math.abs(Number(a.amount)),
            currencyCode: a.currencyCode,
            transactions: [
              mapTx(a, timezone, categoryNameMap, accountNameMap),
              mapTx(b, timezone, categoryNameMap, accountNameMap),
            ],
          });
        }
      }
    }
  }

  // 5. Incomplete products (missing category, defaultUnit, or tags)
  const incompleteProducts: DataQualityProductItem[] = [];
  for (const p of products) {
    const tagIds = tagIdsByProduct.get(p.id) ?? [];
    const missing: ProductMissingField[] = [];
    if (!p.categoryId) missing.push('category');
    if (!p.defaultUnit) missing.push('unit');
    if (tagIds.length === 0) missing.push('tag');
    if (missing.length > 0) {
      incompleteProducts.push({
        id: p.id,
        name: p.name,
        defaultUnit: p.defaultUnit ?? null,
        categoryId: p.categoryId ?? null,
        tagIds,
        missing,
      });
    }
  }

  // 6. Unlinked external portfolio cash transfers
  const portfolioNameMap = new Map<string, string>();
  const portfolioIds: string[] = [];
  for (const pf of portfolios) {
    portfolioNameMap.set(pf.id, pf.name);
    portfolioIds.push(pf.id);
  }

  const unlinkedPortfolioTransfers: DataQualityTransferItem[] = [];
  if (portfolioIds.length > 0) {
    const transferRows = await PortfolioTransfers.findAll({
      where: {
        userId,
        isAdjustment: false,
        transactionId: null,
        [Op.or]: [
          { toPortfolioId: { [Op.in]: portfolioIds }, fromPortfolioId: null },
          { fromPortfolioId: { [Op.in]: portfolioIds }, toPortfolioId: null },
        ],
      },
      attributes: ['id', 'date', 'amount', 'currencyCode', 'fromPortfolioId', 'toPortfolioId', 'description'],
      order: [['date', 'DESC']],
      raw: true,
    });

    for (const tr of transferRows) {
      const isDeposit = Boolean(tr.toPortfolioId && !tr.fromPortfolioId);
      const portfolioId = (isDeposit ? tr.toPortfolioId : tr.fromPortfolioId) ?? '';
      unlinkedPortfolioTransfers.push({
        id: tr.id,
        date: tr.date,
        amount: Math.abs(Number(tr.amount)),
        currencyCode: tr.currencyCode,
        direction: isDeposit ? 'deposit' : 'withdrawal',
        portfolioId,
        portfolioName: portfolioNameMap.get(portfolioId) ?? 'Portfolio',
        description: tr.description ?? null,
      });
    }
  }

  const counts = {
    uncategorized: uncategorizedAll.length,
    noPayee: noPayeeAll.length,
    largeNoReceipt: largeNoReceiptAll.length,
    potentialDuplicates: duplicatePairs.length,
    incompleteProducts: incompleteProducts.length,
    unlinkedPortfolioTransfers: unlinkedPortfolioTransfers.length,
  };

  // Weighted health score (0-100): big receipt gaps are informational (light penalty),
  // uncategorized / duplicates / unlinked transfers / incomplete products weigh more.
  const totalCheckedTx = Math.max(1, allNonTransferTxs.length);
  const penalty =
    counts.uncategorized * 4 +
    Math.min(25, counts.potentialDuplicates * 3) +
    counts.unlinkedPortfolioTransfers * 3 +
    Math.min(25, Math.round((counts.noPayee / totalCheckedTx) * 40)) +
    Math.min(20, counts.incompleteProducts * 1) +
    Math.min(10, Math.round((counts.largeNoReceipt / totalCheckedTx) * 15));

  const score = Math.max(0, Math.min(100, 100 - penalty));
  const totalIssues =
    counts.uncategorized +
    counts.noPayee +
    counts.potentialDuplicates +
    counts.incompleteProducts +
    counts.unlinkedPortfolioTransfers;

  return {
    score,
    currencyCode,
    receiptThreshold,
    totalIssues,
    counts,
    uncategorizedTransactions: uncategorizedAll
      .slice(0, 50)
      .map((tx) => mapTx(tx, timezone, categoryNameMap, accountNameMap)),
    noPayeeExpenses: noPayeeAll.slice(0, 50).map((tx) => mapTx(tx, timezone, categoryNameMap, accountNameMap)),
    largeNoReceiptExpenses: largeNoReceiptAll
      .slice(0, 100)
      .map((tx) => mapTx(tx, timezone, categoryNameMap, accountNameMap)),
    potentialDuplicates: duplicatePairs.slice(0, 300),
    incompleteProducts,
    unlinkedPortfolioTransfers,
  };
};
