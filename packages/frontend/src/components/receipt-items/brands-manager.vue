<script lang="ts" setup>
import { loadBrandItems, loadBrands, mergeBrands, renameBrand } from '@/api/receipt-items';
import { Button } from '@/components/lib/ui/button';
import { Checkbox } from '@/components/lib/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/lib/ui/select';
import { StatusBadge } from '@/components/lib/ui/status-badge';
import { useNotificationCenter } from '@/components/notification-center';
import { ChevronDownIcon, ChevronRightIcon, GitMergeIcon, LoaderCircleIcon, SaveIcon, SearchIcon } from '@lucide/vue';
import { useQuery, useQueryClient } from '@tanstack/vue-query';
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';

const { t } = useI18n();
const { addErrorNotification, addSuccessNotification } = useNotificationCenter();
const queryClient = useQueryClient();

const brandSearch = ref('');
const selectedForMerge = ref<string[]>([]);
const mergeTargetKey = ref<string>('');
const editingName = ref<Record<string, string>>({});
const isMerging = ref(false);
const expandedBrandKey = ref<string | null>(null);

const { data: brands } = useQuery({
  queryKey: ['receipt-brands'],
  queryFn: () => loadBrands(),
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
  `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value)} ${currencyCode}`;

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

const handleRenameBrand = async ({ normalizedBrand }: { normalizedBrand: string }) => {
  const existing = (brands.value ?? []).find((b) => b.normalizedBrand === normalizedBrand);
  if (!existing) return;

  const nextName = (editingName.value[normalizedBrand] ?? existing.brand).trim();
  if (!nextName) return;

  try {
    const res = await renameBrand({ fromNormalizedBrand: normalizedBrand, newName: nextName });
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
            <div
              v-for="item in expandedItems"
              :key="item.id"
              class="flex flex-wrap items-center justify-between gap-2 py-1.5"
            >
              <div class="min-w-0 flex-1">
                <div class="truncate font-medium">{{ item.rawName }}</div>
                <div class="text-muted-foreground">
                  {{ item.date }}
                  <span v-if="item.storeName"> · {{ item.storeName }}</span>
                  <span v-if="item.productName"> · {{ item.productName }}</span>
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
            {{ $t('analytics.receiptItems.brands.noItems') }}
          </p>
        </div>
      </div>
    </div>

    <p v-else class="text-muted-foreground py-8 text-center text-sm">
      {{ $t('analytics.receiptItems.brands.empty') }}
    </p>
  </div>
</template>
