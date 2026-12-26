<script lang="ts" setup>
import { loadPayeeLookup, loadPayees } from '@/api/payees';
import {
  extractAttachmentReceiptItems,
  loadBrands,
  loadPendingEmailReceipts,
  loadProducts,
  loadReceiptItemsAnalytics,
  loadUnprocessedReceiptAttachments,
  saveTransactionReceiptItems,
} from '@/api/receipt-items';
import { VUE_QUERY_GLOBAL_PREFIXES } from '@/common/const';
import type { FormattedCategory } from '@/common/types';
import { Button } from '@/components/lib/ui/button';
import { PillTabs, type PillTabItem } from '@/components/lib/ui/pill-tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/lib/ui/select';
import { StatusBadge } from '@/components/lib/ui/status-badge';
import { useNotificationCenter } from '@/components/notification-center';
import EmailReceiptInbox from '@/components/receipt-items/email-receipt-inbox.vue';
import { formatProductUnit } from '@/components/receipt-items/format-unit';
import OpenTransactionModal from '@/components/receipt-items/open-transaction-modal.vue';
import ProductGroupsManager from '@/components/receipt-items/product-groups-manager.vue';
import ReceiptMultiSelect, { type ReceiptMultiSelectOption } from '@/components/receipt-items/receipt-multi-select.vue';
import type { Period } from '@/composable/use-period-navigation';
import { areAmountsHidden, maskAmountText } from '@/js/helpers/formatters';
import ReportControls from '@/pages/analytics/components/report-controls.vue';
import { useCategoriesStore, useTagsStore } from '@/stores';
import {
  type ReceiptAnalyticsGranularity,
  type ReceiptAnalyticsMetric,
  type ReceiptAnalyticsPriceBasis,
  type ReceiptAnalyticsResponse,
  type ReceiptAnalyticsSeriesBy,
  type UnprocessedReceiptAttachment,
} from '@bt/shared/types';
import {
  ArrowDownRightIcon,
  ArrowUpRightIcon,
  ChartLineIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CircleCheckIcon,
  FileSearchIcon,
  FileTextIcon,
  FolderTreeIcon,
  ImageIcon,
  InboxIcon,
  LoaderCircleIcon,
  PackageIcon,
  PercentIcon,
  PlayIcon,
  ReceiptTextIcon,
  SearchIcon,
  SparklesIcon,
  StoreIcon,
  TagIcon,
  TrendingDownIcon,
  TrendingUpIcon,
  TriangleAlertIcon,
  WalletIcon,
} from '@lucide/vue';
import { useQuery, useQueryClient } from '@tanstack/vue-query';
import { endOfDay, format, startOfDay, subMonths } from 'date-fns';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import InflationTrendChart from './inflation-trend-chart.vue';
import ReceiptItemsChart from './receipt-items-chart.vue';

const { t } = useI18n();
const { addErrorNotification, addSuccessNotification } = useNotificationCenter();
const queryClient = useQueryClient();
const categoriesStore = useCategoriesStore();
const tagsStore = useTagsStore();

onMounted(() => {
  if (!categoriesStore.isFetched) {
    void categoriesStore.loadCategories();
  }
  if (!tagsStore.isFetched) {
    void tagsStore.loadTags();
  }
});

type ActiveTab = 'inflation' | 'chart' | 'products' | 'inbox' | 'unprocessed';
type OverviewScope = 'all' | 'groceries' | 'other';
const activeTab = ref<ActiveTab>('inflation');
const overviewScope = ref<OverviewScope>('all');
const openTransactionModalRef = ref<InstanceType<typeof OpenTransactionModal> | null>(null);
const showMoreFilters = ref(false);
const overviewSearch = ref('');
const inflationSort = ref<'change' | 'spent' | 'name'>('change');

// Period & chart filters
const selectedPeriod = ref<Period>({
  from: startOfDay(subMonths(new Date(), 6)),
  to: endOfDay(new Date()),
});
const selectedProductIds = ref<string[]>([]);
const selectedCategoryIds = ref<string[]>([]);
const selectedTagIds = ref<string[]>([]);
const selectedPayeeIds = ref<string[]>([]);
const selectedBrands = ref<string[]>([]);
const metric = ref<ReceiptAnalyticsMetric>('totalSpent');
const priceBasis = ref<ReceiptAnalyticsPriceBasis>('original');
const seriesBy = ref<ReceiptAnalyticsSeriesBy>('store');
const granularity = ref<ReceiptAnalyticsGranularity>('purchase');

// Batch backfill state
const processingAttachmentId = ref<string | null>(null);
const batchProgress = ref<{ done: number; total: number } | null>(null);
const batchCancelled = ref(false);

const { data: allProducts } = useQuery({
  queryKey: ['receipt-products'],
  queryFn: () => loadProducts(),
});

const { data: payees } = useQuery({
  queryKey: ['receipt-analytics-payees'],
  queryFn: () => loadPayees({ limit: 500 }),
});

const { data: payeeLookup } = useQuery({
  queryKey: ['receipt-analytics-payee-logos'],
  queryFn: () => loadPayeeLookup(),
});

const { data: brands } = useQuery({
  queryKey: ['receipt-brands'],
  queryFn: () => loadBrands(),
});

const { data: unprocessed } = useQuery({
  queryKey: ['receipt-unprocessed-attachments'],
  queryFn: () => loadUnprocessedReceiptAttachments(),
});

const { data: pendingEmailInbox } = useQuery({
  queryKey: ['email-receipt-inbox', 'pending'],
  queryFn: () => loadPendingEmailReceipts({ status: 'pending' }),
});

const hasSpecificProduct = computed(() => selectedProductIds.value.length > 0);

watch(
  () => selectedProductIds.value.length,
  (next, prev) => {
    if (next > 0 && prev === 0) {
      metric.value = 'unitPrice';
    } else if (next === 0) {
      metric.value = 'totalSpent';
    }
  },
);

const productOptions = computed<ReceiptMultiSelectOption[]>(() =>
  (allProducts.value ?? []).map((p) => ({
    value: p.id,
    label: p.name,
    count: p.itemCount,
  })),
);

const categoryOptions = computed<ReceiptMultiSelectOption[]>(() => {
  const options: ReceiptMultiSelectOption[] = [];
  const walk = (nodes: FormattedCategory[], prefix = '') => {
    for (const node of nodes) {
      const label = prefix ? `${prefix} › ${node.name}` : node.name;
      options.push({ value: node.id, label, color: node.color });
      if (node.subCategories?.length) {
        walk(node.subCategories, label);
      }
    }
  };
  walk(categoriesStore.formattedCategories);
  return options;
});

const tagOptions = computed<ReceiptMultiSelectOption[]>(() =>
  tagsStore.tags.map((tag) => ({
    value: tag.id,
    label: tag.name,
    color: tag.color,
  })),
);

const storeOptions = computed<ReceiptMultiSelectOption[]>(() =>
  (payees.value ?? []).map((p) => ({
    value: p.id,
    label: p.name,
  })),
);

const brandOptions = computed<ReceiptMultiSelectOption[]>(() =>
  (brands.value ?? []).map((b) => ({
    value: b.brand,
    label: b.brand,
    count: b.itemCount,
  })),
);

const mainTabs = computed<PillTabItem[]>(() => [
  {
    value: 'inflation',
    label: t('analytics.receiptItems.tabs.inflation'),
    icon: PercentIcon,
  },
  {
    value: 'chart',
    label: t('analytics.receiptItems.tabs.chart'),
    icon: ChartLineIcon,
  },
  {
    value: 'products',
    label: t('analytics.receiptItems.tabs.products', { count: allProducts.value?.length ?? 0 }),
    icon: PackageIcon,
  },
  {
    value: 'inbox',
    label: t('analytics.receiptItems.tabs.inbox', { count: pendingEmailInbox.value?.length ?? 0 }),
    icon: InboxIcon,
  },
  {
    value: 'unprocessed',
    label: t('analytics.receiptItems.tabs.unprocessed', { count: unprocessed.value?.length ?? 0 }),
    icon: FileSearchIcon,
  },
]);

const activeMoreFiltersCount = computed(
  () =>
    (selectedCategoryIds.value.length ? 1 : 0) +
    (selectedTagIds.value.length ? 1 : 0) +
    (selectedBrands.value.length ? 1 : 0) +
    (seriesBy.value !== 'store' ? 1 : 0) +
    (granularity.value !== 'purchase' ? 1 : 0) +
    (priceBasis.value !== 'original' ? 1 : 0),
);

const hasActiveChartFilters = computed(
  () =>
    selectedProductIds.value.length > 0 ||
    selectedPayeeIds.value.length > 0 ||
    activeMoreFiltersCount.value > 0,
);

const resetChartFilters = () => {
  selectedProductIds.value = [];
  selectedCategoryIds.value = [];
  selectedTagIds.value = [];
  selectedPayeeIds.value = [];
  selectedBrands.value = [];
  seriesBy.value = 'store';
  granularity.value = 'purchase';
  priceBasis.value = 'original';
  selectedPeriod.value = {
    from: startOfDay(subMonths(new Date(), 6)),
    to: endOfDay(new Date()),
  };
};

const metricTabs = computed<PillTabItem[]>(() => [
  { value: 'unitPrice', label: t('analytics.receiptItems.metrics.unitPrice') },
  { value: 'totalSpent', label: t('analytics.receiptItems.metrics.totalSpent') },
  { value: 'quantity', label: t('analytics.receiptItems.metrics.quantity') },
]);

