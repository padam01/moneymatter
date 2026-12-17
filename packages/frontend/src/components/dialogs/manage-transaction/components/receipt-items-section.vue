<script lang="ts" setup>
import { loadTransactionAttachments } from '@/api/attachments';
import {
  extractAttachmentReceiptItems,
  loadBrands,
  loadProducts,
  loadTransactionReceiptItems,
  saveTransactionReceiptItems,
} from '@/api/receipt-items';
import { VUE_QUERY_CACHE_KEYS, VUE_QUERY_GLOBAL_PREFIXES } from '@/common/const';
import ResponsiveDialog from '@/components/common/responsive-dialog.vue';
import FieldLabel from '@/components/fields/components/field-label.vue';
import { Button } from '@/components/lib/ui/button';
import { Callout } from '@/components/lib/ui/callout';
import { Checkbox } from '@/components/lib/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/lib/ui/select';
import { StatusBadge } from '@/components/lib/ui/status-badge';
import { useNotificationCenter } from '@/components/notification-center';
import { useUserSettings } from '@/composable/data-queries/user-settings';
import { type BaseProductUnit, BASE_PRODUCT_UNITS, type SaveReceiptItemInput } from '@bt/shared/types';
import {
  ChevronRightIcon,
  LoaderCircleIcon,
  PercentIcon,
  PlusIcon,
  ReceiptTextIcon,
  SparklesIcon,
  Trash2Icon,
} from '@lucide/vue';
import { useQuery, useQueryClient } from '@tanstack/vue-query';
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import FormRow from './form-row.vue';

const NEW_GROUP_SENTINEL = '__new__';
const NONE_SENTINEL = '__none__';

const props = defineProps<{
  transactionId: string;
  disabled?: boolean;
}>();

interface EditableItem {
  key: string;
  rawName: string;
  productId: string;
  newProductName: string;
  defaultUnit: BaseProductUnit | typeof NONE_SENTINEL;
  categoryId: string | null;
  brand: string;
  quantity: number;
  unit: string;
  normalizedQuantity: number | null;
  unitPrice: number;
  totalPrice: number;
  originalTotalPrice: number | null;
  discountAmount: number | null;
  showDiscount: boolean;
  matchSource?: 'alias' | 'product' | 'new';
}

const { t } = useI18n();
const { addErrorNotification, addSuccessNotification } = useNotificationCenter();
const queryClient = useQueryClient();
const { data: userSettings } = useUserSettings();

const isDialogOpen = ref(false);
const selectedAttachmentId = ref<string>('');
const draftItems = ref<EditableItem[]>([]);
const isExtracting = ref(false);
const isSaving = ref(false);
const syncTransaction = ref(true);
const mismatchWarning = ref<{ itemsTotal: number; transactionTotal: number } | null>(null);

const itemsQueryKey = computed(() => ['receipt-items', props.transactionId]);

const { data: savedItems } = useQuery({
  queryKey: itemsQueryKey,
  queryFn: () => loadTransactionReceiptItems({ transactionId: props.transactionId }),
});

const { data: attachments } = useQuery({
  queryKey: computed(() => [...VUE_QUERY_CACHE_KEYS.transactionAttachments, props.transactionId]),
  queryFn: () => loadTransactionAttachments({ transactionId: props.transactionId }),
});

const { data: products } = useQuery({
  queryKey: ['receipt-products'],
  queryFn: () => loadProducts(),
  enabled: isDialogOpen,
});

const { data: brands } = useQuery({
  queryKey: ['receipt-brands'],
  queryFn: () => loadBrands(),
  enabled: isDialogOpen,
});

const savedCount = computed(() => savedItems.value?.length ?? 0);
const triggerLabel = computed(() =>
  savedCount.value > 0
    ? t('dialogs.manageTransaction.form.receiptItems.triggerCount', { count: savedCount.value })
    : t('dialogs.manageTransaction.form.receiptItems.triggerEmpty'),
);

const draftSum = computed(() =>
  Number(draftItems.value.reduce((sum, item) => sum + (Number(item.totalPrice) || 0), 0).toFixed(2)),
);

watch(
  attachments,
  (list) => {
    const first = list?.[0];
    if (first && !selectedAttachmentId.value) {
      selectedAttachmentId.value = first.id;
    }
  },
  { immediate: true },
);

