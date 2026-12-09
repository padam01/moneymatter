<script lang="ts" setup>
import { loadProductDetails, loadProducts, mergeProducts, updateProduct } from '@/api/receipt-items';
import { Button } from '@/components/lib/ui/button';
import { Checkbox } from '@/components/lib/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/lib/ui/select';
import { StatusBadge } from '@/components/lib/ui/status-badge';
import { useNotificationCenter } from '@/components/notification-center';
import { type BaseProductUnit, BASE_PRODUCT_UNITS } from '@bt/shared/types';
import { ChevronDownIcon, ChevronRightIcon, GitMergeIcon, LoaderCircleIcon, SaveIcon, SearchIcon } from '@lucide/vue';
import { useQuery, useQueryClient } from '@tanstack/vue-query';
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';

const NONE_SENTINEL = '__none__';

const { t } = useI18n();
const { addErrorNotification, addSuccessNotification } = useNotificationCenter();
const queryClient = useQueryClient();

const productSearch = ref('');
const selectedForMerge = ref<string[]>([]);
const mergeTargetId = ref<string>('');
const editingName = ref<Record<string, string>>({});
const editingUnit = ref<Record<string, BaseProductUnit | typeof NONE_SENTINEL>>({});
const isMerging = ref(false);
const expandedProductId = ref<string | null>(null);

const { data: products } = useQuery({
  queryKey: ['receipt-products', productSearch],
  queryFn: () => loadProducts({ search: productSearch.value || undefined }),
});

const { data: allProducts } = useQuery({
  queryKey: ['receipt-products'],
  queryFn: () => loadProducts(),
});

const { data: expandedDetails, isLoading: isDetailsLoading } = useQuery({
  queryKey: ['receipt-product-details', expandedProductId],
  queryFn: () => loadProductDetails({ productId: expandedProductId.value! }),
  enabled: computed(() => Boolean(expandedProductId.value)),
});

const formatMoney = ({ value, currencyCode }: { value: number; currencyCode: string }): string =>
  `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value)} ${currencyCode}`;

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

const toggleExpand = ({ productId }: { productId: string }) => {
  expandedProductId.value = expandedProductId.value === productId ? null : productId;
};

const toggleMergeSelection = ({ productId }: { productId: string }) => {
  if (selectedForMerge.value.includes(productId)) {
    selectedForMerge.value = selectedForMerge.value.filter((id) => id !== productId);
    if (mergeTargetId.value === productId) {
      mergeTargetId.value = selectedForMerge.value[0] ?? '';
    }
  } else {
    selectedForMerge.value = [...selectedForMerge.value, productId];
    if (!mergeTargetId.value) {
      mergeTargetId.value = productId;
    }
  }
};

const handleUpdateProduct = async ({ productId }: { productId: string }) => {
  const existing = (products.value ?? []).find((p) => p.id === productId);
  if (!existing) return;

  const nextName = (editingName.value[productId] ?? existing.name).trim();
  const rawUnit = editingUnit.value[productId] ?? existing.defaultUnit ?? NONE_SENTINEL;
  const nextUnit = rawUnit === NONE_SENTINEL ? null : (rawUnit as BaseProductUnit);

  try {
    await updateProduct({
      productId,
      name: nextName,
      defaultUnit: nextUnit,
    });
    await invalidateAll();
    addSuccessNotification(t('analytics.receiptItems.notifications.productUpdated'));
  } catch (error) {
    addErrorNotification(
      error instanceof Error ? error.message : t('analytics.receiptItems.notifications.productUpdateFailed'),
    );
  }
};

const handleMerge = async () => {
  if (!mergeTargetId.value || selectedForMerge.value.length < 2) return;
  const sources = selectedForMerge.value.filter((id) => id !== mergeTargetId.value);
  isMerging.value = true;
  try {
    await mergeProducts({ targetProductId: mergeTargetId.value, sourceProductIds: sources });
    if (expandedProductId.value && sources.includes(expandedProductId.value)) {
      expandedProductId.value = mergeTargetId.value;
    }
    selectedForMerge.value = [];
    mergeTargetId.value = '';
    await invalidateAll();
    addSuccessNotification(t('analytics.receiptItems.notifications.merged'));
  } catch (error) {
    addErrorNotification(
      error instanceof Error ? error.message : t('analytics.receiptItems.notifications.mergeFailed'),
    );
  } finally {
    isMerging.value = false;
  }
};
</script>

