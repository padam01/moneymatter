<script lang="ts" setup>
import { loadPayeeLookup, loadPayees } from '@/api/payees';
import {
  extractAttachmentReceiptItems,
  loadBrands,
  loadProducts,
  loadReceiptItemsAnalytics,
  loadUnprocessedReceiptAttachments,
  saveTransactionReceiptItems,
} from '@/api/receipt-items';
import type { FormattedCategory } from '@/common/types';
import { Button } from '@/components/lib/ui/button';
import { PillTabs, type PillTabItem } from '@/components/lib/ui/pill-tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/lib/ui/select';
import { StatusBadge } from '@/components/lib/ui/status-badge';
import { useNotificationCenter } from '@/components/notification-center';
import OpenTransactionModal from '@/components/receipt-items/open-transaction-modal.vue';
import ProductGroupsManager from '@/components/receipt-items/product-groups-manager.vue';
import ReceiptMultiSelect, { type ReceiptMultiSelectOption } from '@/components/receipt-items/receipt-multi-select.vue';
import type { Period } from '@/composable/use-period-navigation';
import ReportControls from '@/pages/analytics/components/report-controls.vue';
import { useCategoriesStore, useTagsStore } from '@/stores';
import {
  type ReceiptAnalyticsGranularity,
  type ReceiptAnalyticsMetric,
  type ReceiptAnalyticsPriceBasis,
  type ReceiptAnalyticsSeriesBy,
  type UnprocessedReceiptAttachment,
} from '@bt/shared/types';
import {
  ArrowDownRightIcon,
  ArrowUpRightIcon,
  ChartLineIcon,
  CircleCheckIcon,
  FileSearchIcon,
  FileTextIcon,
  FolderTreeIcon,
  ImageIcon,
  LoaderCircleIcon,
  PackageIcon,
  PercentIcon,
  PlayIcon,
  ReceiptTextIcon,
  SparklesIcon,
  StoreIcon,
  TagIcon,
  TrendingDownIcon,
  TrendingUpIcon,
  WalletIcon,
} from '@lucide/vue';
import { useQuery, useQueryClient } from '@tanstack/vue-query';
import { endOfDay, format, startOfDay, subMonths } from 'date-fns';
import { computed, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';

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

type ActiveTab = 'chart' | 'products' | 'unprocessed';
const activeTab = ref<ActiveTab>('chart');
const openTransactionModalRef = ref<InstanceType<typeof OpenTransactionModal> | null>(null);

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
const priceBasis = ref<ReceiptAnalyticsPriceBasis>('paid');
const seriesBy = ref<ReceiptAnalyticsSeriesBy>('store');
const granularity = ref<ReceiptAnalyticsGranularity>('purchase');

// Batch backfill state
const processingAttachmentId = ref<string | null>(null);
const batchProgress = ref<{ done: number; total: number } | null>(null);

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
    value: 'unprocessed',
    label: t('analytics.receiptItems.tabs.unprocessed', { count: unprocessed.value?.length ?? 0 }),
    icon: FileSearchIcon,
  },
]);

const metricTabs = computed<PillTabItem[]>(() => [
  { value: 'unitPrice', label: t('analytics.receiptItems.metrics.unitPrice') },
  { value: 'totalSpent', label: t('analytics.receiptItems.metrics.totalSpent') },
  { value: 'quantity', label: t('analytics.receiptItems.metrics.quantity') },
]);

const priceBasisTabs = computed<PillTabItem[]>(() => [
  { value: 'paid', label: t('analytics.receiptItems.priceBasis.paid') },
  { value: 'original', label: t('analytics.receiptItems.priceBasis.original') },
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

const { data: analytics, isLoading: isAnalyticsLoading } = useQuery({
  queryKey: computed(() => ['receipt-analytics', analyticsParams.value]),
  queryFn: () => loadReceiptItemsAnalytics(analyticsParams.value),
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
};

const invalidateAll = async () => {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ['receipt-products'] }),
    queryClient.invalidateQueries({ queryKey: ['receipt-product-details'] }),
    queryClient.invalidateQueries({ queryKey: ['receipt-brands'] }),
    queryClient.invalidateQueries({ queryKey: ['receipt-brand-items'] }),
    queryClient.invalidateQueries({ queryKey: ['receipt-analytics'] }),
    queryClient.invalidateQueries({ queryKey: ['receipt-unprocessed-attachments'] }),
  ]);
};

const formatMoney = ({ value, currencyCode }: { value: number; currencyCode: string }): string =>
  `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value)} ${currencyCode}`;

const formatUnitPrice = ({
  value,
  currencyCode,
  unitLabel,
}: {
  value: number;
  currencyCode: string;
  unitLabel: string | null;
}): string =>
  unitLabel ? `${formatMoney({ value, currencyCode })}/${unitLabel}` : formatMoney({ value, currencyCode });