watch(isDialogOpen, (open) => {
  if (!open) return;
  mismatchWarning.value = null;
  syncTransaction.value = userSettings.value?.receiptItems?.autoSyncTransactionCategories ?? true;
  draftItems.value = (savedItems.value ?? []).map((item) => ({
    key: item.id,
    rawName: item.rawName,
    productId: item.productId ?? NEW_GROUP_SENTINEL,
    newProductName: '',
    defaultUnit: NONE_SENTINEL,
    categoryId: null,
    brand: item.brand ?? '',
    quantity: item.quantity,
    unit: item.unit ?? '',
    normalizedQuantity: item.normalizedQuantity,
    unitPrice: item.unitPrice,
    totalPrice: item.totalPrice,
    originalTotalPrice: item.originalTotalPrice,
    discountAmount: item.discountAmount,
    showDiscount: Boolean(item.discountAmount || item.originalTotalPrice),
  }));
});

const addEmptyRow = () => {
  draftItems.value.push({
    key: `new-${Date.now()}-${Math.random()}`,
    rawName: '',
    productId: NEW_GROUP_SENTINEL,
    newProductName: '',
    defaultUnit: NONE_SENTINEL,
    categoryId: null,
    brand: '',
    quantity: 1,
    unit: 'pcs',
    normalizedQuantity: null,
    unitPrice: 0,
    totalPrice: 0,
    originalTotalPrice: null,
    discountAmount: null,
    showDiscount: false,
  });
};

const removeRow = ({ index }: { index: number }) => {
  draftItems.value.splice(index, 1);
};

const handleExtract = async () => {
  if (!selectedAttachmentId.value) return;
  isExtracting.value = true;
  mismatchWarning.value = null;
  try {
    const result = await extractAttachmentReceiptItems({ attachmentId: selectedAttachmentId.value });
    draftItems.value = result.items.map((item, idx) => ({
      key: `ai-${Date.now()}-${idx}`,
      rawName: item.rawName,
      productId: item.suggestedProductId ?? NEW_GROUP_SENTINEL,
      newProductName: item.suggestedProductId ? '' : item.suggestedProductName,
      defaultUnit: item.normalizedUnit ?? NONE_SENTINEL,
      categoryId: item.suggestedCategoryId ?? null,
      brand: item.brand ?? '',
      quantity: item.quantity,
      unit: item.unit ?? '',
      normalizedQuantity: item.normalizedQuantity,
      unitPrice: item.unitPrice,
      totalPrice: item.totalPrice,
      originalTotalPrice: item.originalTotalPrice,
      discountAmount: item.discountAmount,
      showDiscount: Boolean(item.discountAmount || item.originalTotalPrice),
      matchSource: item.matchSource,
    }));

    if (result.totalMismatch && result.transactionTotal !== null) {
      mismatchWarning.value = { itemsTotal: result.itemsTotal, transactionTotal: result.transactionTotal };
    }
    addSuccessNotification(
      t('dialogs.manageTransaction.form.receiptItems.notifications.extracted', { count: result.items.length }),
    );
  } catch (error) {
    addErrorNotification(
      error instanceof Error
        ? error.message
        : t('dialogs.manageTransaction.form.receiptItems.notifications.extractFailed'),
    );
  } finally {
    isExtracting.value = false;
  }
};