<template>
  <div class="@container grid gap-4">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="relative min-w-[220px] flex-1 @md:max-w-xs">
        <SearchIcon
          class="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2"
        />
        <input
          v-model="productSearch"
          type="text"
          :placeholder="$t('analytics.receiptItems.products.searchPlaceholder')"
          class="border-input bg-input-background focus:border-ring focus:ring-ring/25 h-9 w-full rounded-md border pr-3 pl-8 text-sm focus:ring-[3px] focus:outline-hidden"
        />
      </div>

      <div
        v-if="selectedForMerge.length >= 2"
        class="border-primary/25 bg-primary/5 flex flex-wrap items-center gap-2 rounded-lg border px-3 py-1.5"
      >
        <Select v-model="mergeTargetId">
          <SelectTrigger size="sm" class="w-auto min-w-[180px]">
            <SelectValue>
              {{
                $t('analytics.receiptItems.products.mergeTarget', {
                  name: (allProducts ?? []).find((p) => p.id === mergeTargetId)?.name ?? '',
                })
              }}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem v-for="id in selectedForMerge" :key="id" :value="id">
              {{ (allProducts ?? []).find((p) => p.id === id)?.name }}
            </SelectItem>
          </SelectContent>
        </Select>

        <Button type="button" size="sm" :disabled="isMerging" @click="handleMerge">
          <LoaderCircleIcon v-if="isMerging" class="mr-1.5 size-4 animate-spin" />
          <GitMergeIcon v-else class="mr-1.5 size-4" />
          {{ $t('analytics.receiptItems.products.mergeButton', { count: selectedForMerge.length }) }}
        </Button>
      </div>
    </div>

    <div v-if="products?.length" class="divide-border divide-y">
      <div v-for="product in products" :key="product.id" class="py-3">
        <div class="flex flex-wrap items-center gap-2.5">
          <Checkbox
            :model-value="selectedForMerge.includes(product.id)"
            @update:model-value="toggleMergeSelection({ productId: product.id })"
          />
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            class="shrink-0"
            @click="toggleExpand({ productId: product.id })"
          >
            <ChevronDownIcon v-if="expandedProductId === product.id" class="size-4" />
            <ChevronRightIcon v-else class="size-4" />
          </Button>
          <input
            :value="editingName[product.id] ?? product.name"
            type="text"
            class="border-input bg-input-background focus:border-ring focus:ring-ring/25 h-9 min-w-[180px] flex-1 rounded-md border px-2.5 text-sm focus:ring-[3px] focus:outline-hidden"
            @input="editingName[product.id] = ($event.target as HTMLInputElement).value"
          />
          <Select
            :model-value="editingUnit[product.id] ?? product.defaultUnit ?? NONE_SENTINEL"
            @update:model-value="editingUnit[product.id] = $event as BaseProductUnit | typeof NONE_SENTINEL"
          >
            <SelectTrigger size="sm" class="w-28">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem :value="NONE_SENTINEL">{{ $t('analytics.receiptItems.products.unitNone') }}</SelectItem>
              <SelectItem v-for="u in BASE_PRODUCT_UNITS" :key="u" :value="u">{{ u }}</SelectItem>
            </SelectContent>
          </Select>
          <button type="button" class="cursor-pointer" @click="toggleExpand({ productId: product.id })">
            <StatusBadge variant="neutral">
              {{
                $t('analytics.receiptItems.products.counts', {
                  items: product.itemCount,
                  aliases: product.aliasCount,
                })
              }}
            </StatusBadge>
          </button>
          <Button type="button" variant="outline" size="sm" @click="handleUpdateProduct({ productId: product.id })">
            <SaveIcon class="mr-1.5 size-3.5" />
            {{ $t('analytics.receiptItems.products.save') }}
          </Button>
        </div>

        <!-- Expandable details: saved aliases + receipt items -->
        <div
          v-if="expandedProductId === product.id"
          class="border-border/70 bg-muted/30 mt-3 space-y-3 rounded-lg border p-3"
        >
          <div v-if="isDetailsLoading" class="text-muted-foreground flex items-center gap-2 py-2 text-xs">
            <LoaderCircleIcon class="size-3.5 animate-spin" />
            {{ $t('analytics.receiptItems.chart.loading') }}
          </div>
          <template v-else-if="expandedDetails">
            <!-- Aliases -->
            <div class="space-y-1.5">
              <div class="text-muted-foreground text-[11px] font-semibold tracking-wide uppercase">
                {{ $t('analytics.receiptItems.products.aliases') }}
              </div>
              <div v-if="expandedDetails.aliases.length" class="flex flex-wrap gap-1.5">
                <StatusBadge v-for="alias in expandedDetails.aliases" :key="alias.id" variant="info">
                  {{ alias.rawName }}
                  <span v-if="alias.payeeName" class="opacity-70">· {{ alias.payeeName }}</span>
                </StatusBadge>
              </div>
              <p v-else class="text-muted-foreground text-xs">
                {{ $t('analytics.receiptItems.products.noAliases') }}
              </p>
            </div>

            <!-- Items -->
            <div class="space-y-1.5">
              <div class="text-muted-foreground text-[11px] font-semibold tracking-wide uppercase">
                {{ $t('analytics.receiptItems.products.items') }}
              </div>
              <div v-if="expandedDetails.items.length" class="divide-border/60 divide-y text-xs">
                <div
                  v-for="item in expandedDetails.items"
                  :key="item.id"
                  class="flex flex-wrap items-center justify-between gap-2 py-1.5"
                >
                  <div class="min-w-0 flex-1">
                    <div class="truncate font-medium">{{ item.rawName }}</div>
                    <div class="text-muted-foreground">
                      {{ item.date }}
                      <span v-if="item.storeName"> · {{ item.storeName }}</span>
                      <span v-if="item.brand"> · {{ item.brand }}</span>
                    </div>
                  </div>
                  <div class="shrink-0 text-right tabular-nums">
                    <div class="font-semibold">
                      {{ formatMoney({ value: item.totalPrice, currencyCode: item.currencyCode }) }}
                    </div>
                    <div class="text-muted-foreground">{{ item.quantity }} {{ item.unit ?? '' }}</div>
                  </div>
                </div>
              </div>
              <p v-else class="text-muted-foreground text-xs">
                {{ $t('analytics.receiptItems.products.noItems') }}
              </p>
            </div>
          </template>
        </div>
      </div>
    </div>

    <p v-else class="text-muted-foreground py-8 text-center text-sm">
      {{ $t('analytics.receiptItems.chart.empty') }}
    </p>
  </div>
</template>
