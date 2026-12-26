<script lang="ts" setup>
import {
  loadBrandItems,
  loadBrands,
  loadProducts,
  mergeBrands,
  renameBrand,
  updateReceiptItem,
} from '@/api/receipt-items';
import ResponsiveAlertDialog from '@/components/common/responsive-alert-dialog.vue';
import { Button } from '@/components/lib/ui/button';
import { Checkbox } from '@/components/lib/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/lib/ui/select';
import { StatusBadge } from '@/components/lib/ui/status-badge';
import { useNotificationCenter } from '@/components/notification-center';
import { maskAmountText } from '@/js/helpers/formatters';
import type { ProductDetailItem } from '@bt/shared/types';
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  GitMergeIcon,
  LoaderCircleIcon,
  PencilIcon,
  SaveIcon,
  SearchIcon,
  XIcon,
} from '@lucide/vue';
import { useQuery, useQueryClient } from '@tanstack/vue-query';
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';

import OpenTransactionModal from './open-transaction-modal.vue';

const NONE_SENTINEL = '__none__';

const { t } = useI18n();
const { addErrorNotification, addSuccessNotification } = useNotificationCenter();
const queryClient = useQueryClient();

const openTransactionModalRef = ref<InstanceType<typeof OpenTransactionModal> | null>(null);
const brandSearch = ref('');
const selectedForMerge = ref<string[]>([]);
const mergeTargetKey = ref<string>('');
const editingName = ref<Record<string, string>>({});
const isMerging = ref(false);
const expandedBrandKey = ref<string | null>(null);
const pendingRename = ref<{ normalizedBrand: string; nextName: string; existingBrand: string } | null>(null);

const editingItemId = ref<string | null>(null);
const editingItemProductId = ref<string>(NONE_SENTINEL);
const editingItemBrand = ref<string>('');
const isSavingItem = ref(false);

const { data: brands } = useQuery({
  queryKey: ['receipt-brands'],
  queryFn: () => loadBrands(),
});

const { data: allProducts } = useQuery({
  queryKey: ['receipt-products'],
  queryFn: () => loadProducts(),
});

const filteredBrands = computed(() => {
  const list = brands.value ?? [];
  const q = brandSearch.value.trim().toLowerCase();
  if (!q) return list;
  return list.filter((b) => b.brand.toLowerCase().includes(q) || b.normalizedBrand.includes(q));
});

const { data: expandedItems, isLoading: isItemsLoading } = useQuery({
  queryKey: ['receipt-brand-items', expandedBrandKey],
  queryFn: () => loadBrandItems({ normalizedBrand: expandedBrandKey.value! }),
  enabled: computed(() => Boolean(expandedBrandKey.value)),
});

const formatMoney = ({ value, currencyCode }: { value: number; currencyCode: string }): string =>
  maskAmountText({
    text: `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value)} ${currencyCode}`,
  });

const invalidateAll = async () => {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ['receipt-brands'] }),
    queryClient.invalidateQueries({ queryKey: ['receipt-brand-items'] }),
    queryClient.invalidateQueries({ queryKey: ['receipt-products'] }),
    queryClient.invalidateQueries({ queryKey: ['receipt-product-details'] }),
    queryClient.invalidateQueries({ queryKey: ['receipt-analytics'] }),
  ]);
};

const toggleExpand = ({ normalizedBrand }: { normalizedBrand: string }) => {
  editingItemId.value = null;
  expandedBrandKey.value = expandedBrandKey.value === normalizedBrand ? null : normalizedBrand;
};

const toggleMergeSelection = ({ normalizedBrand }: { normalizedBrand: string }) => {
  if (selectedForMerge.value.includes(normalizedBrand)) {
    selectedForMerge.value = selectedForMerge.value.filter((b) => b !== normalizedBrand);
    if (mergeTargetKey.value === normalizedBrand) {
      mergeTargetKey.value = selectedForMerge.value[0] ?? '';
    }
  } else {
    selectedForMerge.value = [...selectedForMerge.value, normalizedBrand];
    if (!mergeTargetKey.value) {
      mergeTargetKey.value = normalizedBrand;
    }
  }
};

const executeRenameBrand = async ({ normalizedBrand, nextName }: { normalizedBrand: string; nextName: string }) => {
  try {
    const res = await renameBrand({ fromNormalizedBrand: normalizedBrand, newName: nextName });
    delete editingName.value[normalizedBrand];
    if (expandedBrandKey.value === normalizedBrand) {
      expandedBrandKey.value = res.normalizedBrand;
    }
    await invalidateAll();
    addSuccessNotification(t('analytics.receiptItems.brands.notifications.updated'));
  } catch (error) {
    addErrorNotification(
      error instanceof Error ? error.message : t('analytics.receiptItems.brands.notifications.updateFailed'),
    );
  }
};