const priceBasisTabs = computed<PillTabItem[]>(() => [
  { value: 'original', label: t('analytics.receiptItems.priceBasis.original') },
  { value: 'paid', label: t('analytics.receiptItems.priceBasis.paid') },
]);

const analyticsParams = computed(() => ({
  productIds: selectedProductIds.value.length ? selectedProductIds.value : undefined,
  categoryIds: selectedCategoryIds.value.length ? selectedCategoryIds.value : undefined,
  tagIds: selectedTagIds.value.length ? selectedTagIds.value : undefined,
  payeeIds: selectedPayeeIds.value.length ? selectedPayeeIds.value : undefined,
  brands: selectedBrands.value.length ? selectedBrands.value : undefined,
  dateFrom: format(selectedPeriod.value.from, 'yyyy-MM-dd'),
  dateTo: format(selectedPeriod.value.to, 'yyyy-MM-dd'),
  metric: metric.value,
  priceBasis: priceBasis.value,
  seriesBy: seriesBy.value,
  granularity: granularity.value,
}));

const DAILY_GROCERY_CATEGORY_NAMES = new Set([
  'groceries',
  'grocery',
  'supermarket',
  'household & cleaning',
  'household',
  'cleaning',
  'personal care & hygiene',
  'personal care',
  'hygiene',
  'élelmiszer',
  'élelmiszerek',
  'bevásárlás',
  'napi bevásárlás',
  'szupermarket',
  'háztartás',
  'háztartás és tisztítás',
  'tisztítószerek',
  'személyes higiénia',
  'testápolás',
  'drogéria',
  'продукти',
  'продукти харчування',
  'супермаркет',
  'бакалія',
  'побут',
  'побутова хімія',
  'прибирання',
  'гігієна',
  'особиста гігієна',
  'догляд за собою',
  'господарчі товари',
]);

const dailyGroceryCategoryIds = computed<string[]>(() => {
  const ids: string[] = [];
  const walk = (nodes: FormattedCategory[], inSubtree = false) => {
    for (const node of nodes) {
      const isMatch = inSubtree || DAILY_GROCERY_CATEGORY_NAMES.has(node.name.trim().toLowerCase());
      if (isMatch) {
        ids.push(node.id);
      }
      if (node.subCategories?.length) {
        walk(node.subCategories, isMatch);
      }
    }
  };
  walk(categoriesStore.formattedCategories);
  return ids;
});

const overviewScopeTabs = computed<PillTabItem[]>(() => [
  { value: 'all', label: t('analytics.receiptItems.overview.scopeAll') },
  { value: 'groceries', label: t('analytics.receiptItems.overview.scopeGroceries') },
  { value: 'other', label: t('analytics.receiptItems.overview.scopeOther') },
]);

const overviewParams = computed(() => {
  const groceryIds = dailyGroceryCategoryIds.value;
  return {
    categoryIds: overviewScope.value === 'groceries' && groceryIds.length ? groceryIds : undefined,
    excludeCategoryIds: overviewScope.value === 'other' && groceryIds.length ? groceryIds : undefined,
    dateFrom: format(selectedPeriod.value.from, 'yyyy-MM-dd'),
    dateTo: format(selectedPeriod.value.to, 'yyyy-MM-dd'),
    metric: 'totalSpent' as ReceiptAnalyticsMetric,
    priceBasis: priceBasis.value,
    seriesBy: 'store' as ReceiptAnalyticsSeriesBy,
    granularity: 'month' as ReceiptAnalyticsGranularity,
  };
});

const { data: overviewAnalytics, isLoading: isOverviewLoading } = useQuery({
  queryKey: computed(() => ['receipt-analytics', 'overview', overviewScope.value, overviewParams.value]),
  queryFn: (): Promise<ReceiptAnalyticsResponse> => {
    if (overviewScope.value === 'groceries' && dailyGroceryCategoryIds.value.length === 0) {
      return Promise.resolve({
        metric: 'totalSpent',
        seriesBy: 'store',
        granularity: 'month',
        priceBasis: priceBasis.value,
        series: [],
        summary: {
          currencyCode: '',
          unitLabel: null,
          itemCount: 0,
          totalSpent: 0,
          totalQuantity: 0,
          latestUnitPrice: null,
          minUnitPrice: null,
          maxUnitPrice: null,
          priceChangePercent: null,
          totalDiscountSaved: 0,
        },
        storeComparison: [],
        storeBasketComparison: [],
        sharedProducts: [],
        categoryBreakdown: [],
        tagBreakdown: [],
        inflation: null,
      });
    }
    return loadReceiptItemsAnalytics(overviewParams.value);
  },
  enabled: computed(() => categoriesStore.isFetched || overviewScope.value === 'all'),
});

const { data: analytics, isLoading: isAnalyticsLoading } = useQuery({
  queryKey: computed(() => ['receipt-analytics', analyticsParams.value]),
  queryFn: () => loadReceiptItemsAnalytics(analyticsParams.value),
  enabled: computed(() => activeTab.value === 'chart'),
});

const cheapestOverallStore = computed(() => overviewAnalytics.value?.storeBasketComparison?.[0] ?? null);

const biggestPriceJumpItem = computed(() => {
  const items = overviewAnalytics.value?.inflation?.items ?? [];
  if (!items.length) return null;
  return [...items].sort((a, b) => b.changePercent - a.changePercent)[0] ?? null;
});

const filteredSharedProducts = computed(() => {
  const rows = overviewAnalytics.value?.sharedProducts ?? [];
  const q = overviewSearch.value.trim().toLowerCase();
  if (!q) return rows;
  return rows.filter(
    (row) =>
      row.productName.toLowerCase().includes(q) ||
      row.stores.some((s) => s.storeName.toLowerCase().includes(q)),
  );
});

const filteredInflationItems = computed(() => {
  const rows = [...(overviewAnalytics.value?.inflation?.items ?? [])];
  const q = overviewSearch.value.trim().toLowerCase();
  const filtered = q ? rows.filter((item) => item.productName.toLowerCase().includes(q)) : rows;
  if (inflationSort.value === 'name') {
    return [...filtered].sort((a, b) => a.productName.localeCompare(b.productName));
  }
  if (inflationSort.value === 'spent') {
    return [...filtered].sort((a, b) => b.totalSpent - a.totalSpent);
  }
  return [...filtered].sort((a, b) => Math.abs(b.changePercent) - Math.abs(a.changePercent));
});

const distinctStoreCount = computed(() => {
  const names = new Set(
    (analytics.value?.series ?? []).flatMap((s) => s.points.map((p) => p.storeName)).filter(Boolean),
  );
  if (names.size > 0) return names.size;
  return seriesBy.value === 'store' ? (analytics.value?.series.length ?? 0) : 0;
});

const batchProgressPercent = computed(() => {
  if (!batchProgress.value || batchProgress.value.total === 0) return 0;
  return Math.round((batchProgress.value.done / batchProgress.value.total) * 100);
});

const toggleCategoryFilter = ({ categoryId }: { categoryId: string | null }) => {
  if (!categoryId) return;
  if (selectedCategoryIds.value.includes(categoryId)) {
    selectedCategoryIds.value = selectedCategoryIds.value.filter((id) => id !== categoryId);
  } else {
    selectedCategoryIds.value = [...selectedCategoryIds.value, categoryId];
  }
};

const toggleTagFilter = ({ tagId }: { tagId: string | null }) => {
  if (!tagId) return;
  if (selectedTagIds.value.includes(tagId)) {
    selectedTagIds.value = selectedTagIds.value.filter((id) => id !== tagId);
  } else {
    selectedTagIds.value = [...selectedTagIds.value, tagId];
  }
};

const selectProductFromInflation = ({ productId }: { productId: string }) => {
  selectedProductIds.value = [productId];
  activeTab.value = 'chart';
};

const invalidateAll = async () => {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ['receipt-items'] }),
    queryClient.invalidateQueries({ queryKey: ['receipt-products'] }),
    queryClient.invalidateQueries({ queryKey: ['receipt-product-details'] }),
    queryClient.invalidateQueries({ queryKey: ['receipt-brands'] }),
    queryClient.invalidateQueries({ queryKey: ['receipt-brand-items'] }),
    queryClient.invalidateQueries({ queryKey: ['receipt-analytics'] }),
    queryClient.invalidateQueries({ queryKey: ['receipt-unprocessed-attachments'] }),
    queryClient.invalidateQueries({ queryKey: [VUE_QUERY_GLOBAL_PREFIXES.transactionChange] }),
  ]);
};

const formatMoney = ({ value, currencyCode }: { value: number; currencyCode: string }): string =>
  maskAmountText({
    text: `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value)} ${currencyCode}`,
  });

const formatUnitPrice = ({
  value,
  currencyCode,
  unitLabel,
}: {
  value: number;
  currencyCode: string;
  unitLabel: string | null;
}): string => {
  if (areAmountsHidden.value) return maskAmountText({ text: '' });
  const label = formatProductUnit(unitLabel, t);
  return label ? `${formatMoney({ value, currencyCode })}/${label}` : formatMoney({ value, currencyCode });
};

