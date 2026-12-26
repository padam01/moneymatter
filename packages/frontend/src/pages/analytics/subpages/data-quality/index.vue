<script setup lang="ts">
import CategorySelectField from '@/components/fields/category-select-field.vue';
import PayeeSelectField from '@/components/fields/payee-select-field.vue';
import { updateProduct } from '@/api/receipt-items';
import { getDataQuality } from '@/api/stats';
import { loadTags } from '@/api/tags';
import { deleteTransaction, editTransaction, loadTransactionById, loadTransactionsByTransferId } from '@/api/transactions';
import { VUE_QUERY_GLOBAL_PREFIXES } from '@/common/const';
import ResponsiveAlertDialog from '@/components/common/responsive-alert-dialog.vue';
import InputField from '@/components/fields/input-field.vue';
import { Button } from '@/components/lib/ui/button';
import { Card } from '@/components/lib/ui/card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/lib/ui/select';
import { useNotificationCenter } from '@/components/notification-center';
import TransactionDetailsModal from '@/components/transactions-list/transaction-details-modal.vue';
import { useManageTransactionDialog } from '@/components/transactions-list/use-manage-transaction-dialog';
import { useUserSettings } from '@/composable/data-queries/user-settings';
import { useFormatCurrency } from '@/composable/formatters';
import { CUSTOM_BREAKPOINTS, useWindowBreakpoints } from '@/composable/window-breakpoints';
import { maskAmountText } from '@/js/helpers/formatters';
import { cn } from '@/lib/utils';
import { ROUTES_NAMES } from '@/routes';
import { useCategoriesStore } from '@/stores';
import type {
  BaseProductUnit,
  DataQualityDuplicatePair,
  DataQualityProductItem,
  DataQualityResponse,
  RecordId,
  TransactionModel,
} from '@bt/shared/types';
import {
  AlertTriangleIcon,
  ArrowRightIcon,
  CheckCircle2Icon,
  CopyIcon,
  EyeOffIcon,
  Loader2Icon,
  PackageIcon,
  ReceiptTextIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  ShieldCheckIcon,
  StoreIcon,
  Trash2Icon,
  WalletIcon,
} from '@lucide/vue';
import { useQuery, useQueryClient } from '@tanstack/vue-query';
import { refDebounced, useLocalStorage } from '@vueuse/core';
import { computed, defineAsyncComponent, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';

const ManageTransactionDialogContent = defineAsyncComponent(
  () => import('@/components/dialogs/manage-transaction/dialog-content.vue'),
);

type SectionFilter = 'all' | 'noPayee' | 'products' | 'transfers' | 'duplicates' | 'noReceipt' | 'uncategorized';

const { t } = useI18n();
const queryClient = useQueryClient();
const { formatBaseCurrency } = useFormatCurrency();
const { addSuccessNotification, addErrorNotification } = useNotificationCenter();
const isMobile = useWindowBreakpoints(CUSTOM_BREAKPOINTS.uiMobile, { wait: 50 });

const { isDialogVisible, dialogProps, handleRecordClick, closeDialog } = useManageTransactionDialog();
const { data: userSettings, patchAsync: patchUserSettingsAsync } = useUserSettings();
const categoriesStore = useCategoriesStore();

onMounted(() => {
  if (!categoriesStore.isFetched) {
    void categoriesStore.loadCategories();
  }
});

const activeTab = ref<SectionFilter>('all');
const receiptThresholdInput = ref<number | string>(20000);
const effectiveReceiptThreshold = computed(() => {
  const raw = String(receiptThresholdInput.value ?? '').trim();
  const num = Number(raw);
  return raw !== '' && Number.isFinite(num) && num >= 0 ? num : 20000;
});
const debouncedReceiptThreshold = refDebounced(effectiveReceiptThreshold, 400);
const savingProductId = ref<string | null>(null);
const savingTxId = ref<string | null>(null);
const openingTxId = ref<string | null>(null);
const confirmDeleteTxId = ref<string | null>(null);
const showDismissedDuplicates = ref(false);
const showExcludedCategories = ref(false);

const legacyLocalDismissed = useLocalStorage<string[]>('mm_dismissed_duplicate_pairs_v1', []);

const strictDuplicateMatch = computed(() => userSettings.value?.dataQuality?.strictDuplicateMatch ?? true);
const excludedReceiptCategoryIds = computed(() => userSettings.value?.dataQuality?.excludedReceiptCategoryIds ?? []);
const dismissedDuplicateKeys = computed(() => userSettings.value?.dataQuality?.dismissedDuplicateKeys ?? []);

let persistQueue: Promise<void> = Promise.resolve();

const persistDataQuality = (
  updater: (current: {
    dismissedDuplicateKeys: string[];
    excludedReceiptCategoryIds: string[];
    strictDuplicateMatch: boolean;
  }) => {
    dismissedDuplicateKeys?: string[];
    excludedReceiptCategoryIds?: string[];
    strictDuplicateMatch?: boolean;
  },
): Promise<void> => {
  const run = persistQueue.then(async () => {
    const current = {
      dismissedDuplicateKeys: userSettings.value?.dataQuality?.dismissedDuplicateKeys ?? [],
      excludedReceiptCategoryIds: userSettings.value?.dataQuality?.excludedReceiptCategoryIds ?? [],
      strictDuplicateMatch: userSettings.value?.dataQuality?.strictDuplicateMatch ?? true,
    };
    const patch = updater(current);
    await patchUserSettingsAsync({
      dataQuality: {
        dismissedDuplicateKeys: patch.dismissedDuplicateKeys ?? current.dismissedDuplicateKeys,
        excludedReceiptCategoryIds: patch.excludedReceiptCategoryIds ?? current.excludedReceiptCategoryIds,
        strictDuplicateMatch: patch.strictDuplicateMatch ?? current.strictDuplicateMatch,
      },
    });
  });
  persistQueue = run.catch(() => undefined);
  return run;
};

// One-time migration: push any previously browser-local dismissed pairs to UserSettings and clear legacy storage
const hasMigratedLocal = ref(false);
watch(
  () => userSettings.value,
  async (settings) => {
    if (!settings || hasMigratedLocal.value) return;
    hasMigratedLocal.value = true;
    if (legacyLocalDismissed.value.length > 0) {
      const serverKeys = settings.dataQuality?.dismissedDuplicateKeys ?? [];
      if (serverKeys.length === 0) {
        try {
          await persistDataQuality(() => ({
            dismissedDuplicateKeys: [...new Set(legacyLocalDismissed.value)],
          }));
          legacyLocalDismissed.value = [];
        } catch {
          // Keep legacy local keys for retry on next load
        }
      } else {
        legacyLocalDismissed.value = [];
      }
    }
  },
  { immediate: true },
);

const flatCategories = computed(() => {
  const out: Array<{ id: string; name: string }> = [];
  const walk = (nodes: typeof categoriesStore.formattedCategories, prefix = '') => {
    for (const node of nodes) {
      const label = prefix ? `${prefix} › ${node.name}` : node.name;
      out.push({ id: node.id, name: label });
      if (node.subCategories?.length) walk(node.subCategories, label);
    }
  };
  walk(categoriesStore.formattedCategories);
  return out;
});

const pairKey = (pair: DataQualityDuplicatePair): string =>
  pair.transactions
    .map((tx) => tx.id)
    .sort()
    .join('|');

const { data, isPending, isError, refetch, isFetching } = useQuery({
  queryKey: ['stats', 'data-quality', debouncedReceiptThreshold, strictDuplicateMatch, excludedReceiptCategoryIds],
  queryFn: () =>
    getDataQuality({
      receiptThreshold: debouncedReceiptThreshold.value,
      strictDuplicates: strictDuplicateMatch.value,
      excludedCategoryIds: excludedReceiptCategoryIds.value,
    }),
});

const { data: tagsData } = useQuery({
  queryKey: ['tags-for-data-quality'],
  queryFn: () => loadTags(),
});

const tags = computed(() => tagsData.value ?? []);

const dismissedSet = computed(() => new Set(dismissedDuplicateKeys.value));

const dismissedDuplicates = computed<DataQualityDuplicatePair[]>(
  () =>
    (data.value as (DataQualityResponse & { dismissedDuplicates?: DataQualityDuplicatePair[] }) | undefined)
      ?.dismissedDuplicates ?? [],
);

const visibleDuplicatePairs = computed(() => {
  const active = data.value?.potentialDuplicates ?? [];
  if (!showDismissedDuplicates.value) return active;
  return [...active, ...dismissedDuplicates.value];
});

const hiddenDuplicateCount = computed(() => dismissedDuplicates.value.length);

const scoreColor = computed(() => {
  const s = data.value?.score ?? 0;
  if (s >= 85) return 'text-emerald-500 border-emerald-500/40 bg-emerald-500/10';
  if (s >= 65) return 'text-amber-500 border-amber-500/40 bg-amber-500/10';
  return 'text-rose-500 border-rose-500/40 bg-rose-500/10';
});

const summaryCards = computed(() => {
  if (!data.value) return [];
  const c = data.value.counts;
  return [
    { key: 'uncategorized' as const, count: c.uncategorized, label: t('analytics.dataQuality.sections.uncategorized'), icon: AlertTriangleIcon },
    { key: 'noPayee' as const, count: c.noPayee, label: t('analytics.dataQuality.sections.noPayee'), icon: StoreIcon },
    { key: 'products' as const, count: c.incompleteProducts, label: t('analytics.dataQuality.sections.products'), icon: PackageIcon },
    { key: 'transfers' as const, count: c.unlinkedPortfolioTransfers, label: t('analytics.dataQuality.sections.transfers'), icon: WalletIcon },
    { key: 'duplicates' as const, count: c.potentialDuplicates, label: t('analytics.dataQuality.sections.duplicates'), icon: CopyIcon },
    { key: 'noReceipt' as const, count: c.largeNoReceipt, label: t('analytics.dataQuality.sections.noReceipt'), icon: ReceiptTextIcon },
  ];
});

const refreshAudit = async () => {
  await queryClient.invalidateQueries({ queryKey: ['stats', 'data-quality'] });
};

const invalidateAfterTxFix = async () => {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: [VUE_QUERY_GLOBAL_PREFIXES.transactionChange] }),
    refreshAudit(),
  ]);
};