const handleRenameBrand = async ({ normalizedBrand }: { normalizedBrand: string }) => {
  const existing = (brands.value ?? []).find((b) => b.normalizedBrand === normalizedBrand);
  if (!existing) return;

  const nextName = (editingName.value[normalizedBrand] ?? existing.brand).trim();
  if (!nextName) return;

  const normalizedNext = nextName.toLowerCase();
  const collision = (brands.value ?? []).find(
    (b) =>
      b.normalizedBrand !== normalizedBrand &&
      (b.normalizedBrand === normalizedNext || b.brand.trim().toLowerCase() === normalizedNext),
  );
  if (collision) {
    pendingRename.value = { normalizedBrand, nextName, existingBrand: collision.brand };
    return;
  }

  await executeRenameBrand({ normalizedBrand, nextName });
};

const confirmPendingRename = async () => {
  const target = pendingRename.value;
  if (!target) return;
  pendingRename.value = null;
  await executeRenameBrand({ normalizedBrand: target.normalizedBrand, nextName: target.nextName });
};

const startEditItem = ({ item }: { item: ProductDetailItem }) => {
  editingItemId.value = item.id;
  editingItemProductId.value = item.productId ?? NONE_SENTINEL;
  editingItemBrand.value = item.brand ?? '';
};

const cancelEditItem = () => {
  editingItemId.value = null;
};

const handleSaveItem = async ({ item }: { item: ProductDetailItem }) => {
  isSavingItem.value = true;
  try {
    await updateReceiptItem({
      itemId: item.id,
      productId: editingItemProductId.value === NONE_SENTINEL ? null : editingItemProductId.value,
      brand: editingItemBrand.value.trim() || null,
    });
    editingItemId.value = null;
    await invalidateAll();
    addSuccessNotification(t('analytics.receiptItems.notifications.itemUpdated'));
  } catch (error) {
    addErrorNotification(
      error instanceof Error ? error.message : t('analytics.receiptItems.notifications.itemUpdateFailed'),
    );
  } finally {
    isSavingItem.value = false;
  }
};

