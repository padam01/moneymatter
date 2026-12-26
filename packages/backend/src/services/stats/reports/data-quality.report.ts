import {
  type DataQualityDuplicatePair,
  type DataQualityProductItem,
  type DataQualityResponse,
  type DataQualityTransferItem,
  type DataQualityTxItem,
  type ProductMissingField,
  TRANSACTION_TYPES,
} from '@bt/shared/types';
import { getCurrencyDecimals } from '@common/lib/currency-precision';
import { toZonedDateString } from '@common/utils/date';
import Accounts from '@models/accounts.model';
import Categories from '@models/categories.model';
import PortfolioTransfers from '@models/investments/portfolio-transfers.model';
import Portfolios from '@models/investments/portfolios.model';
import ProductTags from '@models/product-tags.model';
import Products from '@models/products.model';
import ReceiptItems from '@models/receipt-items.model';
import TransactionSplits from '@models/transaction-splits.model';
import { findTransactions } from '@models/transactions-query';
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

const UNCATEGORIZED_NAMES = new Set([
  'uncategorized',
  'kategorizálatlan',
  'без категорії',
  'некатегоризовані',
  'некатегоризоване',
]);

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
  const initialExcludedCategoryIds =
    excludedCategoryIds ?? userSettings.dataQuality?.excludedReceiptCategoryIds ?? [];
  const dismissedDuplicateSet = new Set<string>(userSettings.dataQuality?.dismissedDuplicateKeys ?? []);

  const [baseCurrency, allNonTransferTxs, receiptItemsByTxAndProduct, splitRows, products, portfolios, categories, accounts] =
    await Promise.all([
      getBaseCurrency({ userId }),
      findTransactions({
        planned: 'exclude',
        access: { creator: userId },
        balanceAdjustments: 'exclude',
        transfers: 'exclude',
        completeness: 'all',
        where: {
          transactionType: { [Op.in]: [TRANSACTION_TYPES.expense, TRANSACTION_TYPES.income] },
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
        attributes: ['transactionId', 'productId'],
        raw: true,
      }) as unknown as Promise<Array<{ transactionId: string; productId: string | null }>>,
      TransactionSplits.findAll({
        where: { userId },
        attributes: ['transactionId', 'categoryId', 'refAmount'],
        raw: true,
      }) as unknown as Promise<Array<{ transactionId: string; categoryId: string; refAmount: string | number }>>,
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
        attributes: ['id', 'name', 'parentId', 'key'],
        raw: true,
      }) as unknown as Promise<Array<{ id: string; name: string; parentId: string | null; key: string | null }>>,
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
  const categoryMetaMap = new Map(categories.map((c) => [c.id, c]));
  const childrenByParentId = new Map<string, string[]>();
  for (const c of categories) {
    if (c.parentId) {
      const list = childrenByParentId.get(c.parentId) ?? [];
      list.push(c.id);
      childrenByParentId.set(c.parentId, list);
    }
  }
  const excludedCategorySet = new Set<string>(initialExcludedCategoryIds);
  const queue = [...excludedCategorySet];
  while (queue.length > 0) {
    const curr = queue.pop()!;
    for (const childId of childrenByParentId.get(curr) ?? []) {
      if (!excludedCategorySet.has(childId)) {
        excludedCategorySet.add(childId);
        queue.push(childId);
      }
    }
  }

  const accountNameMap = new Map<string, string>(accounts.map((a) => [a.id, a.name]));
  const currencyCode = baseCurrency?.currencyCode ?? 'HUF';
  const txWithReceiptSet = new Set<string>();
  const productIdsWithItems = new Set<string>();
  for (const r of receiptItemsByTxAndProduct) {
    txWithReceiptSet.add(String(r.transactionId));
    if (r.productId) productIdsWithItems.add(String(r.productId));
  }

  const splitsByTxId = new Map<string, Array<{ categoryId: string; refAmount: number }>>();
  for (const s of splitRows) {
    const txId = String(s.transactionId);
    const list = splitsByTxId.get(txId) ?? [];
    list.push({ categoryId: String(s.categoryId), refAmount: Math.abs(Number(s.refAmount)) });
    splitsByTxId.set(txId, list);
  }
  const splitTxIdSet = new Set<string>(splitsByTxId.keys());

  const tagIdsByProduct = new Map<string, string[]>();
  for (const pt of productTags) {
    const pid = String(pt.productId);
    const list = tagIdsByProduct.get(pid) ?? [];
    list.push(String(pt.tagId));
    tagIdsByProduct.set(pid, list);
  }

  // 1. Uncategorized transactions (exclude split transactions whose categories live on TransactionSplits)
  const uncategorizedAll = allNonTransferTxs.filter((tx) => {
    if (splitTxIdSet.has(tx.id)) return false;
    if (!tx.categoryId) return true;
    const cat = categoryMetaMap.get(tx.categoryId);
    if (!cat) return true;
    if (cat.key === 'uncategorized') return true;
    const lowerName = cat.name.trim().toLowerCase();
    return UNCATEGORIZED_NAMES.has(lowerName) || lowerName.includes('uncategorized');
  });

  // 2. Expenses without payee
  const noPayeeAll = allNonTransferTxs
    .filter((tx) => tx.transactionType === TRANSACTION_TYPES.expense && !tx.payeeId)
    .sort((a, b) => Math.abs(Number(b.refAmount)) - Math.abs(Number(a.refAmount)));

  // 3. Large expenses without receipt line items (skip excluded categories & their subcategories, respecting splits)
  const largeNoReceiptAll = allNonTransferTxs
    .filter((tx) => {
      if (tx.transactionType !== TRANSACTION_TYPES.expense) return false;
      if (txWithReceiptSet.has(tx.id)) return false;
      const totalAbs = Math.abs(Number(tx.refAmount));
      if (totalAbs < receiptThreshold) return false;

      const splits = splitsByTxId.get(tx.id);
      if (splits && splits.length > 0) {
        let excludedSum = 0;
        let splitSum = 0;
        for (const sp of splits) {
          splitSum += sp.refAmount;
          if (excludedCategorySet.has(sp.categoryId)) {
            excludedSum += sp.refAmount;
          }
        }
        const remainder = Math.max(0, totalAbs - splitSum);
        const excludedRemainder = tx.categoryId && excludedCategorySet.has(tx.categoryId) ? remainder : 0;
        const effectiveAmount = totalAbs - excludedSum - excludedRemainder;
        return effectiveAmount >= receiptThreshold;
      }

      if (tx.categoryId && excludedCategorySet.has(tx.categoryId)) return false;
      return true;
    })
    .sort((a, b) => Math.abs(Number(b.refAmount)) - Math.abs(Number(a.refAmount)));

  // 4. Potential duplicates: same accountId, transactionType, currencyCode, and amount within ±2 days.
  // In strict mode (default), also require matching payee, similar note, or both blank.
  const distinctCurrencies = Array.from(new Set(allNonTransferTxs.map((tx) => tx.currencyCode)));
  const decimalsByCurrency = new Map<string, number>();
  if (distinctCurrencies.length > 0) {
    const entries = await Promise.all(
      distinctCurrencies.map(async (code) => {
        const dec = await getCurrencyDecimals({ userId, code }).catch(() => 2);
        return [code, dec] as const;
      }),
    );
    for (const [code, dec] of entries) {
      decimalsByCurrency.set(code, dec);
    }
  }

  const duplicatePairs: DataQualityDuplicatePair[] = [];
  const dismissedDuplicates: DataQualityDuplicatePair[] = [];
  const usedPairKeys = new Set<string>();
  const byBucket = new Map<string, RawDataQualityTx[]>();

  for (const tx of allNonTransferTxs) {
    const decimals = decimalsByCurrency.get(tx.currencyCode) ?? 2;
    const roundedAmt = Math.abs(Number(tx.amount)).toFixed(decimals);
    const key = `${tx.accountId}|${tx.transactionType}|${tx.currencyCode}|${roundedAmt}`;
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
        if (diffMs > 2 * 86_400_000) break;
        const diffDays = Math.round(diffMs / 86_400_000);
        if (effectiveStrictDuplicates) {
          const samePayee = Boolean(a.payeeId && b.payeeId && a.payeeId === b.payeeId);
          const noteA = normalizeNote(a.note);
          const noteB = normalizeNote(b.note);
          const sameNote = notesMatch(noteA, noteB);
          const bothBlank = !a.payeeId && !b.payeeId && !noteA && !noteB;
          if (!samePayee && !sameNote && !bothBlank) continue;
        }
        const canonicalPairKey = a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`;
        if (!usedPairKeys.has(canonicalPairKey)) {
          usedPairKeys.add(canonicalPairKey);
          const pair: DataQualityDuplicatePair = {
            dateDiffDays: diffDays,
            amount: Math.abs(Number(a.amount)),
            currencyCode: a.currencyCode,
            transactions: [
              mapTx(a, timezone, categoryNameMap, accountNameMap),
              mapTx(b, timezone, categoryNameMap, accountNameMap),
            ],
          };
          if (dismissedDuplicateSet.has(canonicalPairKey)) {
            dismissedDuplicates.push(pair);
          } else {
            duplicatePairs.push(pair);
          }
        }
      }
    }
  }

  // 5. Incomplete products (exclude 0-item products; missing category, defaultUnit, or tags)
  const incompleteProducts: DataQualityProductItem[] = [];
  for (const p of products) {
    if (!productIdsWithItems.has(p.id)) continue;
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
    dismissedDuplicates,
    incompleteProducts,
    unlinkedPortfolioTransfers,
  };
};
