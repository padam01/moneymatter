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
import { formatProductUnit, normalizeDisplayUnitKey } from '@/components/receipt-items/format-unit';
import { useUserSettings } from '@/composable/data-queries/user-settings';
import { type BaseProductUnit, BASE_PRODUCT_UNITS, type ProductSummary, type SaveReceiptItemInput } from '@bt/shared/types';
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

const QUICK_UNITS = ['pcs', 'kg', 'dkg', 'g', 'l', 'dl', 'ml'] as const;
const PACKAGE_UNITS = ['g', 'dkg', 'kg', 'ml', 'dl', 'l'] as const;
const QUICK_PACK_PRESETS: Array<{ label: string; size: number; unit: string }> = [
  { label: '80g', size: 80, unit: 'g' },
  { label: '90g', size: 90, unit: 'g' },
  { label: '100g', size: 100, unit: 'g' },
  { label: '150g', size: 150, unit: 'g' },
  { label: '200g', size: 200, unit: 'g' },
  { label: '330g', size: 330, unit: 'g' },
  { label: '450g', size: 450, unit: 'g' },
  { label: '500g', size: 500, unit: 'g' },
  { label: '1l', size: 1, unit: 'l' },
  { label: '1.5l', size: 1.5, unit: 'l' },
];

const UNIT_FACTORS: Record<string, { baseUnit: BaseProductUnit; factor: number }> = {
  kg: { baseUnit: 'kg', factor: 1 },
  dkg: { baseUnit: 'kg', factor: 0.01 },
  dag: { baseUnit: 'kg', factor: 0.01 },
  g: { baseUnit: 'kg', factor: 0.001 },
  gr: { baseUnit: 'kg', factor: 0.001 },
  mg: { baseUnit: 'kg', factor: 0.000001 },
  lb: { baseUnit: 'kg', factor: 0.45359237 },
  lbs: { baseUnit: 'kg', factor: 0.45359237 },
  oz: { baseUnit: 'kg', factor: 0.02834952 },
  l: { baseUnit: 'l', factor: 1 },
  lt: { baseUnit: 'l', factor: 1 },
  ltr: { baseUnit: 'l', factor: 1 },
  dl: { baseUnit: 'l', factor: 0.1 },
  cl: { baseUnit: 'l', factor: 0.01 },
  ml: { baseUnit: 'l', factor: 0.001 },
  db: { baseUnit: 'pcs', factor: 1 },
  pcs: { baseUnit: 'pcs', factor: 1 },
  pc: { baseUnit: 'pcs', factor: 1 },
  cs: { baseUnit: 'pcs', factor: 1 },
  csomag: { baseUnit: 'pcs', factor: 1 },
  pack: { baseUnit: 'pcs', factor: 1 },
  box: { baseUnit: 'pcs', factor: 1 },
  bag: { baseUnit: 'pcs', factor: 1 },
  can: { baseUnit: 'pcs', factor: 1 },
  bottle: { baseUnit: 'pcs', factor: 1 },
};

const PACKAGE_SIZE_REGEX =
  /(?:^|[\s(/,;-])(?:(\d+)\s*[x×]\s*)?(\d+(?:[.,]\d+)?)\s*(kg|dkg|dag|g|gr|l|lt|dl|cl|ml)(?=$|[\s)/,;.-])/i;

function parsePackageFromName(rawName: string): { size: number; unit: string } | null {
  const match = rawName.match(PACKAGE_SIZE_REGEX);
  if (!match) return null;
  const mult = match[1] ? Number(match[1]) : 1;
  const size = Number((match[2] ?? '').replace(',', '.'));
  const rawUnit = (match[3] ?? '').toLowerCase();
  if (!Number.isFinite(mult) || mult <= 0 || !Number.isFinite(size) || size <= 0) return null;
  const normalizedUnit = rawUnit === 'gr' ? 'g' : rawUnit === 'dag' ? 'dkg' : rawUnit === 'lt' ? 'l' : rawUnit;
  return { size: Number((mult * size).toFixed(4)), unit: normalizedUnit };
}

