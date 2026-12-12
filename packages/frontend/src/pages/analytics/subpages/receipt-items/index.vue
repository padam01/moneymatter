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
import { Button } from '@/components/lib/ui/button';
import { PillTabs, type PillTabItem } from '@/components/lib/ui/pill-tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/lib/ui/select';
import { StatusBadge } from '@/components/lib/ui/status-badge';
import { useNotificationCenter } from '@/components/notification-center';
import ProductGroupsManager from '@/components/receipt-items/product-groups-manager.vue';
import type { Period } from '@/composable/use-period-navigation';
import ReportControls from '@/pages/analytics/components/report-controls.vue';
import {
  type ReceiptAnalyticsGranularity,
  type ReceiptAnalyticsMetric,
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
  ImageIcon,
  LoaderCircleIcon,
  PackageIcon,
  PlayIcon,
  ReceiptTextIcon,
  SparklesIcon,
  StoreIcon,
  TrendingDownIcon,
  TrendingUpIcon,
  WalletIcon,
} from '@lucide/vue';
import { useQuery, useQueryClient } from '@tanstack/vue-query';
import { endOfDay, format, startOfDay, subMonths } from 'date-fns';
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import ReceiptItemsChart from './receipt-items-chart.vue';

const ALL_SENTINEL = '__all__';

const { t } = useI18n();
const { addErrorNotification, addSuccessNotification } = useNotificationCenter();
const queryClient = useQueryClient();

type ActiveTab = 'chart' | 'products' | 'unprocessed';
const activeTab = ref<ActiveTab>('chart');

// Period & chart filters
const selectedPeriod = ref<Period>({
  from: startOfDay(subMonths(new Date(), 6)),
  to: endOfDay(new Date()),
});
const selectedProductId = ref<string>(ALL_SENTINEL);
const selectedPayeeId = ref<string>(ALL_SENTINEL);
const selectedBrand = ref<string>(ALL_SENTINEL);
const metric = ref<ReceiptAnalyticsMetric>('totalSpent');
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

const hasSpecificProduct = computed(() => selectedProductId.value !== ALL_SENTINEL);

watch(selectedProductId, (next, prev) => {
  if (next !== ALL_SENTINEL && prev === ALL_SENTINEL) {
    metric.value = 'unitPrice';
  } else if (next === ALL_SENTINEL) {
    metric.value = 'totalSpent';
  }
});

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

const analyticsParams = computed(() => ({
  productIds: selectedProductId.value !== ALL_SENTINEL ? [selectedProductId.value] : undefined,
  payeeIds: selectedPayeeId.value !== ALL_SENTINEL ? [selectedPayeeId.value] : undefined,
  brands: selectedBrand.value !== ALL_SENTINEL ? [selectedBrand.value] : undefined,
  dateFrom: format(selectedPeriod.value.from, 'yyyy-MM-dd'),
  dateTo: format(selectedPeriod.value.to, 'yyyy-MM-dd'),
  metric: metric.value,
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

const invalidateAll = async () => {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ['receipt-products'] }),
    queryClient.invalidateQueries({ queryKey: ['receipt-brands'] }),
    queryClient.invalidateQueries({ queryKey: ['receipt-analytics'] }),
    queryClient.invalidateQueries({ queryKey: ['receipt-unprocessed-attachments'] }),
  ]);
};

const formatMoney = ({ value, currencyCode }: { value: number; currencyCode: string }): string =>
  `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value)} ${currencyCode}`;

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

      <!-- Entity filter bar -->
      <div
        class="border-border bg-card shadow-card grid grid-cols-1 gap-3 rounded-xl border p-3.5 @md/receipt-items:grid-cols-3 dark:shadow-none"
      >
        <div class="grid gap-1.5">
          <span class="text-muted-foreground text-xs font-medium">
            {{ $t('analytics.receiptItems.filters.product') }}
          </span>
          <Select v-model="selectedProductId">
            <SelectTrigger size="sm">
              <SelectValue :placeholder="$t('analytics.receiptItems.filters.allProducts')" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem :value="ALL_SENTINEL">{{ $t('analytics.receiptItems.filters.allProducts') }}</SelectItem>
              <SelectItem v-for="p in allProducts ?? []" :key="p.id" :value="p.id">
                {{ p.name }} ({{ p.itemCount }})
              </SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div class="grid gap-1.5">
          <span class="text-muted-foreground text-xs font-medium">
            {{ $t('analytics.receiptItems.filters.store') }}
          </span>
          <Select v-model="selectedPayeeId">
            <SelectTrigger size="sm">
              <SelectValue :placeholder="$t('analytics.receiptItems.filters.allStores')" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem :value="ALL_SENTINEL">{{ $t('analytics.receiptItems.filters.allStores') }}</SelectItem>
              <SelectItem v-for="payee in payees ?? []" :key="payee.id" :value="payee.id">
                {{ payee.name }}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div class="grid gap-1.5">
          <span class="text-muted-foreground text-xs font-medium">
            {{ $t('analytics.receiptItems.filters.brand') }}
          </span>
          <Select v-model="selectedBrand">
            <SelectTrigger size="sm">
              <SelectValue :placeholder="$t('analytics.receiptItems.filters.allBrands')" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem :value="ALL_SENTINEL">{{ $t('analytics.receiptItems.filters.allBrands') }}</SelectItem>
              <SelectItem v-for="b in brands ?? []" :key="b.normalizedBrand" :value="b.brand">
                {{ b.brand }} ({{ b.itemCount }})
              </SelectItem>
            </SelectContent>
          </Select>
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
        <!-- Summary KPI cards: unit price breakdown when a specific product is selected -->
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
                  ? formatMoney({
                      value: analytics.summary.latestUnitPrice,
                      currencyCode: analytics.summary.currencyCode,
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
                  ? formatMoney({
                      value: analytics.summary.minUnitPrice.value,
                      currencyCode: analytics.summary.currencyCode,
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
                  ? formatMoney({
                      value: analytics.summary.maxUnitPrice.value,
                      currencyCode: analytics.summary.currencyCode,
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
          </div>
        </div>

        <!-- Overview KPI cards when All products is selected -->
        <div v-else-if="analytics" class="grid grid-cols-1 gap-3 @sm/receipt-items:grid-cols-3">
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
  </div>
</template>
