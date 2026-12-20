import { loadTransactionsByTransferId, loadTransactionsByTransferIds } from '@/api/transactions';
import { VUE_QUERY_GLOBAL_PREFIXES } from '@/common/const';
import { isTwoLegTransfer, TRANSACTION_TRANSFER_NATURE, type TransactionModel } from '@bt/shared/types';
import { useQuery } from '@tanstack/vue-query';
import { type MaybeRefOrGetter, computed, toValue } from 'vue';

const BASE_QUERY_KEY = 'transactions-by-transfer-id';
const BATCH_WINDOW_MS = 15;
const BATCH_MAX_SIZE = 100;

interface PendingEntry {
  resolve: (value: TransactionModel[]) => void;
  reject: (reason?: unknown) => void;
}

const pendingByTransferId = new Map<string, PendingEntry[]>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;

const flushTransferBatch = async () => {
  flushTimer = null;
  const entries = [...pendingByTransferId.entries()];
  pendingByTransferId.clear();
  if (entries.length === 0) return;

  // Preserve single-endpoint path for lone lookups (and existing unit test mocks).
  if (entries.length === 1) {
    const [transferId, listeners] = entries[0]!;
    try {
      const result = await loadTransactionsByTransferId(transferId);
      const safeResult = result ?? [];
      for (const listener of listeners) listener.resolve(safeResult);
    } catch (error) {
      for (const listener of listeners) listener.reject(error);
    }
    return;
  }

  for (let i = 0; i < entries.length; i += BATCH_MAX_SIZE) {
    const chunk = entries.slice(i, i + BATCH_MAX_SIZE);
    const ids = chunk.map(([id]) => id);
    try {
      const rows = (await loadTransactionsByTransferIds(ids)) ?? [];
      const grouped = new Map<string, TransactionModel[]>();
      for (const row of rows) {
        if (!row.transferId) continue;
        const list = grouped.get(row.transferId) ?? [];
        list.push(row);
        grouped.set(row.transferId, list);
      }
      for (const [transferId, listeners] of chunk) {
        const matched = grouped.get(transferId) ?? [];
        for (const listener of listeners) listener.resolve(matched);
      }
    } catch (error) {
      for (const [, listeners] of chunk) {
        for (const listener of listeners) listener.reject(error);
      }
    }
  }
};

const enqueueTransferLookup = (transferId: string): Promise<TransactionModel[]> =>
  new Promise((resolve, reject) => {
    const existing = pendingByTransferId.get(transferId);
    if (existing) {
      existing.push({ resolve, reject });
    } else {
      pendingByTransferId.set(transferId, [{ resolve, reject }]);
    }

    if (flushTimer === null) {
      flushTimer = setTimeout(() => {
        void flushTransferBatch();
      }, BATCH_WINDOW_MS);
    }
  });

interface OppositeTxSource {
  id: string;
  transferNature: TRANSACTION_TRANSFER_NATURE;
  transferId: string | null;
}

// Accepts a reactive source (ref/getter) so the query re-evaluates when the
// transaction it tracks is replaced — e.g. a list row transitioning from
// transfer_out_wallet (no transferId) to common_transfer after being linked.
// A plain object is still accepted via toValue for non-reactive callers.
export function useOppositeTxRecord(
  transaction: MaybeRefOrGetter<OppositeTxSource>,
  { enabled = true }: { enabled?: MaybeRefOrGetter<boolean> } = {},
) {
  const isTransferTransaction = computed(() => {
    const nature = toValue(transaction).transferNature;
    return isTwoLegTransfer(nature) || nature === TRANSACTION_TRANSFER_NATURE.transfer_out_wallet;
  });

  return useQuery({
    queryKey: computed(() => {
      const tx = toValue(transaction);
      return [VUE_QUERY_GLOBAL_PREFIXES.transactionChange, BASE_QUERY_KEY, tx.id, tx.transferId];
    }),
    queryFn: async () => {
      const tx = toValue(transaction);
      if (!tx.transferId) return null;
      const transactions = await enqueueTransferLookup(tx.transferId);
      if (!transactions) return null;
      return transactions.find((item) => item.id !== tx.id) || null;
    },
    enabled: computed(() => isTransferTransaction.value && toValue(enabled)),
    staleTime: Infinity,
  });
}