const handleSave = async () => {
  const payload: SaveReceiptItemInput[] = draftItems.value
    .filter((item) => item.rawName.trim().length > 0)
    .map((item, index) => {
      const resolvedProductId = item.productId && item.productId !== NEW_GROUP_SENTINEL ? item.productId : null;
      const resolvedDefaultUnit =
        item.defaultUnit && item.defaultUnit !== NONE_SENTINEL ? (item.defaultUnit as BaseProductUnit) : null;
      const qty = Number(item.quantity) || 1;
      const paidTotal = Number(item.totalPrice) || 0;
      const discount =
        item.discountAmount !== null && Number.isFinite(Number(item.discountAmount)) && Number(item.discountAmount) > 0
          ? Number(item.discountAmount)
          : null;
      const origTotal =
        item.originalTotalPrice !== null &&
        Number.isFinite(Number(item.originalTotalPrice)) &&
        Number(item.originalTotalPrice) > paidTotal
          ? Number(item.originalTotalPrice)
          : discount !== null
            ? Number((paidTotal + discount).toFixed(4))
            : null;
      const origUnit = origTotal !== null ? Number((origTotal / qty).toFixed(4)) : null;

      return {
        rawName: item.rawName.trim(),
        productId: resolvedProductId,
        newProductName: resolvedProductId ? null : item.newProductName.trim() || item.rawName.trim(),
        defaultUnit: resolvedDefaultUnit,
        categoryId: item.categoryId,
        brand: item.brand.trim() || null,
        quantity: qty,
        unit: item.unit.trim() || null,
        normalizedQuantity: item.normalizedQuantity,
        unitPrice: Number(item.unitPrice) || (qty > 0 ? paidTotal / qty : paidTotal),
        totalPrice: paidTotal,
        originalUnitPrice: origUnit,
        originalTotalPrice: origTotal,
        discountAmount: discount,
        position: index,
      };
    });

  isSaving.value = true;
  try {
    await saveTransactionReceiptItems({
      transactionId: props.transactionId,
      attachmentId: selectedAttachmentId.value || null,
      syncTransaction: syncTransaction.value,
      items: payload,
    });
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: itemsQueryKey.value }),
      queryClient.invalidateQueries({ queryKey: ['receipt-products'] }),
      queryClient.invalidateQueries({ queryKey: ['receipt-brands'] }),
      queryClient.invalidateQueries({ queryKey: ['receipt-analytics'] }),
      queryClient.invalidateQueries({ queryKey: ['receipt-unprocessed-attachments'] }),
      queryClient.invalidateQueries({ queryKey: VUE_QUERY_CACHE_KEYS.transactionAttachments }),
      ...(syncTransaction.value
        ? [queryClient.invalidateQueries({ queryKey: [VUE_QUERY_GLOBAL_PREFIXES.transactionChange] })]
        : []),
    ]);
    addSuccessNotification(t('dialogs.manageTransaction.form.receiptItems.notifications.saved'));
    isDialogOpen.value = false;
  } catch (error) {
    addErrorNotification(
      error instanceof Error
        ? error.message
        : t('dialogs.manageTransaction.form.receiptItems.notifications.saveFailed'),
    );
  } finally {
    isSaving.value = false;
  }
};
</script>