const processSingleAttachment = async ({
  attachment,
  skipInvalidate = false,
}: {
  attachment: UnprocessedReceiptAttachment;
  skipInvalidate?: boolean;
}) => {
  processingAttachmentId.value = attachment.attachmentId;
  try {
    const extracted = await extractAttachmentReceiptItems({ attachmentId: attachment.attachmentId });
    if (extracted.items.length === 0) {
      return 0;
    }
    await saveTransactionReceiptItems({
      transactionId: attachment.transactionId,
      attachmentId: attachment.attachmentId,
      items: extracted.items.map((item) => ({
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
        originalTotalPrice: item.originalTotalPrice,
        discountAmount: item.discountAmount,
        position: item.position,
      })),
    });
    if (!skipInvalidate) {
      await invalidateAll();
    }
    return extracted.items.length;
  } finally {
    processingAttachmentId.value = null;
  }
};

const handleProcessOne = async ({ attachment }: { attachment: UnprocessedReceiptAttachment }) => {
  try {
    const count = await processSingleAttachment({ attachment });
    addSuccessNotification(
      t('analytics.receiptItems.notifications.extractedOne', { filename: attachment.filename, count }),
    );
  } catch (error) {
    addErrorNotification(
      error instanceof Error
        ? error.message
        : t('analytics.receiptItems.notifications.extractFailed', { filename: attachment.filename }),
    );
  }
};

const handleCancelBatch = () => {
  batchCancelled.value = true;
};

onBeforeUnmount(() => {
  batchCancelled.value = true;
});

const handleProcessAll = async () => {
  const list = [...(unprocessed.value ?? [])];
  if (!list.length) return;
  batchCancelled.value = false;
  batchProgress.value = { done: 0, total: list.length };
  let failed = 0;
  let processed = 0;

  try {
    for (const attachment of list) {
      if (batchCancelled.value) break;
      try {
        await processSingleAttachment({ attachment, skipInvalidate: true });
      } catch {
        failed += 1;
      }
      processed += 1;
      batchProgress.value = { done: processed, total: list.length };
    }
  } finally {
    const wasCancelled = batchCancelled.value;
    batchCancelled.value = false;
    batchProgress.value = null;
    await invalidateAll();

    if (wasCancelled) {
      addSuccessNotification(
        t('analytics.receiptItems.notifications.batchCancelled', { done: processed, total: list.length }),
      );
    } else {
      const succeeded = processed - failed;
      addSuccessNotification(
        failed
          ? t('analytics.receiptItems.notifications.batchPartial', { succeeded, total: processed, failed })
          : t('analytics.receiptItems.notifications.batchDone', { total: processed }),
      );
    }
  }
};
</script>