const processSingleAttachment = async ({ attachment }: { attachment: UnprocessedReceiptAttachment }) => {
  processingAttachmentId.value = attachment.attachmentId;
  try {
    const extracted = await extractAttachmentReceiptItems({ attachmentId: attachment.attachmentId });
    await saveTransactionReceiptItems({
      transactionId: attachment.transactionId,
      attachmentId: attachment.attachmentId,
      items: extracted.items.map((item) => ({
        rawName: item.rawName,
        productId: item.suggestedProductId,
        newProductName: item.suggestedProductId ? null : item.suggestedProductName,
        defaultUnit: item.normalizedUnit,
        brand: item.brand,
        quantity: item.quantity,
        unit: item.unit,
        normalizedQuantity: item.normalizedQuantity,
        unitPrice: item.unitPrice,
        totalPrice: item.totalPrice,
        position: item.position,
      })),
    });
    await invalidateAll();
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

const handleProcessAll = async () => {
  const list = [...(unprocessed.value ?? [])];
  if (!list.length) return;
  batchProgress.value = { done: 0, total: list.length };
  let failed = 0;

  for (const attachment of list) {
    try {
      await processSingleAttachment({ attachment });
    } catch {
      failed += 1;
    }
    batchProgress.value = { done: batchProgress.value.done + 1, total: list.length };
  }

  batchProgress.value = null;
  const succeeded = list.length - failed;
  addSuccessNotification(
    failed
      ? t('analytics.receiptItems.notifications.batchPartial', { succeeded, total: list.length, failed })
      : t('analytics.receiptItems.notifications.batchDone', { total: list.length }),
  );
};
</script>

<template>
  <div class="@container/receipt-items space-y-5">
    <!-- Top navigation pills -->
    <PillTabs :model-value="activeTab" :items="mainTabs" @update:model-value="activeTab = $event as ActiveTab" />

    <!-- TAB 1: CHART & FILTERS -->
    <template v-if="activeTab === 'chart'">
      <ReportControls v-model:period="selectedPeriod">
        <Select v-model="seriesBy">
          <SelectTrigger size="sm" class="w-auto min-w-[140px]">
            <SelectValue :placeholder="$t('analytics.receiptItems.filters.seriesBy')" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="store">{{ $t('analytics.receiptItems.seriesBy.store') }}</SelectItem>
            <SelectItem value="brand">{{ $t('analytics.receiptItems.seriesBy.brand') }}</SelectItem>
            <SelectItem value="store_brand">{{ $t('analytics.receiptItems.seriesBy.storeBrand') }}</SelectItem>
            <SelectItem value="total">{{ $t('analytics.receiptItems.seriesBy.total') }}</SelectItem>
          </SelectContent>
        </Select>

        <Select v-model="granularity">
          <SelectTrigger size="sm" class="w-auto min-w-[130px]">
            <SelectValue :placeholder="$t('analytics.receiptItems.filters.granularity')" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="purchase">{{ $t('analytics.receiptItems.granularity.purchase') }}</SelectItem>
            <SelectItem value="week">{{ $t('analytics.receiptItems.granularity.week') }}</SelectItem>
            <SelectItem value="month">{{ $t('analytics.receiptItems.granularity.month') }}</SelectItem>
          </SelectContent>
        </Select>
      </ReportControls>

      <!-- Multi-select searchable entity filter bar -->
      <div
        class="border-border bg-card shadow-card grid grid-cols-1 gap-3 rounded-xl border p-3.5 @sm/receipt-items:grid-cols-2 @xl/receipt-items:grid-cols-5 dark:shadow-none"
      >
        <ReceiptMultiSelect
          v-model="selectedProductIds"
          :field-label="$t('analytics.receiptItems.filters.product')"
          :all-label="$t('analytics.receiptItems.filters.allProducts')"
          :search-placeholder="$t('analytics.receiptItems.filters.searchProducts')"
          :empty-label="$t('analytics.receiptItems.filters.noMatches')"
          :options="productOptions"
        />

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
          v-model="selectedPayeeIds"
          :field-label="$t('analytics.receiptItems.filters.store')"
          :all-label="$t('analytics.receiptItems.filters.allStores')"
          :search-placeholder="$t('analytics.receiptItems.filters.searchStores')"
          :empty-label="$t('analytics.receiptItems.filters.noMatches')"
          :options="storeOptions"
        />

        <ReceiptMultiSelect
          v-model="selectedBrands"
          :field-label="$t('analytics.receiptItems.filters.brand')"
          :all-label="$t('analytics.receiptItems.filters.allBrands')"
          :search-placeholder="$t('analytics.receiptItems.filters.searchBrands')"
          :empty-label="$t('analytics.receiptItems.filters.noMatches')"
          :options="brandOptions"
        />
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
                  value: `${analytics.summary.totalQuantity} ${analytics.summary.unitLabel ?? ''}`.trim(),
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
                  value: `${analytics.summary.totalQuantity} ${analytics.summary.unitLabel ?? ''}`.trim(),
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
            <PillTabs
              size="sm"
              :model-value="priceBasis"
              :items="priceBasisTabs"
              @update:model-value="priceBasis = $event as ReceiptAnalyticsPriceBasis"
            />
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

    <!-- TAB 3: UNPROCESSED OLD RECEIPTS -->
    <template v-else>
      <div class="border-border bg-card shadow-card grid gap-4 rounded-xl border p-4 dark:shadow-none">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <p class="text-muted-foreground text-sm">
            {{ $t('analytics.receiptItems.unprocessed.description') }}
          </p>
          <Button
            v-if="unprocessed?.length"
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
                    {{ att.itemsExtractionStatus ?? 'pending' }}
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