const handleMerge = async () => {
  if (!mergeTargetKey.value || selectedForMerge.value.length < 2) return;
  const targetEntry = (brands.value ?? []).find((b) => b.normalizedBrand === mergeTargetKey.value);
  if (!targetEntry) return;

  isMerging.value = true;
  try {
    const res = await mergeBrands({
      targetBrand: targetEntry.brand,
      sourceNormalizedBrands: selectedForMerge.value,
    });
    if (expandedBrandKey.value && selectedForMerge.value.includes(expandedBrandKey.value)) {
      expandedBrandKey.value = res.normalizedBrand;
    }
    selectedForMerge.value = [];
    mergeTargetKey.value = '';
    await invalidateAll();
    addSuccessNotification(t('analytics.receiptItems.brands.notifications.merged'));
  } catch (error) {
    addErrorNotification(
      error instanceof Error ? error.message : t('analytics.receiptItems.brands.notifications.mergeFailed'),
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
          v-model="brandSearch"
          type="text"
          :placeholder="$t('analytics.receiptItems.brands.searchPlaceholder')"
          class="border-input bg-input-background focus:border-ring focus:ring-ring/25 h-9 w-full rounded-md border pr-3 pl-8 text-sm focus:ring-[3px] focus:outline-hidden"
        />
      </div>

      <div
        v-if="selectedForMerge.length >= 2"
        class="border-primary/25 bg-primary/5 flex flex-wrap items-center gap-2 rounded-lg border px-3 py-1.5"
      >
        <Select v-model="mergeTargetKey">
          <SelectTrigger size="sm" class="w-auto min-w-[180px]">
            <SelectValue>
              {{
                $t('analytics.receiptItems.brands.mergeTarget', {
                  name: (brands ?? []).find((b) => b.normalizedBrand === mergeTargetKey)?.brand ?? '',
                })
              }}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem v-for="key in selectedForMerge" :key="key" :value="key">
              {{ (brands ?? []).find((b) => b.normalizedBrand === key)?.brand }}
            </SelectItem>
          </SelectContent>
        </Select>

        <Button type="button" size="sm" :disabled="isMerging" @click="handleMerge">
          <LoaderCircleIcon v-if="isMerging" class="mr-1.5 size-4 animate-spin" />
          <GitMergeIcon v-else class="mr-1.5 size-4" />
          {{ $t('analytics.receiptItems.brands.mergeButton', { count: selectedForMerge.length }) }}
        </Button>
      </div>
    </div>

    <div v-if="filteredBrands.length" class="divide-border divide-y">
      <div v-for="b in filteredBrands" :key="b.normalizedBrand" class="py-3">
        <div class="flex flex-wrap items-center gap-2.5">
          <Checkbox
            :model-value="selectedForMerge.includes(b.normalizedBrand)"
            @update:model-value="toggleMergeSelection({ normalizedBrand: b.normalizedBrand })"
          />
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            class="shrink-0"
            @click="toggleExpand({ normalizedBrand: b.normalizedBrand })"
          >
            <ChevronDownIcon v-if="expandedBrandKey === b.normalizedBrand" class="size-4" />
            <ChevronRightIcon v-else class="size-4" />
          </Button>
          <input
            :value="editingName[b.normalizedBrand] ?? b.brand"
            type="text"
            class="border-input bg-input-background focus:border-ring focus:ring-ring/25 h-9 min-w-[180px] flex-1 rounded-md border px-2.5 text-sm focus:ring-[3px] focus:outline-hidden"
            @input="editingName[b.normalizedBrand] = ($event.target as HTMLInputElement).value"
          />
          <button type="button" class="cursor-pointer" @click="toggleExpand({ normalizedBrand: b.normalizedBrand })">
            <StatusBadge variant="neutral">
              {{ $t('analytics.receiptItems.brands.itemCount', { count: b.itemCount }) }}
            </StatusBadge>
          </button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            @click="handleRenameBrand({ normalizedBrand: b.normalizedBrand })"
          >
            <SaveIcon class="mr-1.5 size-3.5" />
            {{ $t('analytics.receiptItems.brands.save') }}
          </Button>
        </div>

        <!-- Expandable receipt items for this brand -->
        <div
          v-if="expandedBrandKey === b.normalizedBrand"
          class="border-border/70 bg-muted/30 mt-3 space-y-1.5 rounded-lg border p-3"
        >
          <div v-if="isItemsLoading" class="text-muted-foreground flex items-center gap-2 py-2 text-xs">
            <LoaderCircleIcon class="size-3.5 animate-spin" />
            {{ $t('analytics.receiptItems.chart.loading') }}
          </div>
          <div v-else-if="expandedItems?.length" class="divide-border/60 divide-y text-xs">
            <div v-for="item in expandedItems" :key="item.id" class="py-2">
              <div v-if="editingItemId === item.id" class="flex flex-wrap items-center gap-2">
                <div class="min-w-0 flex-1 font-medium">{{ item.rawName }}</div>
                <Select v-model="editingItemProductId">
                  <SelectTrigger size="sm" class="w-48">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem :value="NONE_SENTINEL">{{
                      $t('analytics.receiptItems.products.reassignPlaceholder')
                    }}</SelectItem>
                    <SelectItem v-for="p in allProducts ?? []" :key="p.id" :value="p.id">
                      {{ p.name }}
                    </SelectItem>
                  </SelectContent>
                </Select>
                <input
                  v-model="editingItemBrand"
                  type="text"
                  :placeholder="$t('analytics.receiptItems.filters.brand')"
                  class="border-input bg-input-background h-8 w-36 rounded-md border px-2 text-xs"
                />
                <Button
                  type="button"
                  size="icon-sm"
                  variant="default"
                  :disabled="isSavingItem"
                  @click="handleSaveItem({ item })"
                >
                  <LoaderCircleIcon v-if="isSavingItem" class="size-3.5 animate-spin" />
                  <CheckIcon v-else class="size-3.5" />
                </Button>
                <Button type="button" size="icon-sm" variant="ghost" @click="cancelEditItem">
                  <XIcon class="size-3.5" />
                </Button>
              </div>

              <div v-else class="flex flex-wrap items-center justify-between gap-2">
                <div class="min-w-0 flex-1">
                  <button
                    type="button"
                    class="hover:text-primary inline-flex max-w-full cursor-pointer items-center gap-1 text-left font-medium transition-colors"
                    :title="$t('analytics.receiptItems.products.openTransaction')"
                    @click="openTransactionModalRef?.openTransaction({ transactionId: item.transactionId })"
                  >
                    <span class="truncate">{{ item.rawName }}</span>
                    <ExternalLinkIcon class="size-3 shrink-0 opacity-60" />
                  </button>
                  <div class="text-muted-foreground">
                    {{ item.date }}
                    <span v-if="item.storeName"> · {{ item.storeName }}</span>
                    <span v-if="item.productName"> · {{ item.productName }}</span>
                  </div>
                </div>
                <div class="flex items-center gap-2">
                  <div class="shrink-0 text-right tabular-nums">
                    <div class="font-semibold">
                      {{ formatMoney({ value: item.totalPrice, currencyCode: item.currencyCode }) }}
                    </div>
                    <div class="text-muted-foreground">{{ item.quantity }} {{ item.unit ?? '' }}</div>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    class="text-muted-foreground hover:text-foreground shrink-0"
                    :title="$t('analytics.receiptItems.products.editItem')"
                    @click="startEditItem({ item })"
                  >
                    <PencilIcon class="size-3.5" />
                  </Button>
                </div>
              </div>
            </div>
          </div>
          <p v-else class="text-muted-foreground text-xs">
            {{ $t('analytics.receiptItems.brands.noItems') }}
          </p>
        </div>
      </div>
    </div>

    <p v-else class="text-muted-foreground py-8 text-center text-sm">
      {{ $t('analytics.receiptItems.brands.empty') }}
    </p>

    <OpenTransactionModal ref="openTransactionModalRef" />

    <ResponsiveAlertDialog
      :open="pendingRename !== null"
      :confirm-label="$t('common.actions.confirm')"
      @update:open="if (!$event) pendingRename = null;"
      @confirm="confirmPendingRename"
    >
      <template #title>
        {{ $t('analytics.receiptItems.brands.mergeButton', { count: 2 }) }}
      </template>
      <template #description>
        {{ pendingRename?.existingBrand }} → {{ pendingRename?.nextName }}
      </template>
    </ResponsiveAlertDialog>
  </div>
</template>
