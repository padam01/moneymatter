<script lang="ts" setup>
import {
  deleteProduct,
  deleteProductAlias,
  loadProductDetails,
  loadProducts,
  mergeProducts,
  updateProduct,
  updateReceiptItem,
} from '@/api/receipt-items';
import type { FormattedCategory } from '@/common/types';
import CategoryCircle from '@/components/common/category-circle.vue';
import ResponsiveAlertDialog from '@/components/common/responsive-alert-dialog.vue';
import CategorySelectField from '@/components/fields/category-select-field.vue';
import { Button } from '@/components/lib/ui/button';
import { Checkbox } from '@/components/lib/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/lib/ui/select';
import { StatusBadge } from '@/components/lib/ui/status-badge';
import { useNotificationCenter } from '@/components/notification-center';
import { maskAmountText } from '@/js/helpers/formatters';
import { useCategoriesStore, useTagsStore } from '@/stores';
import {
  type BaseProductUnit,
  BASE_PRODUCT_UNITS,
  type ProductDetailItem,
  type ProductSummary,
} from '@bt/shared/types';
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
  Trash2Icon,
  XIcon,
} from '@lucide/vue';
import { useQuery, useQueryClient } from '@tanstack/vue-query';
import { computed, nextTick, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';

import { formatProductUnit } from './format-unit';
import OpenTransactionModal from './open-transaction-modal.vue';
import ReceiptMultiSelect, { type ReceiptMultiSelectOption } from './receipt-multi-select.vue';

const NONE_SENTINEL = '__none__';
const NEW_GROUP_SENTINEL = '__new__';

const MASS_QUICK_PACKS: Array<{ label: string; size: number; unit: string }> = [
  { label: '80g', size: 80, unit: 'g' },
  { label: '90g', size: 90, unit: 'g' },
  { label: '100g', size: 100, unit: 'g' },
  { label: '150g', size: 150, unit: 'g' },
  { label: '200g', size: 200, unit: 'g' },
  { label: '330g', size: 330, unit: 'g' },
  { label: '450g', size: 450, unit: 'g' },
  { label: '500g', size: 500, unit: 'g' },
  { label: '1kg', size: 1, unit: 'kg' },
];
const VOLUME_QUICK_PACKS: Array<{ label: string; size: number; unit: string }> = [
  { label: '250ml', size: 250, unit: 'ml' },
  { label: '330ml', size: 330, unit: 'ml' },
  { label: '500ml', size: 500, unit: 'ml' },
  { label: '1l', size: 1, unit: 'l' },
  { label: '1.5l', size: 1.5, unit: 'l' },
  { label: '2l', size: 2, unit: 'l' },
];

const isCountItemUnit = (unit: string | null | undefined): boolean => {
  const cleaned = (unit ?? '').trim().toLowerCase();
  return !cleaned || ['db', 'pcs', 'pc', 'piece', 'cs', 'csomag', 'pack', 'box', 'bag', 'can', 'bottle'].includes(cleaned);
};

const quickPacksForProduct = (defaultUnit: string | null) =>
  defaultUnit === 'l' ? VOLUME_QUICK_PACKS : MASS_QUICK_PACKS;

const needsQuickPack = (
  item: ProductDetailItem,
  defaultUnit: string | null,
  aliases: Array<{ rawName: string; defaultPackageSize?: number | null }> = [],
): boolean => {
  if (!isCountItemUnit(item.unit)) return false;
  if (defaultUnit !== 'kg' && defaultUnit !== 'l') return false;
  if (item.normalizedQuantity !== null && item.normalizedQuantity > 0) {
    if (item.normalizedQuantity !== item.quantity) return false;
    // 1 kg / 1000 g / 1 l packages yield normalizedQuantity === quantity; check alias or rawName.
    const rawLower = item.rawName.trim().toLowerCase();
    const hasAliasPack = aliases.some(
      (a) => a.rawName.trim().toLowerCase() === rawLower && (a.defaultPackageSize ?? 0) > 0,
    );
    const normalizedRawName = item.rawName.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    if (hasAliasPack || /\b(?:1\s*(?:kg|l|liter)|1000\s*(?:g|ml))\b/i.test(normalizedRawName)) {
      return false;
    }
  }
  return true;
};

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

const openTransactionModalRef = ref<InstanceType<typeof OpenTransactionModal> | null>(null);
const productSearch = ref('');
const onlyMissingPackSize = ref(false);
const selectedForMerge = ref<string[]>([]);
const mergeTargetId = ref<string>('');
const editingName = ref<Record<string, string>>({});
const editingUnit = ref<Record<string, BaseProductUnit | null>>({});
const editingCategory = ref<Record<string, string | null>>({});
const editingExcludePrice = ref<Record<string, boolean>>({});
const editingTags = ref<Record<string, string[]>>({});
const activeCategoryProductId = ref<string | null>(null);
const activeCategoryFieldRefs = new Map<string, InstanceType<typeof CategorySelectField>>();
const setActiveCategoryFieldRef = (productId: string, el: unknown) => {
  if (el) {
    activeCategoryFieldRefs.set(productId, el as InstanceType<typeof CategorySelectField>);
  } else {
    activeCategoryFieldRefs.delete(productId);
  }
};
const activeTagsProductId = ref<string | null>(null);
const pendingDelete = ref<{ type: 'product' | 'alias'; id: string; label: string } | null>(null);
const isSavingAll = ref(false);
const isMerging = ref(false);
const expandedProductId = ref<string | null>(null);

const confirmPendingDelete = async () => {
  const target = pendingDelete.value;
  if (!target) return;
  pendingDelete.value = null;
  if (target.type === 'product') {
    await handleDeleteProduct({ productId: target.id });
  } else {
    await handleDeleteAlias({ aliasId: target.id });
  }
};
const editingItemId = ref<string | null>(null);
const editingItemProductId = ref<string>(NONE_SENTINEL);
const editingItemNewProductName = ref<string>('');
const editingItemBrand = ref<string>('');
const isSavingItem = ref(false);

const { data: allProducts, isLoading: isProductsLoading } = useQuery({
  queryKey: ['receipt-products'],
  queryFn: () => loadProducts(),
});

const missingPackSizeProductCount = computed(
  () => (allProducts.value ?? []).filter((p) => (p.missingPackSizeCount ?? 0) > 0).length,
);

const filteredProducts = computed(() => {
  const list = allProducts.value ?? [];
  const q = productSearch.value.trim().toLowerCase();
  return list.filter((product) => {
    if (onlyMissingPackSize.value && !(product.missingPackSizeCount && product.missingPackSizeCount > 0)) {
      return false;
    }
    if (!q) return true;
    return product.name.toLowerCase().includes(q);
  });
});

const { data: expandedDetails, isLoading: isDetailsLoading } = useQuery({
  queryKey: ['receipt-product-details', expandedProductId],
  queryFn: () => loadProductDetails({ productId: expandedProductId.value! }),
  enabled: computed(() => Boolean(expandedProductId.value)),
});

const formattedCategoryMap = computed(() => {
  const map = new Map<string, FormattedCategory>();
  const walk = (nodes: FormattedCategory[]) => {
    for (const node of nodes) {
      map.set(node.id, node);
      if (node.subCategories?.length) {
        walk(node.subCategories);
      }
    }
  };
  walk(categoriesStore.formattedCategories);
  return map;
});

const tagOptions = computed<ReceiptMultiSelectOption[]>(() =>
  tagsStore.tags.map((tag) => ({
    value: tag.id,
    label: tag.name,
    color: tag.color,
  })),
);

const formatMoney = ({ value, currencyCode }: { value: number; currencyCode: string }): string =>
  maskAmountText({
    text: `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value)} ${currencyCode}`,
  });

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
  editingItemId.value = null;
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

const getEffectiveUnit = ({ product }: { product: ProductSummary }): BaseProductUnit | null =>
  product.id in editingUnit.value ? editingUnit.value[product.id]! : (product.defaultUnit as BaseProductUnit | null);

const getEffectiveCategoryId = ({ product }: { product: ProductSummary }): string | null =>
  product.id in editingCategory.value ? editingCategory.value[product.id]! : product.categoryId;

const getEffectiveCategory = ({ product }: { product: ProductSummary }): FormattedCategory | null => {
  const categoryId = getEffectiveCategoryId({ product });
  return categoryId ? (formattedCategoryMap.value.get(categoryId) ?? null) : null;
};

const getEffectiveTags = ({ product }: { product: ProductSummary }): string[] =>
  product.id in editingTags.value ? editingTags.value[product.id]! : product.tagIds;

const getEffectiveExcludePrice = ({ product }: { product: ProductSummary }): boolean =>
  product.id in editingExcludePrice.value
    ? editingExcludePrice.value[product.id]!
    : Boolean(product.excludeFromPriceAnalytics);

const areStringArraysEqual = ({ a, b }: { a: string[]; b: string[] }): boolean => {
  if (a.length !== b.length) return false;
  const sortedA = [...a].sort();
  const sortedB = [...b].sort();
  return sortedA.every((value, idx) => value === sortedB[idx]);
};

const isProductDirty = ({ product }: { product: ProductSummary }): boolean => {
  const nextName = (editingName.value[product.id] ?? product.name).trim() || product.name;
  if (nextName !== product.name) return true;
  if (getEffectiveUnit({ product }) !== product.defaultUnit) return true;
  if (getEffectiveCategoryId({ product }) !== product.categoryId) return true;
  if (getEffectiveExcludePrice({ product }) !== Boolean(product.excludeFromPriceAnalytics)) return true;
  if (!areStringArraysEqual({ a: getEffectiveTags({ product }), b: product.tagIds })) return true;
  return false;
};

const dirtyProducts = computed(() => (allProducts.value ?? []).filter((product) => isProductDirty({ product })));

const activateCategoryPicker = async ({ productId }: { productId: string }) => {
  activeCategoryProductId.value = productId;
  await nextTick();
  activeCategoryFieldRefs.get(productId)?.open();
};

const setEditingCategory = ({ productId, category }: { productId: string; category: FormattedCategory | null }) => {
  editingCategory.value = { ...editingCategory.value, [productId]: category?.id ?? null };
};

const clearEditingCategory = ({ productId }: { productId: string }) => {
  editingCategory.value = { ...editingCategory.value, [productId]: null };
};

const clearEditingTags = ({ productId }: { productId: string }) => {
  editingTags.value = { ...editingTags.value, [productId]: [] };
};

const discardAllChanges = () => {
  editingName.value = {};
  editingUnit.value = {};
  editingCategory.value = {};
  editingExcludePrice.value = {};
  editingTags.value = {};
};

const handleSaveAllChanges = async () => {
  const toSave = dirtyProducts.value;
  if (!toSave.length || isSavingAll.value) return;

  isSavingAll.value = true;
  let savedCount = 0;

  try {
    // Save sequentially so concurrent product renames cannot collide.
    for (const product of toSave) {
      const trimmedName = (editingName.value[product.id] ?? product.name).trim() || product.name;
      await updateProduct({
        productId: product.id,
        name: trimmedName,
        defaultUnit: getEffectiveUnit({ product }),
        categoryId: getEffectiveCategoryId({ product }),
        excludeFromPriceAnalytics: getEffectiveExcludePrice({ product }),
        tagIds: getEffectiveTags({ product }),
      });
      delete editingName.value[product.id];
      delete editingUnit.value[product.id];
      delete editingCategory.value[product.id];
      delete editingExcludePrice.value[product.id];
      delete editingTags.value[product.id];
      savedCount += 1;
    }
    await invalidateAll();
    addSuccessNotification(t('analytics.receiptItems.notifications.productsUpdated', { count: savedCount }));
  } catch (error) {
    if (savedCount > 0) {
      await invalidateAll();
    }
    addErrorNotification(
      error instanceof Error ? error.message : t('analytics.receiptItems.notifications.productUpdateFailed'),
    );
  } finally {
    isSavingAll.value = false;
  }
};

const handleDeleteProduct = async ({ productId }: { productId: string }) => {
  try {
    await deleteProduct({ productId });
    if (expandedProductId.value === productId) {
      expandedProductId.value = null;
    }
    selectedForMerge.value = selectedForMerge.value.filter((id) => id !== productId);
    if (mergeTargetId.value === productId) {
      mergeTargetId.value = selectedForMerge.value[0] ?? '';
    }
    await invalidateAll();
    addSuccessNotification(t('analytics.receiptItems.notifications.productDeleted'));
  } catch (error) {
    addErrorNotification(
      error instanceof Error ? error.message : t('analytics.receiptItems.notifications.productDeleteFailed'),
    );
  }
};

const handleDeleteAlias = async ({ aliasId }: { aliasId: string }) => {
  try {
    await deleteProductAlias({ aliasId });
    await invalidateAll();
    addSuccessNotification(t('analytics.receiptItems.notifications.aliasDeleted'));
  } catch (error) {
    addErrorNotification(
      error instanceof Error ? error.message : t('analytics.receiptItems.notifications.aliasDeleteFailed'),
    );
  }
};

const startEditItem = ({ item }: { item: ProductDetailItem }) => {
  editingItemId.value = item.id;
  editingItemProductId.value = item.productId ?? NONE_SENTINEL;
  editingItemNewProductName.value = '';
  editingItemBrand.value = item.brand ?? '';
};

const cancelEditItem = () => {
  editingItemId.value = null;
  editingItemNewProductName.value = '';
};

const handleSaveItem = async ({ item }: { item: ProductDetailItem }) => {
  const isNewGroup = editingItemProductId.value === NEW_GROUP_SENTINEL;
  const trimmedNewName = editingItemNewProductName.value.trim();
  if (isNewGroup && !trimmedNewName) return;

  isSavingItem.value = true;
  try {
    await updateReceiptItem({
      itemId: item.id,
      productId: isNewGroup ? undefined : editingItemProductId.value === NONE_SENTINEL ? null : editingItemProductId.value,
      newProductName: isNewGroup ? trimmedNewName : undefined,
      brand: editingItemBrand.value.trim() || null,
    });
    editingItemId.value = null;
    editingItemNewProductName.value = '';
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

const handleQuickSetPackageSize = async ({
  item,
  size,
  unit,
}: {
  item: ProductDetailItem;
  size: number;
  unit: string;
}) => {
  isSavingItem.value = true;
  try {
    await updateReceiptItem({
      itemId: item.id,
      packageSize: size,
      packageUnit: unit,
    });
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
    <div class="bg-card/95 sticky top-0 z-10 flex flex-wrap items-center justify-between gap-3 py-1 backdrop-blur-xs">
      <div class="flex flex-wrap items-center gap-2">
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
        <Button
          v-if="missingPackSizeProductCount > 0 || onlyMissingPackSize"
          type="button"
          size="sm"
          :variant="onlyMissingPackSize ? 'secondary' : 'outline'"
          @click="onlyMissingPackSize = !onlyMissingPackSize"
        >
          {{ $t('analytics.receiptItems.products.missingPackSizeFilter', { count: missingPackSizeProductCount }) }}
        </Button>
      </div>

      <div class="flex flex-wrap items-center gap-2">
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

        <Button
          v-if="dirtyProducts.length > 0"
          type="button"
          variant="ghost"
          size="sm"
          :disabled="isSavingAll"
          @click="discardAllChanges"
        >
          {{ $t('analytics.receiptItems.products.discardChanges') }}
        </Button>

        <Button
          type="button"
          :variant="dirtyProducts.length > 0 ? 'default' : 'outline'"
          size="sm"
          :disabled="dirtyProducts.length === 0 || isSavingAll"
          @click="handleSaveAllChanges"
        >
          <LoaderCircleIcon v-if="isSavingAll" class="mr-1.5 size-3.5 animate-spin" />
          <SaveIcon v-else class="mr-1.5 size-3.5" />
          {{
            dirtyProducts.length > 0
              ? $t('analytics.receiptItems.products.saveChanges', { count: dirtyProducts.length })
              : $t('analytics.receiptItems.products.save')
          }}
        </Button>
      </div>
    </div>

    <div v-if="isProductsLoading" class="text-muted-foreground flex items-center gap-2 py-8 text-sm">
      <LoaderCircleIcon class="size-4 animate-spin" />
      {{ $t('analytics.receiptItems.products.loading') }}
    </div>

    <div v-else-if="filteredProducts.length" class="divide-border divide-y">
      <div
        v-for="product in filteredProducts"
        :key="product.id"
        :class="['py-3 transition-colors', isProductDirty({ product }) ? 'bg-primary/5 -mx-2 rounded-lg px-2' : '']"
      >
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
            class="border-input bg-input-background focus:border-ring focus:ring-ring/25 h-9 min-w-[160px] flex-1 rounded-md border px-2.5 text-sm focus:ring-[3px] focus:outline-hidden"
            @input="editingName[product.id] = ($event.target as HTMLInputElement).value"
          />
          <select
            :value="getEffectiveUnit({ product }) ?? ''"
            class="border-input bg-input-background focus:border-ring focus:ring-ring/25 h-9 w-22 shrink-0 rounded-md border px-2 text-sm focus:ring-[3px] focus:outline-hidden"
            @change="
              editingUnit[product.id] = (($event.target as HTMLSelectElement).value || null) as BaseProductUnit | null
            "
          >
            <option value="" class="bg-popover text-popover-foreground">
              {{ $t('analytics.receiptItems.products.unitNone') }}
            </option>
            <option v-for="u in BASE_PRODUCT_UNITS" :key="u" :value="u" class="bg-popover text-popover-foreground">
              {{ formatProductUnit(u, $t) }}
            </option>
          </select>
          <div class="w-52 shrink-0">
            <CategorySelectField
              v-if="activeCategoryProductId === product.id"
              :ref="(el) => setActiveCategoryFieldRef(product.id, el)"
              size="sm"
              popover-class-name="min-w-72"
              :model-value="getEffectiveCategory({ product })"
              :values="categoriesStore.formattedCategories"
              :categories-map="categoriesStore.categoriesMap"
              :placeholder="$t('analytics.receiptItems.products.categoryNone')"
              @update:model-value="setEditingCategory({ productId: product.id, category: $event })"
            />
            <div
              v-else
              class="border-input bg-input-background focus-within:ring-ring/25 flex h-9 w-full items-center rounded-md border focus-within:ring-[3px]"
            >
              <button
                type="button"
                class="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 px-3 text-left text-sm focus:outline-hidden"
                @click="activateCategoryPicker({ productId: product.id })"
              >
                <template v-if="getEffectiveCategory({ product })">
                  <CategoryCircle
                    :category="getEffectiveCategory({ product })!"
                    :categories-map="categoriesStore.categoriesMap"
                    class="shrink-0"
                  />
                  <span class="min-w-0 flex-1 truncate">
                    {{ getEffectiveCategory({ product })!.name }}
                  </span>
                </template>
                <span v-else class="text-muted-foreground min-w-0 flex-1 truncate">
                  {{ $t('analytics.receiptItems.products.categoryNone') }}
                </span>
                <ChevronDownIcon class="text-popover-foreground size-5 shrink-0 opacity-70" />
              </button>
              <button
                v-if="getEffectiveCategory({ product })"
                type="button"
                class="text-muted-foreground hover:text-foreground shrink-0 cursor-pointer pr-2.5"
                :aria-label="$t('common.actions.clear')"
                @click="clearEditingCategory({ productId: product.id })"
              >
                <XIcon class="size-4" />
              </button>
            </div>
          </div>
          <div class="w-40 shrink-0">
            <ReceiptMultiSelect
              v-if="activeTagsProductId === product.id"
              :default-open="true"
              :model-value="getEffectiveTags({ product })"
              :all-label="$t('analytics.receiptItems.products.tagsNone')"
              :search-placeholder="$t('analytics.receiptItems.filters.searchTags')"
              :empty-label="$t('analytics.receiptItems.filters.noMatches')"
              :options="tagOptions"
              @update:model-value="editingTags[product.id] = $event"
            />
            <div
              v-else
              class="border-input bg-input-background focus-within:ring-ring/25 flex h-9 w-full items-center overflow-hidden rounded-md border focus-within:ring-[3px]"
            >
              <button
                type="button"
                class="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 px-3 text-left text-sm focus:outline-hidden"
                @click="activeTagsProductId = product.id"
              >
                <template v-if="getEffectiveTags({ product }).length">
                  <span class="flex shrink-0 items-center -space-x-1">
                    <span
                      v-for="tagId in getEffectiveTags({ product }).slice(0, 3)"
                      :key="tagId"
                      class="border-background size-2.5 rounded-full border"
                      :style="{ backgroundColor: tagsStore.tagsMap[tagId]?.color ?? '#94a3b8' }"
                    />
                  </span>
                  <span class="min-w-0 flex-1 truncate">
                    {{
                      getEffectiveTags({ product }).length === 1
                        ? (tagsStore.tagsMap[getEffectiveTags({ product })[0]!]?.name ??
                          $t('analytics.receiptItems.filters.selectedMany', { count: 1 }))
                        : $t('analytics.receiptItems.filters.selectedMany', {
                            count: getEffectiveTags({ product }).length,
                          })
                    }}
                  </span>
                </template>
                <span v-else class="text-muted-foreground min-w-0 flex-1 truncate">
                  {{ $t('analytics.receiptItems.products.tagsNone') }}
                </span>
                <ChevronDownIcon class="text-muted-foreground size-4 shrink-0 opacity-60" />
              </button>
              <button
                v-if="getEffectiveTags({ product }).length"
                type="button"
                class="text-muted-foreground hover:text-foreground shrink-0 cursor-pointer pr-2.5"
                :aria-label="$t('common.actions.clear')"
                @click="clearEditingTags({ productId: product.id })"
              >
                <XIcon class="size-3.5" />
              </button>
            </div>
          </div>
          <label
            class="text-muted-foreground hover:text-foreground flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-transparent px-2 text-xs select-none"
            :title="$t('analytics.receiptItems.products.excludeFromPriceAnalyticsHint')"
          >
            <Checkbox
              :model-value="getEffectiveExcludePrice({ product })"
              @update:model-value="editingExcludePrice[product.id] = Boolean($event)"
            />
            <span>{{ $t('analytics.receiptItems.products.excludeFromPriceAnalytics') }}</span>
          </label>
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
          <Button
            v-if="product.itemCount === 0"
            type="button"
            variant="ghost"
            size="icon-sm"
            class="text-muted-foreground hover:text-destructive shrink-0"
            :title="$t('analytics.receiptItems.products.deleteEmpty')"
            @click="pendingDelete = { type: 'product', id: product.id, label: product.name }"
          >
            <Trash2Icon class="size-4" />
          </Button>
        </div>

        <!-- Expandable details: saved aliases + receipt items -->
        <div
          v-if="expandedProductId === product.id"
          class="border-border/70 bg-muted/30 mt-3 space-y-3 rounded-lg border p-3"
        >
          <div v-if="isDetailsLoading" class="text-muted-foreground flex items-center gap-2 py-2 text-xs">
            <LoaderCircleIcon class="size-3.5 animate-spin" />
            {{ $t('analytics.receiptItems.products.loading') }}
          </div>
          <template v-else-if="expandedDetails">
            <!-- Aliases -->
            <div class="space-y-1.5">
              <div class="text-muted-foreground text-[11px] font-semibold tracking-wide uppercase">
                {{ $t('analytics.receiptItems.products.aliases') }}
              </div>
              <div v-if="expandedDetails.aliases.length" class="flex flex-wrap gap-1.5">
                <StatusBadge v-for="alias in expandedDetails.aliases" :key="alias.id" variant="info" class="gap-1.5">
                  <span>
                    {{ alias.rawName }}
                    <span v-if="alias.payeeName" class="opacity-70">· {{ alias.payeeName }}</span>
                    <span v-if="alias.defaultPackageSize && alias.defaultPackageUnit" class="font-semibold opacity-90">
                      · {{ alias.defaultPackageSize }}{{ alias.defaultPackageUnit }}
                    </span>
                  </span>
                  <button
                    type="button"
                    class="hover:text-destructive inline-flex cursor-pointer items-center rounded-full p-0.5 transition-colors"
                    :title="$t('analytics.receiptItems.products.deleteAlias')"
                    @click.stop="pendingDelete = { type: 'alias', id: alias.id, label: alias.rawName }"
                  >
                    <XIcon class="size-3" />
                  </button>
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
                <div v-for="item in expandedDetails.items" :key="item.id" class="py-2">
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
                        <SelectItem :value="NEW_GROUP_SENTINEL">{{
                          $t('analytics.receiptItems.products.newGroupOption')
                        }}</SelectItem>
                        <SelectItem v-for="p in allProducts ?? []" :key="p.id" :value="p.id">
                          {{ p.name }}
                        </SelectItem>
                      </SelectContent>
                    </Select>
                    <input
                      v-if="editingItemProductId === NEW_GROUP_SENTINEL"
                      v-model="editingItemNewProductName"
                      type="text"
                      :placeholder="$t('analytics.receiptItems.products.newGroupPlaceholder')"
                      class="border-input bg-input-background h-8 w-44 rounded-md border px-2 text-xs"
                    />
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
                        <span v-if="item.brand"> · {{ item.brand }}</span>
                      </div>
                      <div
                        v-if="needsQuickPack(item, product.defaultUnit, expandedDetails.aliases)"
                        class="mt-1.5 flex flex-wrap items-center gap-1"
                      >
                        <button
                          v-for="preset in quickPacksForProduct(product.defaultUnit)"
                          :key="preset.label"
                          type="button"
                          :disabled="isSavingItem"
                          class="border-border bg-background text-muted-foreground hover:border-primary/50 hover:bg-primary/10 hover:text-foreground rounded border px-1.5 py-0.5 text-[10px] font-medium tabular-nums transition-colors disabled:opacity-50"
                          @click="handleQuickSetPackageSize({ item, size: preset.size, unit: preset.unit })"
                        >
                          {{ preset.label }}
                        </button>
                      </div>
                    </div>
                    <div class="flex items-center gap-2">
                      <div class="shrink-0 text-right tabular-nums">
                        <div class="font-semibold">
                          {{ formatMoney({ value: item.totalPrice, currencyCode: item.currencyCode }) }}
                        </div>
                        <div class="text-muted-foreground">{{ item.quantity }} {{ formatProductUnit(item.unit, $t) }}</div>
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
                {{ $t('analytics.receiptItems.products.noItems') }}
              </p>
            </div>
          </template>
        </div>
      </div>
    </div>

    <p v-else class="text-muted-foreground py-8 text-center text-sm">
      {{ $t('analytics.receiptItems.products.empty') }}
    </p>

    <OpenTransactionModal ref="openTransactionModalRef" />

    <ResponsiveAlertDialog
      :open="pendingDelete !== null"
      confirm-variant="destructive"
      :confirm-label="$t('common.actions.delete')"
      @update:open="if (!$event) pendingDelete = null;"
      @confirm="confirmPendingDelete"
    >
      <template #title>
        {{
          pendingDelete?.type === 'product'
            ? $t('analytics.receiptItems.products.deleteEmpty')
            : $t('analytics.receiptItems.products.deleteAlias')
        }}
      </template>
      <template #description>
        {{ pendingDelete?.label }}
      </template>
    </ResponsiveAlertDialog>
  </div>
</template>