<template>
  <div class="@container/receipt-items space-y-5">
    <!-- Top navigation pills -->
    <PillTabs :model-value="activeTab" :items="mainTabs" @update:model-value="activeTab = $event as ActiveTab" />

    <!-- TAB 1: INFLATION & STORES (zero-filter simple view) -->
    <template v-if="activeTab === 'inflation'">
      <ReportControls v-model:period="selectedPeriod">
        <PillTabs
          :model-value="overviewScope"
          :items="overviewScopeTabs"
          size="sm"
          @update:model-value="overviewScope = $event as OverviewScope"
        />
        <PillTabs
          :model-value="priceBasis"
          :items="priceBasisTabs"
          size="sm"
          @update:model-value="priceBasis = $event as ReceiptAnalyticsPriceBasis"
        />
        <div class="relative w-full min-w-[200px] sm:w-64">
          <SearchIcon class="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2" />
          <input
            v-model="overviewSearch"
            type="text"
            :placeholder="$t('analytics.receiptItems.overview.searchPlaceholder')"
            class="border-input bg-input-background focus:border-ring focus:ring-ring/25 h-8 w-full rounded-md border pr-2.5 pl-8 text-xs focus:ring-[3px] focus:outline-hidden"
          />
        </div>
      </ReportControls>

      <template v-if="isOverviewLoading">
        <div class="grid grid-cols-1 gap-3 @sm/receipt-items:grid-cols-2 @xl/receipt-items:grid-cols-4">
          <div v-for="n in 4" :key="`ov-skel-${n}`" class="border-border bg-card rounded-xl border p-4">
            <div class="bg-muted mb-2 h-3.5 w-24 animate-pulse rounded" />
            <div class="bg-muted h-7 w-28 animate-pulse rounded" />
          </div>
        </div>
        <div class="border-border bg-card rounded-xl border p-4">
          <div class="bg-muted/50 h-56 w-full animate-pulse rounded-lg" />
        </div>
      </template>

      <template v-else-if="overviewAnalytics">
        <!-- Unit mismatch warning -->
        <div
          v-if="overviewAnalytics.unitWarnings?.length"
          class="border-warning-text/30 bg-warning-text/10 flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 text-xs"
        >
          <div class="flex min-w-0 items-start gap-2.5">
            <TriangleAlertIcon class="text-warning-text mt-0.5 size-4 shrink-0" />
            <div class="space-y-0.5">
              <div class="font-semibold">
                {{
                  $t('analytics.receiptItems.unitWarnings.title', {
                    count: overviewAnalytics.unitWarnings.length,
                  })
                }}
              </div>
              <div class="text-muted-foreground">
                {{
                  overviewAnalytics.unitWarnings
                    .slice(0, 4)
                    .map((w) => {
                      const units = w.detectedUnits.map((u) => formatProductUnit(u, t)).filter(Boolean).join(' / ');
                      return units ? `${w.productName} (${units})` : w.productName;
                    })
                    .join(', ')
                }}
                <span v-if="overviewAnalytics.unitWarnings.length > 4">
                  +{{ overviewAnalytics.unitWarnings.length - 4 }}
                </span>
              </div>
            </div>
          </div>
          <Button type="button" variant="outline" size="sm" @click="activeTab = 'products'">
            {{ $t('analytics.receiptItems.unitWarnings.fixButton') }}
          </Button>
        </div>

        <!-- 4 crisp KPI cards -->
        <div class="grid grid-cols-1 gap-3 @sm/receipt-items:grid-cols-2 @xl/receipt-items:grid-cols-4">
          <div class="border-border bg-card shadow-card rounded-xl border p-4 dark:shadow-none">
            <div class="text-muted-foreground flex items-center justify-between text-xs font-medium">
              <span>{{ $t('analytics.receiptItems.summary.personalInflation') }}</span>
              <PercentIcon class="text-muted-foreground size-4" />
            </div>
            <div
              class="mt-1.5 text-xl font-bold tabular-nums @xl/receipt-items:text-2xl"
              :class="
                overviewAnalytics.inflation
                  ? overviewAnalytics.inflation.basketChangePercent > 0
                    ? 'text-app-expense-color'
                    : overviewAnalytics.inflation.basketChangePercent < 0
                      ? 'text-app-income-color'
                      : ''
                  : ''
              "
            >
              {{
                overviewAnalytics.inflation
                  ? `${overviewAnalytics.inflation.basketChangePercent > 0 ? '+' : ''}${overviewAnalytics.inflation.basketChangePercent}%`
                  : '–'
              }}
            </div>
            <div class="text-muted-foreground mt-1 text-xs tabular-nums">
              {{
                overviewAnalytics.inflation
                  ? $t('analytics.receiptItems.summary.trackedProducts', {
                      count: overviewAnalytics.inflation.trackedProductCount,
                    })
                  : $t('analytics.receiptItems.summary.notEnoughRepeatPurchases')
              }}
            </div>
          </div>

          <div class="border-border bg-card shadow-card rounded-xl border p-4 dark:shadow-none">
            <div class="text-muted-foreground flex items-center justify-between text-xs font-medium">
              <span>{{ $t('analytics.receiptItems.overview.cheapestStore') }}</span>
              <StoreIcon class="text-muted-foreground size-4" />
            </div>
            <div class="mt-1.5 truncate text-xl font-bold @xl/receipt-items:text-2xl">
              {{ cheapestOverallStore ? cheapestOverallStore.storeName : '–' }}
            </div>
            <div class="text-muted-foreground mt-1 text-xs tabular-nums">
              {{
                cheapestOverallStore
                  ? $t('analytics.receiptItems.overview.cheapestStoreMeta', {
                      wins: cheapestOverallStore.cheapestWinsCount,
                      shared: cheapestOverallStore.sharedProductCount,
                    })
                  : $t('analytics.receiptItems.overview.needTwoStores')
              }}
            </div>
          </div>

          <button
            type="button"
            class="border-border bg-card shadow-card hover:bg-muted/30 rounded-xl border p-4 text-left transition-colors disabled:cursor-default disabled:hover:bg-card dark:shadow-none"
            :disabled="!biggestPriceJumpItem"
            @click="biggestPriceJumpItem && selectProductFromInflation({ productId: biggestPriceJumpItem.productId })"
          >
            <div class="text-muted-foreground flex items-center justify-between text-xs font-medium">
              <span>{{ $t('analytics.receiptItems.overview.biggestJump') }}</span>
              <TrendingUpIcon class="text-app-expense-color size-4" />
            </div>
            <div class="mt-1.5 truncate text-lg font-bold @xl/receipt-items:text-xl">
              {{ biggestPriceJumpItem ? biggestPriceJumpItem.productName : '–' }}
            </div>
            <div
              v-if="biggestPriceJumpItem"
              class="mt-1 text-xs font-semibold tabular-nums"
              :class="biggestPriceJumpItem.changePercent > 0 ? 'text-app-expense-color' : 'text-app-income-color'"
            >
              {{ `${biggestPriceJumpItem.changePercent > 0 ? '+' : ''}${biggestPriceJumpItem.changePercent}%` }}
              <span class="text-muted-foreground ml-1 font-normal">
                ({{ biggestPriceJumpItem.firstDate }} → {{ biggestPriceJumpItem.latestDate }})
              </span>
            </div>
          </button>

          <div class="border-border bg-card shadow-card rounded-xl border p-4 dark:shadow-none">
            <div class="text-muted-foreground flex items-center justify-between text-xs font-medium">
              <span>{{
                overviewAnalytics.summary.totalDiscountSaved > 0
                  ? $t('analytics.receiptItems.overview.discountsSaved')
                  : $t('analytics.receiptItems.summary.totalSpent', { count: overviewAnalytics.summary.itemCount })
              }}</span>
              <WalletIcon class="text-muted-foreground size-4" />
            </div>
            <div class="mt-1.5 text-xl font-bold tabular-nums @xl/receipt-items:text-2xl">
              {{
                formatMoney({
                  value:
                    overviewAnalytics.summary.totalDiscountSaved > 0
                      ? overviewAnalytics.summary.totalDiscountSaved
                      : overviewAnalytics.summary.totalSpent,
                  currencyCode: overviewAnalytics.summary.currencyCode,
                })
              }}
            </div>
            <div class="text-muted-foreground mt-1 text-xs tabular-nums">
              {{
                $t('analytics.receiptItems.summary.totalSpent', { count: overviewAnalytics.summary.itemCount })
              }}:
              {{
                formatMoney({
                  value: overviewAnalytics.summary.totalSpent,
                  currencyCode: overviewAnalytics.summary.currencyCode,
                })
              }}
            </div>
          </div>
        </div>

        <!-- Monthly personal inflation index curve -->
        <div class="border-border bg-card shadow-card grid gap-3 rounded-xl border p-4 dark:shadow-none">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 class="flex items-center gap-2 text-sm font-semibold">
                <PercentIcon class="text-muted-foreground size-4" />
                {{ $t('analytics.receiptItems.inflation.monthlyCurveTitle') }}
              </h3>
              <p class="text-muted-foreground text-xs">
                {{ $t('analytics.receiptItems.inflation.monthlyCurveSubtitle') }}
              </p>
            </div>
            <StatusBadge
              v-if="overviewAnalytics.inflation"
              :variant="
                overviewAnalytics.inflation.basketChangePercent > 0.5
                  ? 'destructive'
                  : overviewAnalytics.inflation.basketChangePercent < -0.5
                    ? 'success'
                    : 'neutral'
              "
            >
              {{
                `${overviewAnalytics.inflation.basketChangePercent > 0 ? '+' : ''}${overviewAnalytics.inflation.basketChangePercent}%`
              }}
            </StatusBadge>
          </div>

          <InflationTrendChart
            v-if="overviewAnalytics.inflation?.monthlyIndex && overviewAnalytics.inflation.monthlyIndex.length >= 2"
            :points="overviewAnalytics.inflation.monthlyIndex"
          />
          <p v-else class="text-muted-foreground py-8 text-center text-xs">
            {{ $t('analytics.receiptItems.inflation.needTwoMonths') }}
          </p>
        </div>

        <!-- Overall Store Basket Comparison -->
        <div class="border-border bg-card shadow-card grid gap-3 rounded-xl border p-4 dark:shadow-none">
          <div>
            <h3 class="flex items-center gap-2 text-sm font-semibold">
              <StoreIcon class="text-muted-foreground size-4" />
              {{ $t('analytics.receiptItems.overview.storeBasketTitle') }}
            </h3>
            <p class="text-muted-foreground text-xs">
              {{ $t('analytics.receiptItems.overview.storeBasketSubtitle') }}
            </p>
          </div>

          <div v-if="overviewAnalytics.storeBasketComparison?.length" class="overflow-x-auto">
            <table class="w-full text-left text-xs">
              <thead>
                <tr class="border-border text-muted-foreground border-b">
                  <th class="pr-3 pb-2 font-medium">{{ $t('analytics.receiptItems.storeComparison.store') }}</th>
                  <th class="px-3 pb-2 text-right font-medium">{{ $t('analytics.receiptItems.overview.sharedItems') }}</th>
                  <th class="px-3 pb-2 text-right font-medium">{{ $t('analytics.receiptItems.overview.wins') }}</th>
                  <th class="px-3 pb-2 text-right font-medium">{{ $t('analytics.receiptItems.overview.basketIndex') }}</th>
                  <th class="px-3 pb-2 text-right font-medium">{{ $t('analytics.receiptItems.overview.sharedSpent') }}</th>
                  <th class="pb-2 pl-3 text-right font-medium">{{ $t('analytics.receiptItems.storeComparison.diff') }}</th>
                </tr>
              </thead>
              <tbody class="divide-border/60 divide-y tabular-nums">
                <tr
                  v-for="(row, idx) in overviewAnalytics.storeBasketComparison"
                  :key="row.payeeId ?? row.storeName"
                >
                  <td class="py-2.5 pr-3 font-medium">
                    <div class="flex items-center gap-2">
                      <span>{{ row.storeName }}</span>
                      <StatusBadge v-if="idx === 0" variant="success">
                        {{ $t('analytics.receiptItems.storeComparison.cheapest') }}
                      </StatusBadge>
                    </div>
                  </td>
                  <td class="px-3 py-2.5 text-right">{{ row.sharedProductCount }}</td>
                  <td class="px-3 py-2.5 text-right">{{ row.cheapestWinsCount }}</td>
                  <td class="px-3 py-2.5 text-right font-semibold">{{ row.basketIndex.toFixed(1) }}</td>
                  <td class="px-3 py-2.5 text-right">
                    {{ formatMoney({ value: row.totalSharedSpent, currencyCode: overviewAnalytics.summary.currencyCode }) }}
                  </td>
                  <td class="py-2.5 pl-3 text-right">
                    <StatusBadge :variant="row.avgDiffVsCheapestPercent <= 0.5 ? 'success' : 'warning'">
                      {{
                        row.avgDiffVsCheapestPercent <= 0
                          ? `${row.avgDiffVsCheapestPercent}%`
                          : `+${row.avgDiffVsCheapestPercent}%`
                      }}
                    </StatusBadge>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <p v-else class="text-muted-foreground py-6 text-center text-xs">
            {{ $t('analytics.receiptItems.overview.needTwoStores') }}
          </p>
        </div>

        <!-- Shared Products Matrix (across 2+ stores) -->
        <div
          v-if="filteredSharedProducts.length"
          class="border-border bg-card shadow-card grid gap-3 rounded-xl border p-4 dark:shadow-none"
        >
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 class="text-sm font-semibold">
                {{ $t('analytics.receiptItems.overview.sharedMatrixTitle') }}
              </h3>
              <p class="text-muted-foreground text-xs">
                {{ $t('analytics.receiptItems.overview.sharedMatrixSubtitle', { count: filteredSharedProducts.length }) }}
              </p>
            </div>
          </div>

          <div class="divide-border/60 divide-y">
            <button
              v-for="item in filteredSharedProducts"
              :key="item.productId"
              type="button"
              class="hover:bg-muted/40 flex w-full flex-col gap-2 rounded-lg px-2 py-2.5 text-left transition-colors sm:flex-row sm:items-center sm:justify-between"
              @click="selectProductFromInflation({ productId: item.productId })"
            >
              <div class="min-w-0">
                <div class="flex items-center gap-2">
                  <span class="truncate text-sm font-medium">{{ item.productName }}</span>
                  <StatusBadge v-if="item.unitLabel" variant="neutral">{{ formatProductUnit(item.unitLabel, t) }}</StatusBadge>
                  <StatusBadge v-if="item.spreadPercent >= 10" variant="warning">
                    ±{{ item.spreadPercent }}%
                  </StatusBadge>
                </div>
                <div class="mt-1 flex flex-wrap gap-1.5">
                  <span
                    v-for="s in item.stores"
                    :key="s.payeeId ?? s.storeName"
                    :class="[
                      'inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] tabular-nums',
                      s.isCheapest
                        ? 'border-app-income-color/40 bg-app-income-color/10 text-app-income-color font-semibold'
                        : 'border-border bg-muted/40 text-muted-foreground',
                    ]"
                  >
                    <span>{{ s.storeName }}:</span>
                    <span>
                      {{
                        formatUnitPrice({
                          value: s.avgUnitPrice,
                          currencyCode: overviewAnalytics.summary.currencyCode,
                          unitLabel: item.unitLabel,
                        })
                      }}
                    </span>
                    <span v-if="!s.isCheapest && s.diffFromCheapestPercent > 0" class="opacity-75">
                      (+{{ s.diffFromCheapestPercent }}%)
                    </span>
                  </span>
                </div>
              </div>
              <div class="text-muted-foreground shrink-0 text-[11px] tabular-nums sm:text-right">
                {{ formatMoney({ value: item.totalSpent, currencyCode: overviewAnalytics.summary.currencyCode }) }}
              </div>
            </button>
          </div>
        </div>

        <!-- Full Personal Inflation Product Table -->
        <div
          v-if="overviewAnalytics.inflation && filteredInflationItems.length"
          class="border-border bg-card shadow-card grid gap-3 rounded-xl border p-4 dark:shadow-none"
        >
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 class="text-sm font-semibold">
                {{ $t('analytics.receiptItems.inflation.title') }}
              </h3>
              <p class="text-muted-foreground text-xs tabular-nums">
                {{
                  $t('analytics.receiptItems.inflation.summaryLine', {
                    increased: overviewAnalytics.inflation.increasedCount,
                    decreased: overviewAnalytics.inflation.decreasedCount,
                    unchanged: overviewAnalytics.inflation.unchangedCount,
                  })
                }}
              </p>
            </div>
            <div class="flex items-center gap-1">
              <Button
                type="button"
                size="sm"
                :variant="inflationSort === 'change' ? 'secondary' : 'ghost'"
                @click="inflationSort = 'change'"
              >
                {{ $t('analytics.receiptItems.inflation.sortChange') }}
              </Button>
              <Button
                type="button"
                size="sm"
                :variant="inflationSort === 'spent' ? 'secondary' : 'ghost'"
                @click="inflationSort = 'spent'"
              >
                {{ $t('analytics.receiptItems.inflation.sortSpent') }}
              </Button>
              <Button
                type="button"
                size="sm"
                :variant="inflationSort === 'name' ? 'secondary' : 'ghost'"
                @click="inflationSort = 'name'"
              >
                {{ $t('analytics.receiptItems.inflation.sortName') }}
              </Button>
            </div>
          </div>

          <div class="overflow-x-auto">
            <table class="w-full text-left text-xs">
              <thead>
                <tr class="border-border text-muted-foreground border-b">
                  <th class="pr-3 pb-2 font-medium">{{ $t('analytics.receiptItems.filters.product') }}</th>
                  <th class="px-3 pb-2 text-right font-medium">{{ $t('analytics.receiptItems.inflation.firstAvg') }}</th>
                  <th class="px-3 pb-2 text-right font-medium">{{ $t('analytics.receiptItems.inflation.latestAvg') }}</th>
                  <th class="px-3 pb-2 text-right font-medium">{{ $t('analytics.receiptItems.inflation.spent') }}</th>
                  <th class="pb-2 pl-3 text-right font-medium">{{ $t('analytics.receiptItems.inflation.change') }}</th>
                </tr>
              </thead>
              <tbody class="divide-border/60 divide-y tabular-nums">
                <tr
                  v-for="item in filteredInflationItems"
                  :key="item.productId"
                  class="hover:bg-muted/40 cursor-pointer transition-colors"
                  @click="selectProductFromInflation({ productId: item.productId })"
                >
                  <td class="py-2.5 pr-3 font-medium">
                    <div class="flex items-center gap-1.5">
                      <span>{{ item.productName }}</span>
                      <span class="text-muted-foreground text-[11px]">({{ item.purchaseCount }})</span>
                    </div>
                  </td>
                  <td class="px-3 py-2.5 text-right">
                    <div>
                      {{
                        formatUnitPrice({
                          value: item.firstPrice,
                          currencyCode: overviewAnalytics.summary.currencyCode,
                          unitLabel: item.unitLabel,
                        })
                      }}
                    </div>
                    <div class="text-muted-foreground text-[10px]">{{ item.firstDate }}</div>
                  </td>
                  <td class="px-3 py-2.5 text-right font-medium">
                    <div>
                      {{
                        formatUnitPrice({
                          value: item.latestPrice,
                          currencyCode: overviewAnalytics.summary.currencyCode,
                          unitLabel: item.unitLabel,
                        })
                      }}
                    </div>
                    <div class="text-muted-foreground text-[10px]">{{ item.latestDate }}</div>
                  </td>
                  <td class="px-3 py-2.5 text-right">
                    {{ formatMoney({ value: item.totalSpent, currencyCode: overviewAnalytics.summary.currencyCode }) }}
                  </td>
                  <td class="py-2.5 pl-3 text-right">
                    <StatusBadge
                      :variant="
                        item.changePercent > 0.5 ? 'destructive' : item.changePercent < -0.5 ? 'success' : 'neutral'
                      "
                    >
                      {{ `${item.changePercent > 0 ? '+' : ''}${item.changePercent}%` }}
                    </StatusBadge>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </template>
    </template>

    <!-- TAB 2: CHART & FILTERS (simplified default view with collapsible More filters) -->
    <template v-else-if="activeTab === 'chart'">
      <ReportControls v-model:period="selectedPeriod">
        <Button v-if="hasActiveChartFilters" type="button" variant="ghost" size="sm" @click="resetChartFilters">
          {{ $t('analytics.receiptItems.filters.reset') }}
        </Button>
        <Button type="button" variant="outline" size="sm" @click="showMoreFilters = !showMoreFilters">
          <span>{{ $t('analytics.receiptItems.filters.moreFilters') }}</span>
          <StatusBadge v-if="activeMoreFiltersCount > 0" variant="info" class="ml-1.5">
            {{ activeMoreFiltersCount }}
          </StatusBadge>
          <ChevronUpIcon v-if="showMoreFilters" class="ml-1.5 size-3.5" />
          <ChevronDownIcon v-else class="ml-1.5 size-3.5" />
        </Button>
      </ReportControls>

      <!-- Clean default filter row: Product + Store only -->
      <div
        class="border-border bg-card shadow-card grid gap-3 rounded-xl border p-3.5 dark:shadow-none"
      >
        <div class="grid grid-cols-1 gap-3 @sm/receipt-items:grid-cols-2">
          <ReceiptMultiSelect
            v-model="selectedProductIds"
            :field-label="$t('analytics.receiptItems.filters.product')"
            :all-label="$t('analytics.receiptItems.filters.allProducts')"
            :search-placeholder="$t('analytics.receiptItems.filters.searchProducts')"
            :empty-label="$t('analytics.receiptItems.filters.noMatches')"
            :options="productOptions"
          />

          <ReceiptMultiSelect
            v-model="selectedPayeeIds"
            :field-label="$t('analytics.receiptItems.filters.store')"
            :all-label="$t('analytics.receiptItems.filters.allStores')"
            :search-placeholder="$t('analytics.receiptItems.filters.searchStores')"
            :empty-label="$t('analytics.receiptItems.filters.noMatches')"
            :options="storeOptions"
          />
        </div>

        <div
          v-if="showMoreFilters"
          class="border-border/60 grid grid-cols-1 gap-3 border-t pt-3 @sm/receipt-items:grid-cols-2 @xl/receipt-items:grid-cols-5"
        >
          <ReceiptMultiSelect
            v-model="selectedCategoryIds"
            :field-label="$t('analytics.receiptItems.filters.category')"
            :all-label="$t('analytics.receiptItems.filters.allCategories')"
            :search-placeholder="$t('analytics.receiptItems.filters.searchCategories')"
            :empty-label="$t('analytics.receiptItems.filters.noMatches')"
            :options="categoryOptions"
          />

          <ReceiptMultiSelect
            v-model="selectedTagIds"
            :field-label="$t('analytics.receiptItems.filters.tag')"
            :all-label="$t('analytics.receiptItems.filters.allTags')"
            :search-placeholder="$t('analytics.receiptItems.filters.searchTags')"
            :empty-label="$t('analytics.receiptItems.filters.noMatches')"
            :options="tagOptions"
          />

          <ReceiptMultiSelect
            v-model="selectedBrands"
            :field-label="$t('analytics.receiptItems.filters.brand')"
            :all-label="$t('analytics.receiptItems.filters.allBrands')"
            :search-placeholder="$t('analytics.receiptItems.filters.searchBrands')"
            :empty-label="$t('analytics.receiptItems.filters.noMatches')"
            :options="brandOptions"
          />

          <div class="grid gap-1">
            <span class="text-muted-foreground text-xs font-medium">
              {{ $t('analytics.receiptItems.filters.seriesBy') }}
            </span>
            <Select v-model="seriesBy">
              <SelectTrigger size="sm" class="w-full">
                <SelectValue :placeholder="$t('analytics.receiptItems.filters.seriesBy')" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="store">{{ $t('analytics.receiptItems.seriesBy.store') }}</SelectItem>
                <SelectItem value="brand">{{ $t('analytics.receiptItems.seriesBy.brand') }}</SelectItem>
                <SelectItem value="store_brand">{{ $t('analytics.receiptItems.seriesBy.storeBrand') }}</SelectItem>
                <SelectItem value="total">{{ $t('analytics.receiptItems.seriesBy.total') }}</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div class="grid gap-1">
            <span class="text-muted-foreground text-xs font-medium">
              {{ $t('analytics.receiptItems.filters.granularity') }}
            </span>
            <Select v-model="granularity">
              <SelectTrigger size="sm" class="w-full">
                <SelectValue :placeholder="$t('analytics.receiptItems.filters.granularity')" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="purchase">{{ $t('analytics.receiptItems.granularity.purchase') }}</SelectItem>
                <SelectItem value="week">{{ $t('analytics.receiptItems.granularity.week') }}</SelectItem>
                <SelectItem value="month">{{ $t('analytics.receiptItems.granularity.month') }}</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
      </div>

      <!-- Loading skeletons -->
      <template v-if="isAnalyticsLoading">
        <div class="grid grid-cols-1 gap-3 @sm/receipt-items:grid-cols-2 @xl/receipt-items:grid-cols-4">
          <div v-for="n in 4" :key="`kpi-skeleton-${n}`" class="border-border bg-card rounded-xl border p-4">
            <div class="bg-muted mb-2 h-3.5 w-24 animate-pulse rounded" />
            <div class="bg-muted h-7 w-28 animate-pulse rounded" />
            <div class="bg-muted/70 mt-2 h-3 w-20 animate-pulse rounded" />
          </div>
        </div>
        <div class="border-border bg-card rounded-xl border p-4">
          <div class="bg-muted/50 h-80 w-full animate-pulse rounded-lg" />
        </div>
      </template>

      <template v-else>
        <!-- Summary KPI cards: unit price breakdown when specific product(s) are selected -->
        <div
          v-if="analytics && hasSpecificProduct"
          class="grid grid-cols-1 gap-3 @sm/receipt-items:grid-cols-2 @xl/receipt-items:grid-cols-4"
        >
          <div class="border-border bg-card shadow-card rounded-xl border p-4 dark:shadow-none">
            <div class="text-muted-foreground flex items-center justify-between text-xs font-medium">
              <span>{{ $t('analytics.receiptItems.summary.latestUnitPrice') }}</span>
              <ArrowUpRightIcon
                v-if="analytics.summary.priceChangePercent !== null && analytics.summary.priceChangePercent > 0"
                class="text-app-expense-color size-4"
              />
              <ArrowDownRightIcon
                v-else-if="analytics.summary.priceChangePercent !== null && analytics.summary.priceChangePercent < 0"
                class="text-app-income-color size-4"
              />
            </div>
            <div class="mt-1.5 text-xl font-bold tabular-nums @xl/receipt-items:text-2xl">
              {{
                analytics.summary.latestUnitPrice !== null
                  ? formatUnitPrice({
                      value: analytics.summary.latestUnitPrice,
                      currencyCode: analytics.summary.currencyCode,
                      unitLabel: analytics.summary.unitLabel,
                    })
                  : '–'
              }}
            </div>
            <div
              v-if="analytics.summary.priceChangePercent !== null"
              class="mt-1 text-xs font-medium tabular-nums"
              :class="
                analytics.summary.priceChangePercent > 0
                  ? 'text-app-expense-color'
                  : analytics.summary.priceChangePercent < 0
                    ? 'text-app-income-color'
                    : 'text-muted-foreground'
              "
            >
              {{
                $t('analytics.receiptItems.summary.change', {
                  value: `${analytics.summary.priceChangePercent > 0 ? '+' : ''}${analytics.summary.priceChangePercent}`,
                })
              }}
            </div>
          </div>

          <div class="border-border bg-card shadow-card rounded-xl border p-4 dark:shadow-none">
            <div class="text-muted-foreground flex items-center justify-between text-xs font-medium">
              <span>{{ $t('analytics.receiptItems.summary.lowestUnitPrice') }}</span>
              <TrendingDownIcon class="text-app-income-color size-4" />
            </div>
            <div class="mt-1.5 text-xl font-bold tabular-nums @xl/receipt-items:text-2xl">
              {{
                analytics.summary.minUnitPrice
                  ? formatUnitPrice({
                      value: analytics.summary.minUnitPrice.value,
                      currencyCode: analytics.summary.currencyCode,
                      unitLabel: analytics.summary.unitLabel,
                    })
                  : '–'
              }}
            </div>
            <div v-if="analytics.summary.minUnitPrice" class="text-muted-foreground mt-1 truncate text-xs">
              {{ analytics.summary.minUnitPrice.storeName ?? $t('analytics.receiptItems.summary.unknownStore') }} ·
              {{ analytics.summary.minUnitPrice.date }}
            </div>
          </div>

          <div class="border-border bg-card shadow-card rounded-xl border p-4 dark:shadow-none">
            <div class="text-muted-foreground flex items-center justify-between text-xs font-medium">
              <span>{{ $t('analytics.receiptItems.summary.highestUnitPrice') }}</span>
              <TrendingUpIcon class="text-app-expense-color size-4" />
            </div>
            <div class="mt-1.5 text-xl font-bold tabular-nums @xl/receipt-items:text-2xl">
              {{
                analytics.summary.maxUnitPrice
                  ? formatUnitPrice({
                      value: analytics.summary.maxUnitPrice.value,
                      currencyCode: analytics.summary.currencyCode,
                      unitLabel: analytics.summary.unitLabel,
                    })
                  : '–'
              }}
            </div>
            <div v-if="analytics.summary.maxUnitPrice" class="text-muted-foreground mt-1 truncate text-xs">
              {{ analytics.summary.maxUnitPrice.storeName ?? $t('analytics.receiptItems.summary.unknownStore') }} ·
              {{ analytics.summary.maxUnitPrice.date }}
            </div>
          </div>

          <div class="border-border bg-card shadow-card rounded-xl border p-4 dark:shadow-none">
            <div class="text-muted-foreground flex items-center justify-between text-xs font-medium">
              <span>{{ $t('analytics.receiptItems.summary.totalSpent', { count: analytics.summary.itemCount }) }}</span>
              <WalletIcon class="text-muted-foreground size-4" />
            </div>
            <div class="mt-1.5 text-xl font-bold tabular-nums @xl/receipt-items:text-2xl">
              {{ formatMoney({ value: analytics.summary.totalSpent, currencyCode: analytics.summary.currencyCode }) }}
            </div>
            <div class="text-muted-foreground mt-1 text-xs tabular-nums">
              {{
                $t('analytics.receiptItems.summary.totalQuantity', {
                  value: `${analytics.summary.totalQuantity} ${formatProductUnit(analytics.summary.unitLabel, t)}`.trim(),
                })
              }}
            </div>
            <div
              v-if="analytics.summary.totalDiscountSaved > 0"
              class="text-app-income-color mt-0.5 text-xs font-medium tabular-nums"
            >
              {{
                $t('analytics.receiptItems.summary.discountSaved', {
                  amount: formatMoney({
                    value: analytics.summary.totalDiscountSaved,
                    currencyCode: analytics.summary.currencyCode,
                  }),
                })
              }}
            </div>
          </div>
        </div>

        <!-- Overview KPI cards when All products is selected -->
        <div
          v-else-if="analytics"
          class="grid grid-cols-1 gap-3 @sm/receipt-items:grid-cols-2 @xl/receipt-items:grid-cols-4"
        >
          <div class="border-border bg-card shadow-card rounded-xl border p-4 dark:shadow-none">
            <div class="text-muted-foreground flex items-center justify-between text-xs font-medium">
              <span>{{ $t('analytics.receiptItems.summary.totalSpent', { count: analytics.summary.itemCount }) }}</span>
              <WalletIcon class="text-muted-foreground size-4" />
            </div>
            <div class="mt-1.5 text-xl font-bold tabular-nums @xl/receipt-items:text-2xl">
              {{ formatMoney({ value: analytics.summary.totalSpent, currencyCode: analytics.summary.currencyCode }) }}
            </div>
            <div class="text-muted-foreground mt-1 text-xs tabular-nums">
              {{
                $t('analytics.receiptItems.summary.totalQuantity', {
                  value: `${analytics.summary.totalQuantity} ${formatProductUnit(analytics.summary.unitLabel, t)}`.trim(),
                })
              }}
            </div>
            <div
              v-if="analytics.summary.totalDiscountSaved > 0"
              class="text-app-income-color mt-0.5 text-xs font-medium tabular-nums"
            >
              {{
                $t('analytics.receiptItems.summary.discountSaved', {
                  amount: formatMoney({
                    value: analytics.summary.totalDiscountSaved,
                    currencyCode: analytics.summary.currencyCode,
                  }),
                })
              }}
            </div>
          </div>

          <div class="border-border bg-card shadow-card rounded-xl border p-4 dark:shadow-none">
            <div class="text-muted-foreground flex items-center justify-between text-xs font-medium">
              <span>{{ $t('analytics.receiptItems.summary.productGroups') }}</span>
              <PackageIcon class="text-muted-foreground size-4" />
            </div>
            <div class="mt-1.5 text-xl font-bold tabular-nums @xl/receipt-items:text-2xl">
              {{ allProducts?.length ?? 0 }}
            </div>
          </div>

          <div class="border-border bg-card shadow-card rounded-xl border p-4 dark:shadow-none">
            <div class="text-muted-foreground flex items-center justify-between text-xs font-medium">
              <span>{{ $t('analytics.receiptItems.summary.stores') }}</span>
              <StoreIcon class="text-muted-foreground size-4" />
            </div>
            <div class="mt-1.5 text-xl font-bold tabular-nums @xl/receipt-items:text-2xl">
              {{ distinctStoreCount }}
            </div>
          </div>

          <div class="border-border bg-card shadow-card rounded-xl border p-4 dark:shadow-none">
            <div class="text-muted-foreground flex items-center justify-between text-xs font-medium">
              <span>{{ $t('analytics.receiptItems.summary.personalInflation') }}</span>
              <PercentIcon class="text-muted-foreground size-4" />
            </div>
            <div
              class="mt-1.5 text-xl font-bold tabular-nums @xl/receipt-items:text-2xl"
              :class="
                analytics.inflation
                  ? analytics.inflation.basketChangePercent > 0
                    ? 'text-app-expense-color'
                    : analytics.inflation.basketChangePercent < 0
                      ? 'text-app-income-color'
                      : ''
                  : ''
              "
            >
              {{
                analytics.inflation
                  ? `${analytics.inflation.basketChangePercent > 0 ? '+' : ''}${analytics.inflation.basketChangePercent}%`
                  : '–'
              }}
            </div>
            <div class="text-muted-foreground mt-1 text-xs tabular-nums">
              {{
                analytics.inflation
                  ? $t('analytics.receiptItems.summary.trackedProducts', {
                      count: analytics.inflation.trackedProductCount,
                    })
                  : $t('analytics.receiptItems.summary.notEnoughRepeatPurchases')
              }}
            </div>
          </div>
        </div>

        <!-- Chart card -->
        <div class="border-border bg-card shadow-card rounded-xl border p-4 dark:shadow-none">
          <div class="mb-4 flex flex-wrap items-center justify-between gap-2">
            <PillTabs
              size="sm"
              :model-value="metric"
              :items="metricTabs"
              @update:model-value="metric = $event as ReceiptAnalyticsMetric"
            />
            <div class="flex flex-wrap items-center gap-2">
              <StatusBadge v-if="metric === 'unitPrice' && analytics?.summary.excludedFromUnitPriceCount" variant="warning">
                {{
                  $t('analytics.receiptItems.unitWarnings.excludedBadge', {
                    count: analytics.summary.excludedFromUnitPriceCount,
                  })
                }}
              </StatusBadge>
              <PillTabs
                size="sm"
                :model-value="priceBasis"
                :items="priceBasisTabs"
                @update:model-value="priceBasis = $event as ReceiptAnalyticsPriceBasis"
              />
            </div>
          </div>

          <div
            v-if="metric === 'unitPrice' && !hasSpecificProduct"
            class="flex flex-col items-center justify-center gap-3 py-14 text-center"
          >
            <div class="bg-muted text-muted-foreground flex size-12 items-center justify-center rounded-full">
              <PackageIcon class="size-6" />
            </div>
            <p class="text-muted-foreground max-w-md text-sm">
              {{ $t('analytics.receiptItems.chart.selectProductForUnitPrice') }}
            </p>
          </div>

          <ReceiptItemsChart
            v-else-if="analytics && analytics.series.length"
            :series="analytics.series"
            :payees="payeeLookup ?? []"
            :metric="analytics.metric"
            :currency-code="analytics.summary.currencyCode"
            :unit-label="analytics.summary.unitLabel"
            @select-point="
              (pt) => pt.transactionId && openTransactionModalRef?.openTransaction({ transactionId: pt.transactionId })
            "
          />

          <div v-else class="flex flex-col items-center justify-center gap-3 py-14 text-center">
            <div class="bg-muted text-muted-foreground flex size-12 items-center justify-center rounded-full">
              <ReceiptTextIcon class="size-6" />
            </div>
            <p class="text-muted-foreground max-w-md text-sm">
              {{ $t('analytics.receiptItems.chart.empty') }}
            </p>
            <Button
              v-if="unprocessed?.length"
              type="button"
              variant="outline"
              size="sm"
              @click="activeTab = 'unprocessed'"
            >
              <FileSearchIcon class="mr-1.5 size-4" />
              {{ $t('analytics.receiptItems.tabs.unprocessed', { count: unprocessed.length }) }}
            </Button>
          </div>
        </div>

        <!-- Card 1: "Where is it cheapest?" Store comparison table (single product selected) -->
        <div
          v-if="analytics && selectedProductIds.length === 1 && analytics.storeComparison.length"
          class="border-border bg-card shadow-card grid gap-3 rounded-xl border p-4 dark:shadow-none"
        >
          <div class="flex items-center justify-between gap-2">
            <h3 class="flex items-center gap-2 text-sm font-semibold">
              <StoreIcon class="text-muted-foreground size-4" />
              {{ $t('analytics.receiptItems.storeComparison.title') }}
            </h3>
          </div>

          <div class="overflow-x-auto">
            <table class="w-full text-left text-xs">
              <thead>
                <tr class="border-border text-muted-foreground border-b">
                  <th class="pr-3 pb-2 font-medium">{{ $t('analytics.receiptItems.storeComparison.store') }}</th>
                  <th class="px-3 pb-2 text-right font-medium">
                    {{ $t('analytics.receiptItems.storeComparison.latestPrice') }}
                  </th>
                  <th class="px-3 pb-2 text-right font-medium">
                    {{ $t('analytics.receiptItems.storeComparison.avgPrice') }}
                  </th>
                  <th class="px-3 pb-2 text-right font-medium">
                    {{ $t('analytics.receiptItems.storeComparison.minPrice') }}
                  </th>
                  <th class="px-3 pb-2 text-right font-medium">
                    {{ $t('analytics.receiptItems.storeComparison.purchases') }}
                  </th>
                  <th class="pb-2 pl-3 text-right font-medium">
                    {{ $t('analytics.receiptItems.storeComparison.diff') }}
                  </th>
                </tr>
              </thead>
              <tbody class="divide-border/60 divide-y tabular-nums">
                <tr v-for="(row, index) in analytics.storeComparison" :key="row.payeeId ?? row.storeName">
                  <td class="py-2.5 pr-3 font-medium">
                    <div class="flex items-center gap-2">
                      <span>{{ row.storeName }}</span>
                      <StatusBadge v-if="index === 0" variant="success">
                        {{ $t('analytics.receiptItems.storeComparison.cheapest') }}
                      </StatusBadge>
                    </div>
                  </td>
                  <td class="px-3 py-2.5 text-right">
                    <div class="font-semibold">
                      {{
                        formatUnitPrice({
                          value: row.latestUnitPrice,
                          currencyCode: analytics.summary.currencyCode,
                          unitLabel: analytics.summary.unitLabel,
                        })
                      }}
                    </div>
                    <div class="text-muted-foreground text-[11px]">{{ row.latestDate }}</div>
                  </td>
                  <td class="px-3 py-2.5 text-right">
                    {{
                      formatUnitPrice({
                        value: row.avgUnitPrice,
                        currencyCode: analytics.summary.currencyCode,
                        unitLabel: analytics.summary.unitLabel,
                      })
                    }}
                  </td>
                  <td class="px-3 py-2.5 text-right">
                    {{
                      formatUnitPrice({
                        value: row.minUnitPrice,
                        currencyCode: analytics.summary.currencyCode,
                        unitLabel: analytics.summary.unitLabel,
                      })
                    }}
                  </td>
                  <td class="px-3 py-2.5 text-right">{{ row.purchaseCount }}</td>
                  <td class="py-2.5 pl-3 text-right">
                    <StatusBadge :variant="row.diffFromCheapestPercent === 0 ? 'success' : 'warning'">
                      {{ row.diffFromCheapestPercent === 0 ? '0%' : `+${row.diffFromCheapestPercent}%` }}
                    </StatusBadge>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        <!-- Secondary grid: Spending by category + Spending by tag + Personal inflation basket -->
        <div
          v-if="
            analytics &&
            (analytics.categoryBreakdown.length > 0 ||
              analytics.tagBreakdown.length > 0 ||
              (analytics.inflation && analytics.inflation.items.length > 0))
          "
          class="grid grid-cols-1 gap-4 @xl/receipt-items:grid-cols-2"
        >
          <!-- Card 2: Spending by category -->
          <div
            v-if="analytics.categoryBreakdown.length"
            class="border-border bg-card shadow-card grid content-start gap-3 rounded-xl border p-4 dark:shadow-none"
          >
            <h3 class="flex items-center gap-2 text-sm font-semibold">
              <FolderTreeIcon class="text-muted-foreground size-4" />
              {{ $t('analytics.receiptItems.categoryBreakdown.title') }}
            </h3>

            <div class="grid gap-2.5">
              <button
                v-for="cat in analytics.categoryBreakdown"
                :key="cat.categoryId ?? '__uncategorized__'"
                type="button"
                :disabled="!cat.categoryId"
                :class="[
                  'hover:bg-muted/50 grid gap-1.5 rounded-lg p-1.5 text-left transition-colors',
                  cat.categoryId ? 'cursor-pointer' : 'cursor-default opacity-85',
                  cat.categoryId && selectedCategoryIds.includes(cat.categoryId)
                    ? 'bg-primary/5 ring-primary/30 ring-1'
                    : '',
                ]"
                @click="toggleCategoryFilter({ categoryId: cat.categoryId })"
              >
                <div class="flex items-center justify-between gap-2 text-xs">
                  <div class="flex min-w-0 items-center gap-2">
                    <span
                      class="size-2.5 shrink-0 rounded-full"
                      :style="{ backgroundColor: cat.categoryColor ?? '#94a3b8' }"
                    />
                    <span class="truncate font-medium">
                      {{ cat.categoryName ?? $t('analytics.receiptItems.categoryBreakdown.uncategorized') }}
                    </span>
                    <span class="text-muted-foreground shrink-0">({{ cat.itemCount }})</span>
                  </div>
                  <div class="shrink-0 font-semibold tabular-nums">
                    {{ formatMoney({ value: cat.totalSpent, currencyCode: analytics.summary.currencyCode }) }}
                    <span class="text-muted-foreground ml-1 font-normal">({{ cat.sharePercent }}%)</span>
                  </div>
                </div>
                <div class="bg-muted h-1.5 w-full overflow-hidden rounded-full">
                  <div
                    class="h-full rounded-full transition-all"
                    :style="{
                      width: `${Math.min(100, Math.max(2, cat.sharePercent))}%`,
                      backgroundColor: cat.categoryColor ?? '#94a3b8',
                    }"
                  />
                </div>
              </button>
            </div>
          </div>

          <!-- Card 2b: Spending by tag -->
          <div
            v-if="analytics.tagBreakdown.length"
            class="border-border bg-card shadow-card grid content-start gap-3 rounded-xl border p-4 dark:shadow-none"
          >
            <h3 class="flex items-center gap-2 text-sm font-semibold">
              <TagIcon class="text-muted-foreground size-4" />
              {{ $t('analytics.receiptItems.tagBreakdown.title') }}
            </h3>

            <div class="grid gap-2.5">
              <button
                v-for="tag in analytics.tagBreakdown"
                :key="tag.tagId ?? '__untagged__'"
                type="button"
                :disabled="!tag.tagId"
                :class="[
                  'hover:bg-muted/50 grid gap-1.5 rounded-lg p-1.5 text-left transition-colors',
                  tag.tagId ? 'cursor-pointer' : 'cursor-default opacity-85',
                  tag.tagId && selectedTagIds.includes(tag.tagId) ? 'bg-primary/5 ring-primary/30 ring-1' : '',
                ]"
                @click="toggleTagFilter({ tagId: tag.tagId })"
              >
                <div class="flex items-center justify-between gap-2 text-xs">
                  <div class="flex min-w-0 items-center gap-2">
                    <span
                      class="size-2.5 shrink-0 rounded-full"
                      :style="{ backgroundColor: tag.tagColor ?? '#94a3b8' }"
                    />
                    <span class="truncate font-medium">
                      {{ tag.tagName ?? $t('analytics.receiptItems.tagBreakdown.untagged') }}
                    </span>
                    <span class="text-muted-foreground shrink-0">({{ tag.itemCount }})</span>
                  </div>
                  <div class="shrink-0 font-semibold tabular-nums">
                    {{ formatMoney({ value: tag.totalSpent, currencyCode: analytics.summary.currencyCode }) }}
                    <span class="text-muted-foreground ml-1 font-normal">({{ tag.sharePercent }}%)</span>
                  </div>
                </div>
                <div class="bg-muted h-1.5 w-full overflow-hidden rounded-full">
                  <div
                    class="h-full rounded-full transition-all"
                    :style="{
                      width: `${Math.min(100, Math.max(2, tag.sharePercent))}%`,
                      backgroundColor: tag.tagColor ?? '#94a3b8',
                    }"
                  />
                </div>
              </button>
            </div>
          </div>

          <!-- Card 3: Personal inflation basket -->
          <div
            v-if="analytics.inflation && analytics.inflation.items.length"
            class="border-border bg-card shadow-card grid content-start gap-3 rounded-xl border p-4 dark:shadow-none"
          >
            <div class="flex flex-wrap items-center justify-between gap-2">
              <h3 class="flex items-center gap-2 text-sm font-semibold">
                <PercentIcon class="text-muted-foreground size-4" />
                {{ $t('analytics.receiptItems.inflation.title') }}
              </h3>
              <div class="text-muted-foreground text-xs tabular-nums">
                {{
                  $t('analytics.receiptItems.inflation.summaryLine', {
                    increased: analytics.inflation.increasedCount,
                    decreased: analytics.inflation.decreasedCount,
                    unchanged: analytics.inflation.unchangedCount,
                  })
                }}
              </div>
            </div>

            <div class="divide-border/60 divide-y">
              <button
                v-for="item in analytics.inflation.items"
                :key="item.productId"
                type="button"
                class="hover:bg-muted/50 flex w-full cursor-pointer items-center justify-between gap-3 rounded-md px-1.5 py-2 text-left text-xs transition-colors"
                @click="selectProductFromInflation({ productId: item.productId })"
              >
                <div class="min-w-0 flex-1">
                  <div class="truncate font-medium">{{ item.productName }}</div>
                  <div class="text-muted-foreground tabular-nums">
                    {{
                      formatUnitPrice({
                        value: item.firstPrice,
                        currencyCode: analytics.summary.currencyCode,
                        unitLabel: item.unitLabel,
                      })
                    }}
                    →
                    {{
                      formatUnitPrice({
                        value: item.latestPrice,
                        currencyCode: analytics.summary.currencyCode,
                        unitLabel: item.unitLabel,
                      })
                    }}
                    <span class="opacity-70"> ({{ item.firstDate }} → {{ item.latestDate }})</span>
                  </div>
                </div>
                <StatusBadge
                  :variant="
                    item.changePercent > 0.5 ? 'destructive' : item.changePercent < -0.5 ? 'success' : 'neutral'
                  "
                >
                  {{ `${item.changePercent > 0 ? '+' : ''}${item.changePercent}%` }}
                </StatusBadge>
              </button>
            </div>
          </div>
        </div>
      </template>
    </template>

    <!-- TAB 2: PRODUCTS & MERGE -->
    <template v-else-if="activeTab === 'products'">
      <div class="border-border bg-card shadow-card rounded-xl border p-4 dark:shadow-none">
        <ProductGroupsManager />
      </div>
    </template>

    <!-- TAB: EMAIL RECEIPT INBOX (OPTION A) -->
    <template v-else-if="activeTab === 'inbox'">
      <div class="border-border bg-card shadow-card rounded-xl border p-4 dark:shadow-none">
        <EmailReceiptInbox @open-transaction="(id) => openTransactionModalRef?.openTransaction({ transactionId: id })" />
      </div>
    </template>

    <!-- TAB: UNPROCESSED OLD RECEIPTS -->
    <template v-else>
      <div class="border-border bg-card shadow-card grid gap-4 rounded-xl border p-4 dark:shadow-none">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <p class="text-muted-foreground text-sm">
            {{ $t('analytics.receiptItems.unprocessed.description') }}
          </p>
          <div v-if="unprocessed?.length" class="flex items-center gap-2">
            <Button
              v-if="batchProgress"
              type="button"
              variant="outline"
              size="sm"
              :disabled="batchCancelled"
              @click="handleCancelBatch"
            >
              {{ $t('analytics.receiptItems.unprocessed.cancel') }}
            </Button>
            <Button
              type="button"
              size="sm"
              :disabled="Boolean(batchProgress) || Boolean(processingAttachmentId)"
              @click="handleProcessAll"
            >
              <LoaderCircleIcon v-if="batchProgress" class="mr-1.5 size-4 animate-spin" />
              <PlayIcon v-else class="mr-1.5 size-4" />
              {{
                batchProgress
                  ? $t('analytics.receiptItems.unprocessed.progress', {
                      done: batchProgress.done,
                      total: batchProgress.total,
                    })
                  : $t('analytics.receiptItems.unprocessed.processAll', { count: unprocessed.length })
              }}
            </Button>
          </div>
        </div>

        <!-- Batch progress bar -->
        <div v-if="batchProgress" class="bg-muted h-2 w-full overflow-hidden rounded-full">
          <div
            class="bg-primary h-full rounded-full transition-all duration-300"
            :style="{ width: `${batchProgressPercent}%` }"
          />
        </div>

        <div v-if="unprocessed?.length" class="divide-border divide-y">
          <div
            v-for="att in unprocessed"
            :key="att.attachmentId"
            class="flex flex-wrap items-center justify-between gap-3 py-3"
          >
            <div class="flex min-w-0 flex-1 items-center gap-3">
              <div class="bg-muted text-muted-foreground flex size-10 shrink-0 items-center justify-center rounded-md">
                <component :is="att.mimeType === 'application/pdf' ? FileTextIcon : ImageIcon" class="size-4" />
              </div>
              <div class="min-w-0">
                <div class="flex items-center gap-2">
                  <span class="truncate text-sm font-medium">{{ att.filename }}</span>
                  <StatusBadge :variant="att.itemsExtractionStatus === 'failed' ? 'destructive' : 'warning'">
                    {{
                      $t(
                        `analytics.receiptItems.unprocessed.status.${att.itemsExtractionStatus === 'failed' ? 'failed' : 'pending'}`,
                      )
                    }}
                  </StatusBadge>
                </div>
                <div class="text-muted-foreground text-xs tabular-nums">
                  {{ att.payeeName ?? $t('analytics.receiptItems.unprocessed.unknownStore') }} ·
                  {{ att.transactionTime.slice(0, 10) }} ·
                  {{ formatMoney({ value: Math.abs(att.transactionAmount), currencyCode: att.currencyCode }) }}
                </div>
              </div>
            </div>

            <Button
              type="button"
              variant="outline"
              size="sm"
              :disabled="Boolean(processingAttachmentId) || Boolean(batchProgress)"
              @click="handleProcessOne({ attachment: att })"
            >
              <LoaderCircleIcon
                v-if="processingAttachmentId === att.attachmentId"
                class="mr-1.5 size-3.5 animate-spin"
              />
              <SparklesIcon v-else class="mr-1.5 size-3.5" />
              {{ $t('analytics.receiptItems.unprocessed.extract') }}
            </Button>
          </div>
        </div>

        <div v-else class="flex flex-col items-center justify-center gap-2 py-10 text-center">
          <CircleCheckIcon class="text-app-income-color size-8" />
          <p class="text-muted-foreground text-sm">
            {{ $t('analytics.receiptItems.unprocessed.empty') }}
          </p>
        </div>
      </div>
    </template>

    <OpenTransactionModal ref="openTransactionModalRef" />
  </div>
</template>