const invalidateAfterProductFix = async () => {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ['receipt-products'] }),
    queryClient.invalidateQueries({ queryKey: ['receipt-analytics'] }),
    queryClient.invalidateQueries({ queryKey: [VUE_QUERY_GLOBAL_PREFIXES.transactionChange] }),
    refreshAudit(),
  ]);
};

const openTransactionEditor = async (txId: string) => {
  if (openingTxId.value) return;
  openingTxId.value = txId;
  try {
    const fullTx = await loadTransactionById({ id: txId });
    if (!fullTx) {
      addErrorNotification(t('analytics.dataQuality.loadTxFailed'));
      return;
    }
    let oppositeTx: TransactionModel | undefined;
    if (fullTx.transferId) {
      const legs = await loadTransactionsByTransferId(fullTx.transferId);
      oppositeTx = legs.find((leg) => leg.id !== fullTx.id);
    }
    handleRecordClick([fullTx, oppositeTx]);
  } catch {
    addErrorNotification(t('analytics.dataQuality.loadTxFailed'));
  } finally {
    openingTxId.value = null;
  }
};

const handleDialogClose = async () => {
  closeDialog();
  await invalidateAfterTxFix();
};

const assignPayee = async (txId: string, payeeId: string | null) => {
  if (!payeeId) return;
  savingTxId.value = txId;
  try {
    await editTransaction({
      txId,
      payeeId: payeeId as RecordId,
      payeeLocked: true,
    });
    await invalidateAfterTxFix();
    addSuccessNotification(t('analytics.dataQuality.payeeUpdated'));
  } catch {
    addErrorNotification(t('analytics.dataQuality.updateFailed'));
  } finally {
    savingTxId.value = null;
  }
};

