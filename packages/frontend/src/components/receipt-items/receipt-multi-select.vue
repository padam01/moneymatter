<script lang="ts" setup>
import MultiSelectField from '@/components/fields/multi-select-field.vue';
import MultiSelectItem from '@/components/fields/multi-select-item.vue';
import { Checkbox } from '@/components/lib/ui/checkbox';
import type { ControlSize } from '@/components/lib/ui/control-size';
import { ScrollArea } from '@/components/lib/ui/scroll-area';
import { ListboxContent } from 'reka-ui';
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';

export interface ReceiptMultiSelectOption {
  value: string;
  label: string;
  count?: number;
  color?: string | null;
}

const props = withDefaults(
  defineProps<{
    modelValue: string[];
    options: ReceiptMultiSelectOption[];
    fieldLabel?: string;
    allLabel: string;
    searchPlaceholder: string;
    emptyLabel: string;
    size?: ControlSize;
    defaultOpen?: boolean;
  }>(),
  {
    fieldLabel: undefined,
    size: 'sm',
    defaultOpen: false,
  },
);

const emit = defineEmits<{
  'update:modelValue': [value: string[]];
}>();

const { t } = useI18n();
const isOpen = ref(props.defaultOpen);
const searchQuery = ref('');

const selectedSet = computed(() => new Set(props.modelValue));
const isActive = computed(() => props.modelValue.length > 0);

const selectedLabel = computed(() => {
  if (props.modelValue.length === 1) {
    const single = props.options.find((opt) => opt.value === props.modelValue[0]);
    return single?.label ?? t('analytics.receiptItems.filters.selectedMany', { count: 1 });
  }
  return t('analytics.receiptItems.filters.selectedMany', { count: props.modelValue.length });
});

const normalizedSearch = computed(() => searchQuery.value.trim().toLowerCase());

const filteredOptions = computed(() => {
  if (!normalizedSearch.value) return props.options;
  return props.options.filter((opt) => opt.label.toLowerCase().includes(normalizedSearch.value));
});

const toggleValue = ({ value }: { value: string }) => {
  const next = new Set(props.modelValue);
  if (next.has(value)) next.delete(value);
  else next.add(value);
  emit('update:modelValue', [...next]);
};

const clearSelection = () => emit('update:modelValue', []);
</script>

<template>
  <MultiSelectField
    v-model:open="isOpen"
    v-model:search-term="searchQuery"
    :field-label="fieldLabel"
    :active="isActive"
    :label="allLabel"
    :selected-label="selectedLabel"
    :search-placeholder="searchPlaceholder"
    :selected="modelValue"
    :size="size"
    @clear="clearSelection"
  >
    <ScrollArea class="max-h-72" viewport-class="max-h-72">
      <ListboxContent class="p-2">
        <div v-if="!filteredOptions.length" class="text-muted-foreground py-4 text-center text-sm">
          {{ emptyLabel }}
        </div>

        <MultiSelectItem
          v-for="opt in filteredOptions"
          :key="opt.value"
          :value="opt.value"
          class="gap-2.5 px-2 py-1.5"
          @toggle="toggleValue({ value: opt.value })"
        >
          <Checkbox :model-value="selectedSet.has(opt.value)" class="pointer-events-none" tabindex="-1" />
          <span v-if="opt.color" class="size-2.5 shrink-0 rounded-full" :style="{ backgroundColor: opt.color }" />
          <span class="min-w-0 flex-1 truncate text-sm">{{ opt.label }}</span>
          <span v-if="opt.count !== undefined" class="text-muted-foreground shrink-0 text-xs tabular-nums">
            ({{ opt.count }})
          </span>
        </MultiSelectItem>
      </ListboxContent>
    </ScrollArea>
  </MultiSelectField>
</template>