<template>
  <FormRow>
    <FieldLabel :label="$t('dialogs.manageTransaction.form.receiptItems.label')">
      <Button
        type="button"
        variant="outline"
        class="h-10 w-full justify-between px-3 font-normal"
        :disabled="disabled"
        @click="isDialogOpen = true"
      >
        <span class="flex min-w-0 items-center gap-2 truncate">
          <ReceiptTextIcon class="text-muted-foreground size-4 shrink-0" />
          <span class="truncate">{{ triggerLabel }}</span>
        </span>
        <span class="flex shrink-0 items-center gap-2">
          <StatusBadge v-if="savedCount > 0" variant="info">{{ savedCount }}</StatusBadge>
          <ChevronRightIcon class="text-muted-foreground size-4 shrink-0" />
        </span>
      </Button>
    </FieldLabel>
  </FormRow>

  <ResponsiveDialog v-model:open="isDialogOpen" dialog-content-class="sm:max-w-4xl">
    <template #title>{{ $t('dialogs.manageTransaction.form.receiptItems.label') }}</template>

    <div class="@container grid gap-4">
      <!-- AI extraction bar -->
      <div
        v-if="attachments?.length"
        class="border-border bg-muted/30 flex flex-wrap items-center gap-2.5 rounded-xl border p-3"
      >
        <Select v-model="selectedAttachmentId">
          <SelectTrigger size="sm" class="min-w-[200px] flex-1">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem v-for="att in attachments" :key="att.id" :value="att.id">
              {{ att.filename }}
            </SelectItem>
          </SelectContent>
        </Select>

        <Button type="button" size="sm" :disabled="isExtracting || !selectedAttachmentId" @click="handleExtract">
          <LoaderCircleIcon v-if="isExtracting" class="mr-1.5 size-4 animate-spin" />
          <SparklesIcon v-else class="mr-1.5 size-4" />
          {{
            isExtracting
              ? $t('dialogs.manageTransaction.form.receiptItems.extracting')
              : $t('dialogs.manageTransaction.form.receiptItems.extractButton')
          }}
        </Button>
      </div>

      <!-- Total mismatch callout -->
      <Callout v-if="mismatchWarning" variant="warning">
        {{
          $t('dialogs.manageTransaction.form.receiptItems.totalMismatch', {
            itemsTotal: mismatchWarning.itemsTotal,
            transactionTotal: mismatchWarning.transactionTotal,
          })
        }}
      </Callout>

      <!-- Editable line items -->
      <div v-if="draftItems.length" class="max-h-[52vh] space-y-3 overflow-y-auto pr-1">
        <div
          v-for="(item, index) in draftItems"
          :key="item.key"
          class="border-border bg-card/60 space-y-2.5 rounded-xl border p-3 shadow-xs dark:shadow-none"
        >
          <!-- Row 1: Primary item name + total price + discount toggle + delete -->
          <div class="flex items-center gap-2">
            <span
              v-if="item.matchSource"
              class="size-2 shrink-0 rounded-full"
              :class="
                item.matchSource === 'alias'
                  ? 'bg-success-text'
                  : item.matchSource === 'product'
                    ? 'bg-primary'
                    : 'bg-warning-text'
              "
            />
            <input
              v-model="item.rawName"
              type="text"
              :placeholder="$t('dialogs.manageTransaction.form.receiptItems.placeholders.rawName')"
              class="border-input bg-input-background focus:border-ring focus:ring-ring/25 h-9 min-w-0 flex-1 rounded-md border px-2.5 text-sm font-medium focus:ring-[3px] focus:outline-hidden"
            />
            <input
              v-model.number="item.totalPrice"
              type="number"
              step="any"
              min="0"
              :placeholder="$t('dialogs.manageTransaction.form.receiptItems.placeholders.totalPrice')"
              class="border-input bg-input-background focus:border-ring focus:ring-ring/25 h-9 w-28 shrink-0 [appearance:textfield] rounded-md border px-2.5 text-right text-sm font-semibold tabular-nums focus:ring-[3px] focus:outline-hidden [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
            />
            <Button
              type="button"
              :variant="item.showDiscount ? 'secondary' : 'ghost'"
              size="icon-sm"
              class="shrink-0"
              :title="$t('dialogs.manageTransaction.form.receiptItems.placeholders.discountToggle')"
              @click="item.showDiscount = !item.showDiscount"
            >
              <PercentIcon class="size-3.5" />
            </Button>
            <Button type="button" variant="ghost" size="icon-sm" class="shrink-0" @click="removeRow({ index })">
              <Trash2Icon class="text-muted-foreground size-4" />
            </Button>
          </div>

          <!-- Optional discount & original shelf price row -->
          <div v-if="item.showDiscount" class="grid grid-cols-2 gap-2.5 @sm:grid-cols-4">
            <div class="grid gap-1">
              <span class="text-muted-foreground text-[11px] font-medium">
                {{ $t('dialogs.manageTransaction.form.receiptItems.placeholders.originalTotalPrice') }}
              </span>
              <input
                v-model.number="item.originalTotalPrice"
                type="number"
                step="any"
                min="0"
                :placeholder="$t('dialogs.manageTransaction.form.receiptItems.placeholders.originalTotalPrice')"
                class="border-input bg-input-background focus:border-ring focus:ring-ring/25 h-8 w-full [appearance:textfield] rounded-md border px-2 text-right text-xs tabular-nums focus:ring-[3px] focus:outline-hidden [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
              />
            </div>
            <div class="grid gap-1">
              <span class="text-muted-foreground text-[11px] font-medium">
                {{ $t('dialogs.manageTransaction.form.receiptItems.placeholders.discountAmount') }}
              </span>
              <input
                v-model.number="item.discountAmount"
                type="number"
                step="any"
                min="0"
                :placeholder="$t('dialogs.manageTransaction.form.receiptItems.placeholders.discountAmount')"
                class="border-input bg-input-background focus:border-ring focus:ring-ring/25 h-8 w-full [appearance:textfield] rounded-md border px-2 text-right text-xs tabular-nums focus:ring-[3px] focus:outline-hidden [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
              />
            </div>
          </div>

          <!-- Row 2: Product group, brand, qty / unit / base unit -->
          <div class="grid grid-cols-2 gap-2.5 @md:grid-cols-12">
            <div class="col-span-2 grid gap-1 @md:col-span-5">
              <span class="text-muted-foreground text-[11px] font-medium">
                {{ $t('dialogs.manageTransaction.form.receiptItems.placeholders.newProduct') }}
              </span>
              <div class="flex items-center gap-1.5">
                <Select v-model="item.productId">
                  <SelectTrigger size="sm" :class="item.productId === NEW_GROUP_SENTINEL ? 'w-36 shrink-0' : 'w-full'">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem :value="NEW_GROUP_SENTINEL">
                      {{ $t('dialogs.manageTransaction.form.receiptItems.newGroupOption') }}
                    </SelectItem>
                    <SelectItem v-for="product in products ?? []" :key="product.id" :value="product.id">
                      {{ product.name }}
                    </SelectItem>
                  </SelectContent>
                </Select>
                <input
                  v-if="item.productId === NEW_GROUP_SENTINEL"
                  v-model="item.newProductName"
                  type="text"
                  :placeholder="$t('dialogs.manageTransaction.form.receiptItems.placeholders.newProduct')"
                  class="border-input bg-input-background focus:border-ring focus:ring-ring/25 h-9 min-w-0 flex-1 rounded-md border px-2.5 text-sm focus:ring-[3px] focus:outline-hidden"
                />
              </div>
            </div>

            <div class="col-span-2 grid gap-1 @sm:col-span-1 @md:col-span-3">
              <span class="text-muted-foreground text-[11px] font-medium">
                {{ $t('dialogs.manageTransaction.form.receiptItems.placeholders.brand') }}
              </span>
              <input
                v-model="item.brand"
                type="text"
                list="receipt-known-brands"
                :placeholder="$t('dialogs.manageTransaction.form.receiptItems.placeholders.brand')"
                class="border-input bg-input-background focus:border-ring focus:ring-ring/25 h-9 w-full rounded-md border px-2.5 text-sm focus:ring-[3px] focus:outline-hidden"
              />
            </div>

            <div class="col-span-2 grid grid-cols-3 gap-2 @md:col-span-4">
              <div class="grid gap-1">
                <span class="text-muted-foreground truncate text-[11px] font-medium">
                  {{ $t('dialogs.manageTransaction.form.receiptItems.placeholders.quantity') }}
                </span>
                <input
                  v-model.number="item.quantity"
                  type="number"
                  step="any"
                  min="0"
                  :placeholder="$t('dialogs.manageTransaction.form.receiptItems.placeholders.quantity')"
                  class="border-input bg-input-background focus:border-ring focus:ring-ring/25 h-9 w-full [appearance:textfield] rounded-md border px-2 text-sm tabular-nums focus:ring-[3px] focus:outline-hidden [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                />
              </div>

              <div class="grid gap-1">
                <span class="text-muted-foreground truncate text-[11px] font-medium">
                  {{ $t('dialogs.manageTransaction.form.receiptItems.placeholders.unit') }}
                </span>
                <input
                  v-model="item.unit"
                  type="text"
                  :placeholder="$t('dialogs.manageTransaction.form.receiptItems.placeholders.unit')"
                  class="border-input bg-input-background focus:border-ring focus:ring-ring/25 h-9 w-full rounded-md border px-2 text-sm focus:ring-[3px] focus:outline-hidden"
                />
              </div>

              <div class="grid gap-1">
                <span class="text-muted-foreground truncate text-[11px] font-medium">
                  {{ $t('dialogs.manageTransaction.form.receiptItems.placeholders.baseUnit') }}
                </span>
                <Select v-model="item.defaultUnit" :disabled="item.productId !== NEW_GROUP_SENTINEL">
                  <SelectTrigger size="sm" class="w-full px-2">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem :value="NONE_SENTINEL">-</SelectItem>
                    <SelectItem v-for="u in BASE_PRODUCT_UNITS" :key="u" :value="u">{{ u }}</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div v-else class="flex flex-col items-center justify-center gap-2 py-8 text-center">
        <div class="bg-muted text-muted-foreground flex size-10 items-center justify-center rounded-full">
          <ReceiptTextIcon class="size-5" />
        </div>
        <p class="text-muted-foreground max-w-md text-sm">
          {{ $t('dialogs.manageTransaction.form.receiptItems.emptyState') }}
        </p>
      </div>

      <datalist id="receipt-known-brands">
        <option v-for="b in brands ?? []" :key="b.normalizedBrand" :value="b.brand" />
      </datalist>

      <div class="border-border flex flex-wrap items-center justify-between gap-3 border-t pt-3">
        <div class="flex flex-wrap items-center gap-3">
          <Button type="button" variant="outline" size="sm" @click="addEmptyRow">
            <PlusIcon class="mr-1.5 size-4" />
            {{ $t('dialogs.manageTransaction.form.receiptItems.addRow') }}
          </Button>
          <label class="flex cursor-pointer items-center gap-2 text-xs">
            <Checkbox :model-value="syncTransaction" @update:model-value="syncTransaction = Boolean($event)" />
            <span>{{ $t('dialogs.manageTransaction.form.receiptItems.syncCategoriesAndTags') }}</span>
          </label>
        </div>
        <div class="flex items-center gap-3">
          <span class="text-muted-foreground text-sm tabular-nums">
            {{ $t('dialogs.manageTransaction.form.receiptItems.total') }}
            <strong class="text-foreground">{{ draftSum }}</strong>
          </span>
          <Button type="button" size="sm" :disabled="isSaving" @click="handleSave">
            <LoaderCircleIcon v-if="isSaving" class="mr-1.5 size-4 animate-spin" />
            {{ $t('dialogs.manageTransaction.form.receiptItems.save') }}
          </Button>
        </div>
      </div>
    </div>
  </ResponsiveDialog>
</template>