const toggleStrictDuplicateMatch = async () => {
  try {
    await persistDataQuality((current) => ({ strictDuplicateMatch: !current.strictDuplicateMatch }));
    await refreshAudit();
  } catch {
    addErrorNotification(t('analytics.dataQuality.updateFailed'));
  }
};

const toggleExcludedReceiptCategory = async (categoryId: string) => {
  try {
    await persistDataQuality((current) => {
      const next = new Set(current.excludedReceiptCategoryIds);
      if (next.has(categoryId)) next.delete(categoryId);
      else next.add(categoryId);
      return { excludedReceiptCategoryIds: [...next] };
    });
    await refreshAudit();
  } catch {
    addErrorNotification(t('analytics.dataQuality.updateFailed'));
  }
};

const syncDuplicateCache = (nextDismissedKeys: Set<string>) => {
  queryClient.setQueryData<DataQualityResponse>(
    ['stats', 'data-quality', debouncedReceiptThreshold.value, strictDuplicateMatch.value, excludedReceiptCategoryIds.value],
    (prev) => {
      if (!prev) return prev;
      const combined = [...prev.potentialDuplicates, ...(prev.dismissedDuplicates ?? [])];
      const nextPotential: DataQualityDuplicatePair[] = [];
      const nextDismissed: DataQualityDuplicatePair[] = [];
      for (const pair of combined) {
        if (nextDismissedKeys.has(pairKey(pair))) {
          nextDismissed.push(pair);
        } else {
          nextPotential.push(pair);
        }
      }
      const delta = nextPotential.length - prev.potentialDuplicates.length;
      return {
        ...prev,
        totalIssues: Math.max(0, prev.totalIssues + delta),
        counts: {
          ...prev.counts,
          potentialDuplicates: Math.max(0, prev.counts.potentialDuplicates + delta),
        },
        potentialDuplicates: nextPotential,
        dismissedDuplicates: nextDismissed,
      };
    },
  );
};

const dismissDuplicatePair = async (pair: DataQualityDuplicatePair) => {
  const key = pairKey(pair);
  const nextKeys = new Set(dismissedDuplicateKeys.value);
  nextKeys.add(key);
  syncDuplicateCache(nextKeys);
  try {
    await persistDataQuality((current) => {
      if (current.dismissedDuplicateKeys.includes(key)) return {};
      return { dismissedDuplicateKeys: [...current.dismissedDuplicateKeys, key] };
    });
  } catch {
    await refreshAudit();
    addErrorNotification(t('analytics.dataQuality.updateFailed'));
  }
};