function isCountUnit(unit: string): boolean {
  const cleaned = unit.trim().toLowerCase();
  if (!cleaned) return true;
  return UNIT_FACTORS[cleaned]?.baseUnit === 'pcs';
}

const props = defineProps<{
  transactionId: string;
  disabled?: boolean;
}>();

const emit = defineEmits<{
  synced: [];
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
  packageSize: number | null;
  packageUnit: string;
  normalizedQuantity: number | null;
  unitPrice: number;
  totalPrice: number;
  originalTotalPrice: number | null;
  discountAmount: number | null;
  showDetails: boolean;
  matchSource?: 'alias' | 'product' | 'new';
  packageManuallyEdited?: boolean;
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

const productById = computed(() => new Map<string, ProductSummary>((products.value ?? []).map((p) => [p.id, p])));

const computeItemPreview = (
  item: EditableItem,
): { normalizedQty: number; unit: BaseProductUnit; unitPrice: number } | null => {
  const qty = Number(item.quantity);
  const total = Number(item.totalPrice);
  if (!Number.isFinite(qty) || qty <= 0 || !Number.isFinite(total) || total <= 0) return null;

  const pkgSize = Number(item.packageSize);
  const pkgUnitKey = item.packageUnit.trim().toLowerCase();
  const lineConv = UNIT_FACTORS[item.unit.trim().toLowerCase()];
  const pkgConv = UNIT_FACTORS[pkgUnitKey];

  if (
    Number.isFinite(pkgSize) &&
    pkgSize > 0 &&
    pkgConv &&
    pkgConv.baseUnit !== 'pcs' &&
    (!lineConv || lineConv.baseUnit === 'pcs')
  ) {
    const normalizedQty = qty * pkgSize * pkgConv.factor;
    return {
      normalizedQty: Number(normalizedQty.toFixed(4)),
      unit: pkgConv.baseUnit,
      unitPrice: total / normalizedQty,
    };
  }

  if (lineConv) {
    const normalizedQty = qty * lineConv.factor;
    return {
      normalizedQty: Number(normalizedQty.toFixed(4)),
      unit: lineConv.baseUnit,
      unitPrice: total / normalizedQty,
    };
  }

  if (item.normalizedQuantity && item.normalizedQuantity > 0) {
    const prodUnit =
      item.productId !== NEW_GROUP_SENTINEL
        ? (productById.value.get(item.productId)?.defaultUnit as BaseProductUnit | null)
        : item.defaultUnit !== NONE_SENTINEL
          ? (item.defaultUnit as BaseProductUnit)
          : null;
    if (prodUnit && BASE_PRODUCT_UNITS.includes(prodUnit)) {
      return {
        normalizedQty: item.normalizedQuantity,
        unit: prodUnit,
        unitPrice: total / item.normalizedQuantity,
      };
    }
  }

  return null;
};

const formatPreviewPrice = (price: number): string =>
  new Intl.NumberFormat(undefined, { maximumFractionDigits: price >= 100 ? 0 : 2 }).format(price);

const handleRawNameBlur = (item: EditableItem) => {
  if (!item.packageSize && isCountUnit(item.unit)) {
    const parsed = parsePackageFromName(item.rawName);
    if (parsed) {
      item.packageSize = parsed.size;
      item.packageUnit = parsed.unit;
    }
  }
};

const handleQuickUnitChange = (item: EditableItem, nextUnit: string) => {
  item.packageManuallyEdited = true;
  item.unit = nextUnit;
  if (!isCountUnit(nextUnit)) {
    item.packageSize = null;
  }
};

const applyQuickPackPreset = (item: EditableItem, preset: { size: number; unit: string }) => {
  item.packageManuallyEdited = true;
  item.packageSize = preset.size;
  item.packageUnit = preset.unit;
};

const deriveSavedPackage = (item: {
  unit: string | null;
  productId: string | null;
  normalizedQuantity: number | null;
  normalizedUnit?: string | null;
  quantity: number;
}): { size: number; unit: string } | null => {
  const savedProdUnit = item.productId ? productById.value.get(item.productId)?.defaultUnit : null;
  const effectiveUnit = item.normalizedUnit ?? savedProdUnit;
  const isMassOrVol = effectiveUnit === 'kg' || effectiveUnit === 'l';
  const hasNormalizedMassVol =
    Boolean(item.normalizedQuantity && item.normalizedQuantity > 0) &&
    isCountUnit(item.unit ?? '') &&
    isMassOrVol &&
    (item.normalizedUnit != null || item.normalizedQuantity !== item.quantity);
  if (!hasNormalizedMassVol || item.quantity <= 0) return null;
  return {
    size: Number(((item.normalizedQuantity! / item.quantity) * 1000).toFixed(2)),
    unit: effectiveUnit === 'l' ? 'ml' : 'g',
  };
};

const getSelectedProductDefaultUnit = (item: EditableItem): string | null => {
  if (item.productId === NEW_GROUP_SENTINEL) return null;
  return productById.value.get(item.productId)?.defaultUnit ?? null;
};

watch(
  () => props.transactionId,
  () => {
    selectedAttachmentId.value = '';
  },
);

watch(
  attachments,
  (list) => {
    const first = list?.[0];
    if (!list?.some((att) => att.id === selectedAttachmentId.value)) {
      selectedAttachmentId.value = first?.id ?? '';
    }
  },
  { immediate: true },
);

const hasLoadedSavedIntoDraft = ref(false);

watch([isDialogOpen, savedItems], ([open, items]) => {
  if (!open) {
    hasLoadedSavedIntoDraft.value = false;
    return;
  }
  if (hasLoadedSavedIntoDraft.value) return;
  mismatchWarning.value = null;
  syncTransaction.value = userSettings.value?.receiptItems?.autoSyncTransactionCategories ?? false;
  if (items === undefined) {
    draftItems.value = [];
    return;
  }
  hasLoadedSavedIntoDraft.value = true;
  draftItems.value = items.map((item) => {
    const parsedFromName = isCountUnit(item.unit ?? '') ? parsePackageFromName(item.rawName) : null;
    const savedPkg = deriveSavedPackage(item);
    return {
      key: item.id,
      rawName: item.rawName,
      productId: item.productId ?? NEW_GROUP_SENTINEL,
      newProductName: '',
      defaultUnit: NONE_SENTINEL,
      categoryId: null,
      brand: item.brand ?? '',
      quantity: item.quantity,
      unit: normalizeDisplayUnitKey(item.unit) || 'pcs',
      // Always prefer the saved normalizedQuantity/quantity over regex-parsing rawName (fixes e.g. "3X35G" * 3 -> 105g).
      packageSize: savedPkg?.size ?? parsedFromName?.size ?? null,
      packageUnit: savedPkg?.unit ?? parsedFromName?.unit ?? 'g',
      normalizedQuantity: item.normalizedQuantity,
      unitPrice: item.unitPrice,
      totalPrice: item.totalPrice,
      originalTotalPrice: item.originalTotalPrice,
      discountAmount: item.discountAmount,
      showDetails: Boolean(item.discountAmount || item.originalTotalPrice || item.brand),
      packageManuallyEdited: false,
    };
  });
});

watch(products, () => {
  if (!isDialogOpen.value || !products.value?.length) return;
  const savedById = new Map<string, NonNullable<typeof savedItems.value>[number]>(
    (savedItems.value ?? []).map((s) => [String(s.id), s]),
  );
  for (const draft of draftItems.value) {
    if (draft.packageManuallyEdited) continue;
    const saved = savedById.get(draft.key);
    if (!saved) continue;
    const savedPkg = deriveSavedPackage(saved);
    if (savedPkg) {
      draft.packageSize = savedPkg.size;
      draft.packageUnit = savedPkg.unit;
    }
  }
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
    packageSize: null,
    packageUnit: 'g',
    normalizedQuantity: null,
    unitPrice: 0,
    totalPrice: 0,
    originalTotalPrice: null,
    discountAmount: null,
    showDetails: false,
  });
};

