<script setup lang="ts">
import { Switch } from '@/components/lib/ui/switch';
import { useFormatCurrency } from '@/composable/formatters';
import { useWorkHours } from '@/composable/use-work-hours';
import { cn } from '@/lib/utils';
import { ClockIcon } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

const { t } = useI18n();
const { settings, effectiveHourlyRate, formatWorkHours } = useWorkHours();
const { formatBaseCurrency } = useFormatCurrency();

const previewAmount = computed(() => Math.max(1000, Math.round(effectiveHourlyRate.value * 10) || 35000));
const previewText = computed(() =>
  formatWorkHours(previewAmount.value, { ignoreEnabled: true, ignoreThreshold: true, includeDays: true }),
);
</script>

<template>
  <div class="space-y-4 p-4">
    <div class="flex items-center justify-between gap-4">
      <div class="min-w-0">
        <div class="flex items-center gap-2 text-sm font-medium">
          <ClockIcon class="text-muted-foreground size-4 shrink-0" />
          <span>{{ t('settings.general.workHours.enableLabel') }}</span>
        </div>
        <p class="text-muted-foreground mt-0.5 text-xs">
          {{ t('settings.general.workHours.enableDescription') }}
        </p>
      </div>
      <Switch :model-value="settings.enabled" @update:model-value="settings.enabled = $event" />
    </div>

    <div class="border-border/60 space-y-4 border-t pt-4">
      <!-- Calculation mode -->
      <div class="space-y-1.5">
        <div class="text-xs font-medium">{{ t('settings.general.workHours.modeLabel') }}</div>
        <div class="bg-muted/60 inline-flex rounded-lg p-1">
          <button
            v-for="mode in (['hourly', 'monthly'] as const)"
            :key="mode"
            type="button"
            :class="
              cn(
                'rounded-md px-3 py-1 text-xs font-medium transition-colors',
                settings.mode === mode
                  ? 'bg-background text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground',
              )
            "
            @click="settings.mode = mode"
          >
            {{ t(`settings.general.workHours.modes.${mode}`) }}
          </button>
        </div>
      </div>

      <!-- Rate inputs -->
      <div v-if="settings.mode === 'hourly'" class="grid gap-3 sm:grid-cols-2">
        <label class="flex flex-col gap-1 text-xs font-medium">
          <span>{{ t('settings.general.workHours.hourlyRateLabel') }}</span>
          <input
            v-model.number="settings.hourlyRate"
            type="number"
            min="1"
            step="100"
            class="border-input bg-background text-foreground h-9 rounded-md border px-2.5 text-sm font-normal focus:ring-primary focus:ring-1 focus:outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
          />
        </label>
        <label class="flex flex-col gap-1 text-xs font-medium">
          <span>{{ t('settings.general.workHours.hoursPerWorkdayLabel') }}</span>
          <input
            v-model.number="settings.hoursPerWorkday"
            type="number"
            min="1"
            max="24"
            step="0.5"
            class="border-input bg-background text-foreground h-9 rounded-md border px-2.5 text-sm font-normal focus:ring-primary focus:ring-1 focus:outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
          />
        </label>
      </div>

      <div v-else class="grid gap-3 sm:grid-cols-3">
        <label class="flex flex-col gap-1 text-xs font-medium">
          <span>{{ t('settings.general.workHours.monthlyIncomeLabel') }}</span>
          <input
            v-model.number="settings.monthlyIncome"
            type="number"
            min="1"
            step="1000"
            class="border-input bg-background text-foreground h-9 rounded-md border px-2.5 text-sm font-normal focus:ring-primary focus:ring-1 focus:outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
          />
        </label>
        <label class="flex flex-col gap-1 text-xs font-medium">
          <span>{{ t('settings.general.workHours.monthlyHoursLabel') }}</span>
          <input
            v-model.number="settings.monthlyHours"
            type="number"
            min="1"
            step="1"
            class="border-input bg-background text-foreground h-9 rounded-md border px-2.5 text-sm font-normal focus:ring-primary focus:ring-1 focus:outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
          />
        </label>
        <label class="flex flex-col gap-1 text-xs font-medium">
          <span>{{ t('settings.general.workHours.hoursPerWorkdayLabel') }}</span>
          <input
            v-model.number="settings.hoursPerWorkday"
            type="number"
            min="1"
            max="24"
            step="0.5"
            class="border-input bg-background text-foreground h-9 rounded-md border px-2.5 text-sm font-normal focus:ring-primary focus:ring-1 focus:outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
          />
        </label>
      </div>

      <div class="grid gap-3 sm:grid-cols-2">
        <label class="flex flex-col gap-1 text-xs font-medium">
          <span>{{ t('settings.general.workHours.minThresholdLabel') }}</span>
          <input
            v-model.number="settings.minThreshold"
            type="number"
            min="0"
            step="500"
            class="border-input bg-background text-foreground h-9 rounded-md border px-2.5 text-sm font-normal focus:ring-primary focus:ring-1 focus:outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
          />
        </label>
        <label class="flex cursor-pointer items-center gap-2 self-end pb-2 text-xs text-muted-foreground">
          <Switch
            :model-value="settings.showInTransactionList"
            @update:model-value="settings.showInTransactionList = $event"
          />
          <span>{{ t('settings.general.workHours.showInTransactionList') }}</span>
        </label>
      </div>

      <!-- Live preview -->
      <div class="border-border/60 bg-muted/30 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs">
        <span class="text-muted-foreground">
          {{ t('settings.general.workHours.effectiveRate') }}:
          <strong class="text-foreground tabular-nums">{{ formatBaseCurrency(effectiveHourlyRate) }} / h</strong>
        </span>
        <span v-if="previewText" class="text-muted-foreground tabular-nums">
          {{ formatBaseCurrency(previewAmount) }} ≈ <strong class="text-primary">{{ previewText }}</strong>
        </span>
      </div>
    </div>
  </div>
</template>