const restoreDuplicatePair = async (pair: DataQualityDuplicatePair) => {
  const key = pairKey(pair);
  const nextKeys = new Set(dismissedDuplicateKeys.value);
  nextKeys.delete(key);
  syncDuplicateCache(nextKeys);
  try {
    await persistDataQuality((current) => ({
      dismissedDuplicateKeys: current.dismissedDuplicateKeys.filter((k) => k !== key),
    }));
  } catch {
    await refreshAudit();
    addErrorNotification(t('analytics.dataQuality.updateFailed'));
  }
};

const resetDismissedDuplicates = async () => {
  syncDuplicateCache(new Set());
  try {
    await persistDataQuality(() => ({ dismissedDuplicateKeys: [] }));
    showDismissedDuplicates.value = false;
  } catch {
    await refreshAudit();
    addErrorNotification(t('analytics.dataQuality.updateFailed'));
  }
};

const dismissAllVisibleDuplicates = async () => {
  const visibleKeys = (data.value?.potentialDuplicates ?? []).map(pairKey);
  const nextKeys = new Set([...dismissedDuplicateKeys.value, ...visibleKeys]);
  syncDuplicateCache(nextKeys);
  try {
    await persistDataQuality((current) => ({
      dismissedDuplicateKeys: [...new Set([...current.dismissedDuplicateKeys, ...visibleKeys])],
    }));
  } catch {
    await refreshAudit();
    addErrorNotification(t('analytics.dataQuality.updateFailed'));
  }
};

const confirmDeleteTx = async () => {
  const txId = confirmDeleteTxId.value;
  if (!txId) return;
  confirmDeleteTxId.value = null;
  savingTxId.value = txId;
  try {
    await deleteTransaction(txId);
    await invalidateAfterTxFix();
    addSuccessNotification(t('analytics.dataQuality.txDeleted'));
  } catch {
    addErrorNotification(t('analytics.dataQuality.updateFailed'));
  } finally {
    savingTxId.value = null;
  }
};

const setProductCategory = async (product: DataQualityProductItem, category: { id: string } | null) => {
  if (!category) return;
  savingProductId.value = product.id;
  try {
    await updateProduct({
      productId: product.id,
      categoryId: category.id,
    });
    await invalidateAfterProductFix();
    addSuccessNotification(t('analytics.dataQuality.productUpdated'));
  } catch {
    addErrorNotification(t('analytics.dataQuality.productUpdateFailed'));
  } finally {
    savingProductId.value = null;
  }
};

const setProductUnit = async (product: DataQualityProductItem, value: unknown) => {
  if (typeof value !== 'string' || !value) return;
  savingProductId.value = product.id;
  try {
    await updateProduct({
      productId: product.id,
      defaultUnit: value as BaseProductUnit,
    });
    await invalidateAfterProductFix();
    addSuccessNotification(t('analytics.dataQuality.productUpdated'));
  } catch {
    addErrorNotification(t('analytics.dataQuality.productUpdateFailed'));
  } finally {
    savingProductId.value = null;
  }
};

const addTagToProduct = async (product: DataQualityProductItem, tagId: unknown) => {
  if (typeof tagId !== 'string' || !tagId) return;
  savingProductId.value = product.id;
  try {
    const nextTagIds = [...new Set([...product.tagIds, tagId])];
    await updateProduct({
      productId: product.id,
      tagIds: nextTagIds,
    });
    await invalidateAfterProductFix();
    addSuccessNotification(t('analytics.dataQuality.productUpdated'));
  } catch {
    addErrorNotification(t('analytics.dataQuality.productUpdateFailed'));
  } finally {
    savingProductId.value = null;
  }
};
</script>