const removeRow = ({ index }: { index: number }) => {
  draftItems.value.splice(index, 1);
};

const handleExtract = async () => {
  if (!selectedAttachmentId.value) return;
  const txIdAtStart = props.transactionId;
  isExtracting.value = true;
  mismatchWarning.value = null;
  try {
    const result = await extractAttachmentReceiptItems({ attachmentId: selectedAttachmentId.value });
    if (props.transactionId !== txIdAtStart || !isDialogOpen.value) return;
    draftItems.value = result.items.map((item, idx) => {
      const parsedFromName = isCountUnit(item.unit ?? '') ? parsePackageFromName(item.rawName) : null;
      const aiOrAliasSize = item.packageSize && item.packageSize > 0 ? item.packageSize : null;
      const aiOrAliasUnit = aiOrAliasSize ? (item.packageUnit ?? 'g') : null;
      return {
        key: `ai-${Date.now()}-${idx}`,
        rawName: item.rawName,
        productId: item.suggestedProductId ?? NEW_GROUP_SENTINEL,
        newProductName: item.suggestedProductId ? '' : item.suggestedProductName,
        defaultUnit: item.normalizedUnit ?? NONE_SENTINEL,
        categoryId: item.suggestedCategoryId ?? null,
        brand: item.brand ?? '',
        quantity: item.quantity,
        unit: normalizeDisplayUnitKey(item.unit) || 'pcs',
        packageSize: aiOrAliasSize ?? parsedFromName?.size ?? null,
        packageUnit: aiOrAliasUnit ?? parsedFromName?.unit ?? 'g',
        normalizedQuantity: item.normalizedQuantity,
        unitPrice: item.unitPrice,
        totalPrice: item.totalPrice,
        originalTotalPrice: item.originalTotalPrice,
        discountAmount: item.discountAmount,
        showDetails: Boolean(item.discountAmount || item.originalTotalPrice),
        matchSource: item.matchSource,
      };
    });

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
  const nonEmptyItems = draftItems.value.filter((item) => item.rawName.trim().length > 0);
  const hasInvalidValues = nonEmptyItems.some((item) => {
    const qty = Number(item.quantity);
    const total = Number(item.totalPrice);
    return !Number.isFinite(qty) || qty <= 0 || !Number.isFinite(total) || total < 0;
  });
  if (hasInvalidValues) {
    addErrorNotification(t('dialogs.manageTransaction.form.receiptItems.notifications.saveFailed'));
    return;
  }

  const payload: SaveReceiptItemInput[] = nonEmptyItems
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

      const hasPackage =
        item.packageSize !== null &&
        Number.isFinite(Number(item.packageSize)) &&
        Number(item.packageSize) > 0 &&
        Boolean(item.packageUnit.trim());
      const preview = computeItemPreview(item);

      return {
        rawName: item.rawName.trim(),
        productId: resolvedProductId,
        newProductName: resolvedProductId ? null : item.newProductName.trim() || item.rawName.trim(),
        defaultUnit: resolvedDefaultUnit ?? preview?.unit ?? null,
        categoryId: item.categoryId,
        brand: item.brand.trim() || null,
        quantity: qty,
        unit: item.unit.trim() || null,
        packageSize: hasPackage && isCountUnit(item.unit) ? Number(item.packageSize) : null,
        packageUnit: hasPackage && isCountUnit(item.unit) ? item.packageUnit.trim() : null,
        normalizedQuantity: preview?.normalizedQty ?? null,
        unitPrice: qty > 0 ? Number((paidTotal / qty).toFixed(4)) : paidTotal,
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
    if (syncTransaction.value) {
      emit('synced');
    }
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
          <!-- Row 1: Name + total price + live unit-price preview + details toggle + delete -->
          <div class="flex flex-wrap items-center gap-2 sm:flex-nowrap">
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
              class="border-input bg-input-background focus:border-ring focus:ring-ring/25 h-9 min-w-[160px] flex-1 rounded-md border px-2.5 text-sm font-medium focus:ring-[3px] focus:outline-hidden"
              @blur="handleRawNameBlur(item)"
            />
            <input
              v-model.number="item.totalPrice"
              type="number"
              step="any"
              min="0"
              :placeholder="$t('dialogs.manageTransaction.form.receiptItems.placeholders.totalPrice')"
              class="border-input bg-input-background focus:border-ring focus:ring-ring/25 h-9 w-28 shrink-0 [appearance:textfield] rounded-md border px-2.5 text-right text-sm font-semibold tabular-nums focus:ring-[3px] focus:outline-hidden [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
            />
            <span
              v-if="computeItemPreview(item)"
              class="bg-muted text-muted-foreground hidden shrink-0 rounded-md px-2 py-1 text-[11px] font-medium tabular-nums sm:inline-block"
              :title="$t('dialogs.manageTransaction.form.receiptItems.unitPricePreviewHint')"
            >
              ≈ {{ formatPreviewPrice(computeItemPreview(item)!.unitPrice) }}/{{ formatProductUnit(computeItemPreview(item)!.unit, $t) }}
            </span>
            <Button
              type="button"
              :variant="item.showDetails ? 'secondary' : 'ghost'"
              size="icon-sm"
              class="shrink-0"
              :title="$t('dialogs.manageTransaction.form.receiptItems.placeholders.moreDetailsToggle')"
              @click="item.showDetails = !item.showDetails"
            >
              <PercentIcon class="size-3.5" />
            </Button>
            <Button type="button" variant="ghost" size="icon-sm" class="shrink-0" @click="removeRow({ index })">
              <Trash2Icon class="text-muted-foreground size-4" />
            </Button>
          </div>

          <!-- Row 2: Product group + quick qty / unit / optional pack size -->
          <div class="grid grid-cols-1 gap-2 @md:grid-cols-12">
            <div class="flex min-w-0 items-center gap-1.5 @md:col-span-6">
              <Select v-model="item.productId">
                <SelectTrigger size="sm" :class="item.productId === NEW_GROUP_SENTINEL ? 'w-36 shrink-0' : 'min-w-0 flex-1'">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem :value="NEW_GROUP_SENTINEL">
                    {{ $t('dialogs.manageTransaction.form.receiptItems.newGroupOption') }}
                  </SelectItem>
                  <SelectItem v-for="product in products ?? []" :key="product.id" :value="product.id">
                    {{ product.name }}{{ product.defaultUnit ? ` (${formatProductUnit(product.defaultUnit, $t)})` : '' }}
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
              <StatusBadge v-else-if="getSelectedProductDefaultUnit(item)" variant="neutral" class="shrink-0">
                {{ formatProductUnit(getSelectedProductDefaultUnit(item), $t) }}
              </StatusBadge>
            </div>

            <div class="flex flex-wrap items-center gap-1.5 @md:col-span-6 @md:justify-end">
              <input
                v-model.number="item.quantity"
                type="number"
                step="any"
                min="0"
                :aria-label="$t('dialogs.manageTransaction.form.receiptItems.placeholders.quantity')"
                :placeholder="$t('dialogs.manageTransaction.form.receiptItems.placeholders.quantity')"
                class="border-input bg-input-background focus:border-ring focus:ring-ring/25 h-9 w-20 [appearance:textfield] rounded-md border px-2 text-right text-sm tabular-nums focus:ring-[3px] focus:outline-hidden [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
              />
                <select
                  :value="QUICK_UNITS.includes(item.unit as (typeof QUICK_UNITS)[number]) ? item.unit : 'custom'"
                  class="border-input bg-input-background focus:border-ring focus:ring-ring/25 h-9 rounded-md border px-2 text-sm dark:[color-scheme:dark] focus:ring-[3px] focus:outline-hidden"
                  @change="handleQuickUnitChange(item, ($event.target as HTMLSelectElement).value === 'custom' ? '' : ($event.target as HTMLSelectElement).value)"
                >
                <option v-for="u in QUICK_UNITS" :key="u" :value="u">{{ formatProductUnit(u, $t) }}</option>
                <option value="custom">{{ $t('dialogs.manageTransaction.form.receiptItems.customUnit') }}</option>
              </select>
              <input
                v-if="!QUICK_UNITS.includes(item.unit as (typeof QUICK_UNITS)[number])"
                v-model="item.unit"
                type="text"
                :placeholder="$t('dialogs.manageTransaction.form.receiptItems.placeholders.unit')"
                class="border-input bg-input-background focus:border-ring focus:ring-ring/25 h-9 w-20 rounded-md border px-2 text-sm focus:ring-[3px] focus:outline-hidden"
              />
              <template v-if="isCountUnit(item.unit)">
                <span class="text-muted-foreground text-xs">×</span>
                <input
                  v-model.number="item.packageSize"
                  type="number"
                  step="any"
                  min="0"
                  :placeholder="$t('dialogs.manageTransaction.form.receiptItems.placeholders.packSize')"
                  class="border-input bg-input-background focus:border-ring focus:ring-ring/25 h-9 w-20 [appearance:textfield] rounded-md border px-2 text-right text-sm tabular-nums focus:ring-[3px] focus:outline-hidden [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                  @input="item.packageManuallyEdited = true"
                />
                <select
                  v-model="item.packageUnit"
                  class="border-input bg-input-background focus:border-ring focus:ring-ring/25 h-9 rounded-md border px-2 text-sm dark:[color-scheme:dark] focus:ring-[3px] focus:outline-hidden"
                  @change="item.packageManuallyEdited = true"
                >
                  <option v-for="pu in PACKAGE_UNITS" :key="pu" :value="pu">{{ pu }}</option>
                </select>
              </template>
            </div>
          </div>

          <!-- 1-click quick pack size chips when item is counted by pcs/db without a size yet -->
          <div
            v-if="isCountUnit(item.unit) && !item.packageSize"
            class="flex flex-wrap items-center gap-1 pt-0.5"
          >
            <button
              v-for="preset in QUICK_PACK_PRESETS"
              :key="preset.label"
              type="button"
              class="border-border bg-muted/40 text-muted-foreground hover:border-primary/50 hover:bg-primary/10 hover:text-foreground rounded-md border px-1.5 py-0.5 text-[10px] font-medium tabular-nums transition-colors"
              @click="applyQuickPackPreset(item, preset)"
            >
              {{ preset.label }}
            </button>
          </div>

          <!-- Collapsible Row 3: Brand, discount, original shelf price, and base-unit override for new groups -->
          <div v-if="item.showDetails" class="border-border/50 grid grid-cols-2 gap-2.5 border-t pt-2.5 @sm:grid-cols-4">
            <div class="grid gap-1">
              <span class="text-muted-foreground text-[11px] font-medium">
                {{ $t('dialogs.manageTransaction.form.receiptItems.placeholders.brand') }}
              </span>
              <input
                v-model="item.brand"
                type="text"
                list="receipt-known-brands"
                :placeholder="$t('dialogs.manageTransaction.form.receiptItems.placeholders.brand')"
                class="border-input bg-input-background focus:border-ring focus:ring-ring/25 h-8 w-full rounded-md border px-2 text-xs focus:ring-[3px] focus:outline-hidden"
              />
            </div>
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
            <div v-if="item.productId === NEW_GROUP_SENTINEL" class="grid gap-1">
              <span class="text-muted-foreground text-[11px] font-medium">
                {{ $t('dialogs.manageTransaction.form.receiptItems.placeholders.baseUnit') }}
              </span>
              <Select v-model="item.defaultUnit">
                <SelectTrigger size="sm" class="h-8 w-full px-2 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem :value="NONE_SENTINEL">-</SelectItem>
                  <SelectItem v-for="u in BASE_PRODUCT_UNITS" :key="u" :value="u">{{ formatProductUnit(u, $t) }}</SelectItem>
                </SelectContent>
              </Select>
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