<template>
  <div class="space-y-4">
    <!-- Score & Controls Header -->
    <Card class="p-4">
      <div class="flex flex-wrap items-center justify-between gap-4">
        <div class="flex items-center gap-4">
          <div
            v-if="data"
            :class="cn('flex size-16 shrink-0 flex-col items-center justify-center rounded-2xl border', scoreColor)"
          >
            <span class="text-2xl font-extrabold tabular-nums leading-none">{{ data.score }}</span>
            <span class="text-[10px] font-medium opacity-80">/ 100</span>
          </div>
          <div>
            <div class="flex items-center gap-2 text-base font-semibold">
              <ShieldCheckIcon class="text-primary size-4" />
              <span>{{ t('analytics.dataQuality.scoreTitle') }}</span>
            </div>
            <p v-if="data" class="text-muted-foreground text-xs">
              {{ t('analytics.dataQuality.scoreSubtitle', { count: data.totalIssues }) }}
            </p>
          </div>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <label class="text-muted-foreground flex items-center gap-2 text-xs">
            <span>{{ t('analytics.dataQuality.receiptThresholdLabel') }}:</span>
            <InputField
              v-model="receiptThresholdInput"
              type="number"
              size="xs"
              only-positive
              class="w-28"
            />
          </label>
          <Button size="sm" variant="outline" :disabled="isFetching" @click="refetch()">
            <RefreshCwIcon :class="cn('mr-1 size-3.5', isFetching && 'animate-spin')" />
            {{ t('analytics.dataQuality.refresh') }}
          </Button>
          <Button
            v-if="hiddenDuplicateCount > 0 || dismissedDuplicateKeys.length > 0"
            size="sm"
            variant="outline"
            @click="resetDismissedDuplicates"
          >
            <RotateCcwIcon class="mr-1 size-3.5" />
            {{ t('analytics.dataQuality.resetDismissed') }}
          </Button>
        </div>
      </div>

      <!-- Summary clickable tiles -->
      <div v-if="data" class="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        <button
          v-for="card in summaryCards"
          :key="card.key"
          type="button"
          :class="
            cn(
              'border-border/70 flex flex-col items-start rounded-lg border p-2.5 text-left transition-colors hover:bg-muted/40',
              activeTab === card.key && 'border-primary bg-primary/10',
            )
          "
          @click="activeTab = activeTab === card.key ? 'all' : card.key"
        >
          <component :is="card.icon" class="text-muted-foreground mb-1 size-3.5" />
          <span
            :class="
              cn(
                'text-xl font-bold tabular-nums',
                card.count === 0 ? 'text-emerald-500' : 'text-foreground',
              )
            "
          >
            {{ card.count }}
          </span>
          <span class="text-muted-foreground text-[11px] leading-tight">{{ card.label }}</span>
        </button>
      </div>
    </Card>

    <div v-if="isPending" class="flex min-h-48 items-center justify-center">
      <Loader2Icon class="text-muted-foreground size-6 animate-spin" />
    </div>

    <Card v-else-if="isError" class="flex min-h-40 flex-col items-center justify-center gap-2 p-6 text-sm">
      <p class="text-muted-foreground">{{ t('analytics.dataQuality.loadError') }}</p>
      <Button size="sm" variant="outline" @click="refetch()">{{ t('analytics.dataQuality.refresh') }}</Button>
    </Card>

    <template v-else-if="data">
      <!-- 1. Incomplete Products (INLINE FIXES!) -->
      <Card
        v-if="(activeTab === 'all' || activeTab === 'products') && data.incompleteProducts.length > 0"
        class="space-y-3 p-4"
      >
        <div class="flex items-center justify-between gap-2">
          <div>
            <h3 class="text-sm font-semibold">
              {{ t('analytics.dataQuality.sections.products') }} ({{ data.counts.incompleteProducts }})
            </h3>
            <p class="text-muted-foreground text-xs">{{ t('analytics.dataQuality.hints.products') }}</p>
          </div>
          <Button size="sm" variant="outline" as-child>
            <router-link :to="{ name: ROUTES_NAMES.settingsProductGroups }">
              {{ t('analytics.dataQuality.openProductGroups') }}
              <ArrowRightIcon class="ml-1 size-3.5" />
            </router-link>
          </Button>
        </div>

        <div class="divide-border/50 divide-y">
          <div
            v-for="product in data.incompleteProducts"
            :key="product.id"
            class="flex flex-wrap items-center justify-between gap-2 py-2"
          >
            <div class="min-w-0">
              <div class="truncate text-sm font-medium">{{ product.name }}</div>
              <div class="mt-0.5 flex flex-wrap gap-1">
                <span
                  v-for="m in product.missing"
                  :key="m"
                  class="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-500"
                >
                  {{ t(`analytics.dataQuality.missing.${m}`) }}
                </span>
              </div>
            </div>

            <div class="flex flex-wrap items-center gap-2">
              <div v-if="product.missing.includes('category')" class="w-52">
                <CategorySelectField
                  :model-value="null"
                  :values="categoriesStore.formattedCategories"
                  :placeholder="t('analytics.dataQuality.pickCategory')"
                  :disabled="savingProductId === product.id"
                  :clearable="false"
                  size="xs"
                  @update:model-value="(cat) => setProductCategory(product, cat)"
                />
              </div>

              <Select
                v-if="product.missing.includes('unit')"
                :model-value="''"
                :disabled="savingProductId === product.id"
                @update:model-value="(val) => setProductUnit(product, val)"
              >
                <SelectTrigger class="h-8 w-32 text-xs">
                  <SelectValue :placeholder="t('analytics.dataQuality.pickUnit')" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="pcs">{{ t('analytics.receiptItems.units.pcs') }}</SelectItem>
                  <SelectItem value="kg">{{ t('analytics.receiptItems.units.kg') }}</SelectItem>
                  <SelectItem value="l">{{ t('analytics.receiptItems.units.l') }}</SelectItem>
                </SelectContent>
              </Select>

              <Select
                v-if="product.missing.includes('tag') && tags.length > 0"
                :model-value="''"
                :disabled="savingProductId === product.id"
                @update:model-value="(val) => addTagToProduct(product, val)"
              >
                <SelectTrigger class="h-8 w-36 text-xs">
                  <SelectValue :placeholder="t('analytics.dataQuality.pickTag')" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem v-for="tag in tags" :key="tag.id" :value="tag.id">{{ tag.name }}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </div>
      </Card>

      <!-- 2. Unlinked Portfolio Transfers -->
      <Card
        v-if="(activeTab === 'all' || activeTab === 'transfers') && data.unlinkedPortfolioTransfers.length > 0"
        class="space-y-3 p-4"
      >
        <div class="flex items-center justify-between gap-2">
          <div>
            <h3 class="text-sm font-semibold">
              {{ t('analytics.dataQuality.sections.transfers') }} ({{ data.counts.unlinkedPortfolioTransfers }})
            </h3>
            <p class="text-muted-foreground text-xs">{{ t('analytics.dataQuality.hints.transfers') }}</p>
          </div>
          <Button size="sm" variant="outline" as-child>
            <router-link :to="{ name: ROUTES_NAMES.transactions }">
              {{ t('analytics.dataQuality.openTransactions') }}
              <ArrowRightIcon class="ml-1 size-3.5" />
            </router-link>
          </Button>
        </div>

        <div class="divide-border/50 divide-y">
          <div
            v-for="tr in data.unlinkedPortfolioTransfers"
            :key="tr.id"
            class="flex flex-wrap items-center justify-between gap-2 py-2"
          >
            <div class="min-w-0">
              <div class="text-sm font-medium">
                {{ tr.portfolioName }} ·
                <span :class="tr.direction === 'deposit' ? 'text-emerald-500' : 'text-rose-500'">
                  {{ maskAmountText({ text: `${tr.direction === 'deposit' ? '+' : '-'}${tr.amount.toFixed(2)} ${tr.currencyCode}` }) }}
                </span>
              </div>
              <div class="text-muted-foreground truncate text-xs">
                {{ tr.date }}<span v-if="tr.description"> · {{ tr.description }}</span>
              </div>
            </div>
            <Button size="sm" variant="outline" as-child>
              <router-link :to="{ name: ROUTES_NAMES.portfolioDetail, params: { portfolioId: tr.portfolioId } }">
                {{ t('analytics.dataQuality.openPortfolio') }}
                <ArrowRightIcon class="ml-1 size-3.5" />
              </router-link>
            </Button>
          </div>
        </div>
      </Card>

      <!-- 3. Potential Duplicates (DISMISS + CLICK TO EDIT + DELETE!) -->
      <Card
        v-if="
          (activeTab === 'all' || activeTab === 'duplicates') &&
          (visibleDuplicatePairs.length > 0 || hiddenDuplicateCount > 0)
        "
        class="space-y-3 p-4"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 class="text-sm font-semibold">
              {{ t('analytics.dataQuality.sections.duplicates') }} ({{ data.counts.potentialDuplicates }})
            </h3>
            <p class="text-muted-foreground text-xs">
              {{ t('analytics.dataQuality.hints.duplicates') }}
              <span v-if="data.counts.potentialDuplicates > data.potentialDuplicates.length" class="ml-1 opacity-80">
                ({{ t('analytics.dataQuality.showingOf', { shown: data.potentialDuplicates.length, total: data.counts.potentialDuplicates }) }})
              </span>
            </p>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              :variant="strictDuplicateMatch ? 'secondary' : 'outline'"
              @click="toggleStrictDuplicateMatch"
            >
              {{ t('analytics.dataQuality.strictDuplicates') }}
            </Button>
            <Button
              v-if="visibleDuplicatePairs.length > 0 && !showDismissedDuplicates"
              size="sm"
              variant="outline"
              @click="dismissAllVisibleDuplicates"
            >
              <CheckCircle2Icon class="mr-1 size-3.5 text-emerald-500" />
              {{ t('analytics.dataQuality.dismissAll') }}
            </Button>
            <Button
              v-if="hiddenDuplicateCount > 0"
              size="sm"
              variant="outline"
              @click="showDismissedDuplicates = !showDismissedDuplicates"
            >
              <EyeOffIcon class="mr-1 size-3.5" />
              {{
                showDismissedDuplicates
                  ? t('analytics.dataQuality.hideDismissed')
                  : t('analytics.dataQuality.showDismissed', { count: hiddenDuplicateCount })
              }}
            </Button>
            <Button
              v-if="hiddenDuplicateCount > 0"
              size="sm"
              variant="outline"
              @click="resetDismissedDuplicates"
            >
              <RotateCcwIcon class="mr-1 size-3.5" />
              {{ t('analytics.dataQuality.resetDismissed') }}
            </Button>
          </div>
        </div>

        <div v-if="visibleDuplicatePairs.length === 0" class="text-muted-foreground py-3 text-center text-xs">
          {{ t('analytics.dataQuality.allDuplicatesDismissed') }}
        </div>

        <div v-else class="space-y-2">
          <div
            v-for="pair in visibleDuplicatePairs"
            :key="pairKey(pair)"
            :class="
              cn(
                'border-border/60 bg-muted/20 space-y-1.5 rounded-lg border p-3 text-xs',
                dismissedSet.has(pairKey(pair)) && 'opacity-60',
              )
            "
          >
            <div class="flex flex-wrap items-center justify-between gap-2 font-semibold">
              <span>
                {{ maskAmountText({ text: `${pair.amount.toFixed(2)} ${pair.currencyCode}` }) }}
                <span class="text-muted-foreground ml-1 font-normal">· Δ {{ pair.dateDiffDays }}d</span>
              </span>
              <Button
                v-if="!dismissedSet.has(pairKey(pair))"
                size="sm"
                variant="outline"
                class="h-7 text-[11px]"
                @click="dismissDuplicatePair(pair)"
              >
                <CheckCircle2Icon class="mr-1 size-3 text-emerald-500" />
                {{ t('analytics.dataQuality.notDuplicate') }}
              </Button>
              <Button
                v-else
                size="sm"
                variant="outline"
                class="h-7 text-[11px]"
                @click="restoreDuplicatePair(pair)"
              >
                <RotateCcwIcon class="mr-1 size-3" />
                {{ t('analytics.dataQuality.restorePair') }}
              </Button>
            </div>

            <div class="divide-border/40 divide-y">
              <div
                v-for="tx in pair.transactions"
                :key="tx.id"
                class="flex items-center justify-between gap-2 py-1.5"
              >
                <button
                  type="button"
                  class="hover:text-primary min-w-0 flex-1 text-left transition-colors"
                  @click="openTransactionEditor(tx.id)"
                >
                  <div class="truncate font-medium">
                    {{ tx.date }} · {{ tx.note || t('analytics.dataQuality.unnamedTx') }}
                  </div>
                  <div class="text-muted-foreground text-[11px]">
                    {{ tx.accountName }}<span v-if="tx.categoryName"> · {{ tx.categoryName }}</span>
                  </div>
                </button>
                <div class="flex shrink-0 items-center gap-1.5">
                  <Loader2Icon v-if="openingTxId === tx.id" class="size-3.5 animate-spin" />
                  <Button
                    size="sm"
                    variant="outline"
                    class="h-7 w-7 p-0 text-rose-500 hover:text-rose-500"
                    :disabled="savingTxId === tx.id"
                    :title="t('analytics.dataQuality.deleteTx')"
                    @click="confirmDeleteTxId = tx.id"
                  >
                    <Trash2Icon class="size-3.5" />
                  </Button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </Card>

      <!-- 4. Uncategorized Transactions (CLICK TO EDIT!) -->
      <Card
        v-if="(activeTab === 'all' || activeTab === 'uncategorized') && data.uncategorizedTransactions.length > 0"
        class="space-y-3 p-4"
      >
        <div>
          <h3 class="text-sm font-semibold">
            {{ t('analytics.dataQuality.sections.uncategorized') }} ({{ data.counts.uncategorized }})
          </h3>
          <p class="text-muted-foreground text-xs">{{ t('analytics.dataQuality.hints.uncategorized') }}</p>
        </div>

        <div class="divide-border/50 divide-y">
          <button
            v-for="tx in data.uncategorizedTransactions"
            :key="tx.id"
            type="button"
            class="hover:bg-muted/40 flex w-full items-center justify-between gap-2 rounded-md px-2 py-2 text-left transition-colors"
            @click="openTransactionEditor(tx.id)"
          >
            <div class="min-w-0">
              <div class="truncate text-sm font-medium">{{ tx.note || t('analytics.dataQuality.unnamedTx') }}</div>
              <div class="text-muted-foreground text-xs">{{ tx.date }} · {{ tx.accountName }}</div>
            </div>
            <div class="shrink-0 text-sm font-semibold tabular-nums">
              {{ formatBaseCurrency(tx.refAmount) }}
            </div>
          </button>
        </div>
      </Card>

      <!-- 5. No-Payee Expenses (CLICK TO EDIT + INLINE PAYEE DROPDOWN!) -->
      <Card
        v-if="(activeTab === 'all' || activeTab === 'noPayee') && data.noPayeeExpenses.length > 0"
        class="space-y-3 p-4"
      >
        <div>
          <h3 class="text-sm font-semibold">
            {{ t('analytics.dataQuality.sections.noPayee') }} ({{ data.counts.noPayee }})
          </h3>
          <p class="text-muted-foreground text-xs">{{ t('analytics.dataQuality.hints.noPayee') }}</p>
        </div>

        <div class="divide-border/50 max-h-[28rem] divide-y overflow-y-auto">
          <div
            v-for="tx in data.noPayeeExpenses"
            :key="tx.id"
            class="hover:bg-muted/30 flex flex-wrap items-center justify-between gap-2 rounded-md px-2 py-2 transition-colors"
          >
            <button
              type="button"
              class="min-w-0 flex-1 text-left"
              @click="openTransactionEditor(tx.id)"
            >
              <div class="hover:text-primary truncate text-sm font-medium transition-colors">
                {{ tx.note || t('analytics.dataQuality.unnamedTx') }}
              </div>
              <div class="text-muted-foreground text-xs">
                {{ tx.date }} · {{ tx.categoryName || '-' }} · {{ tx.accountName }}
              </div>
            </button>

            <div class="flex shrink-0 items-center gap-2">
              <div class="w-56">
                <PayeeSelectField
                  :model-value="null"
                  :placeholder="t('analytics.dataQuality.pickPayee')"
                  :disabled="savingTxId === tx.id"
                  size="xs"
                  @update:model-value="(payeeId) => assignPayee(tx.id, payeeId)"
                />
              </div>
              <span class="min-w-24 text-right text-sm font-semibold text-rose-500 tabular-nums">
                {{ maskAmountText({ text: `-${formatBaseCurrency(tx.refAmount)}` }) }}
              </span>
            </div>
          </div>
        </div>
      </Card>

      <!-- 6. Large Expenses Without Receipt (CLICK TO EDIT + CATEGORY EXCLUSIONS!) -->
      <Card
        v-if="(activeTab === 'all' || activeTab === 'noReceipt') && (data.largeNoReceiptExpenses.length > 0 || excludedReceiptCategoryIds.length > 0)"
        class="space-y-3 p-4"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 class="text-sm font-semibold">
              {{ t('analytics.dataQuality.sections.noReceipt') }} ({{ data.counts.largeNoReceipt }})
            </h3>
            <p class="text-muted-foreground text-xs">
              {{ t('analytics.dataQuality.hints.noReceipt', { threshold: formatBaseCurrency(data.receiptThreshold) }) }}
            </p>
          </div>
          <Button size="sm" variant="outline" @click="showExcludedCategories = !showExcludedCategories">
            {{
              excludedReceiptCategoryIds.length > 0
                ? t('analytics.dataQuality.excludedCategoriesCount', { count: excludedReceiptCategoryIds.length })
                : t('analytics.dataQuality.excludeCategories')
            }}
          </Button>
        </div>

        <div
          v-if="showExcludedCategories && flatCategories.length > 0"
          class="border-border/60 bg-muted/20 flex max-h-40 flex-wrap gap-1.5 overflow-y-auto rounded-lg border p-2.5"
        >
          <button
            v-for="cat in flatCategories"
            :key="cat.id"
            type="button"
            :class="
              cn(
                'rounded-md border px-2 py-1 text-[11px] transition-colors',
                excludedReceiptCategoryIds.includes(cat.id)
                  ? 'border-primary bg-primary/15 text-foreground font-medium'
                  : 'border-border bg-background text-muted-foreground hover:text-foreground',
              )
            "
            @click="toggleExcludedReceiptCategory(cat.id)"
          >
            {{ cat.name }}
          </button>
        </div>

        <div class="divide-border/50 max-h-96 divide-y overflow-y-auto">
          <button
            v-for="tx in data.largeNoReceiptExpenses"
            :key="tx.id"
            type="button"
            class="hover:bg-muted/40 flex w-full items-center justify-between gap-2 rounded-md px-2 py-2 text-left transition-colors"
            @click="openTransactionEditor(tx.id)"
          >
            <div class="min-w-0">
              <div class="truncate text-sm font-medium">{{ tx.note || t('analytics.dataQuality.unnamedTx') }}</div>
              <div class="text-muted-foreground text-xs">
                {{ tx.date }} · {{ tx.categoryName || '-' }} · {{ tx.accountName }}
              </div>
            </div>
            <div class="shrink-0 text-sm font-semibold text-rose-500 tabular-nums">
              {{ maskAmountText({ text: `-${formatBaseCurrency(tx.refAmount)}` }) }}
            </div>
          </button>
        </div>
      </Card>

      <!-- All clean state -->
      <Card v-if="data.totalIssues === 0 && data.counts.largeNoReceipt === 0" class="flex flex-col items-center gap-2 p-8 text-center">
        <CheckCircle2Icon class="size-10 text-emerald-500" />
        <p class="text-base font-semibold">{{ t('analytics.dataQuality.allCleanTitle') }}</p>
        <p class="text-muted-foreground text-sm">{{ t('analytics.dataQuality.allCleanDescription') }}</p>
      </Card>
    </template>

    <ResponsiveAlertDialog
      :open="Boolean(confirmDeleteTxId)"
      confirm-variant="destructive"
      :confirm-disabled="Boolean(savingTxId)"
      @update:open="(val) => { if (!val) confirmDeleteTxId = null; }"
      @confirm="confirmDeleteTx"
    >
      <template #title>{{ t('analytics.dataQuality.deleteTx') }}</template>
      <template #description>{{ t('analytics.dataQuality.confirmDelete') }}</template>
    </ResponsiveAlertDialog>

    <!-- Real transaction detail/edit modal -->
    <TransactionDetailsModal v-model:open="isDialogVisible" :mobile="isMobile">
      <ManageTransactionDialogContent v-bind="dialogProps" @close-modal="handleDialogClose" />
    </TransactionDetailsModal>
  </div>
</template>
