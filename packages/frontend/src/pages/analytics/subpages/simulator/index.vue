<script setup lang="ts">
import { runSimulator } from '@/api/stats';
import InputField from '@/components/fields/input-field.vue';
import { Button } from '@/components/lib/ui/button';
import { Callout } from '@/components/lib/ui/callout';
import { Card } from '@/components/lib/ui/card';
import { Slider } from '@/components/lib/ui/slider';
import { useFormatCurrency } from '@/composable/formatters';
import { maskAmountText } from '@/js/helpers/formatters';
import type { SimulatorEvent, SimulatorRequest } from '@bt/shared/types';
import { keepPreviousData, useQuery } from '@tanstack/vue-query';
import { refDebounced } from '@vueuse/core';
import { Loader2Icon, PlusIcon, RotateCcwIcon, Trash2Icon, TriangleAlertIcon } from '@lucide/vue';
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute } from 'vue-router';

import SimulatorFanChart from './simulator-fan-chart.vue';

const { formatBaseCurrency } = useFormatCurrency();
const { t } = useI18n();
const route = useRoute();

const metric = ref<'cash' | 'netWorth'>('cash');
const horizonMonths = ref(36);
const safetyBuffer = ref(0);
const annualInflationPct = ref(5);
const annualReturnPct = ref(7);
const annualVolatilityPct = ref(12);
const wantAdjustmentPct = ref(0);
const incomeAdjustmentPct = ref(0);
const events = ref<SimulatorEvent[]>([]);

let lastQuerySig = '';
watch(
  () => [route.query.amount, route.query.name] as const,
  ([rawAmount, rawName]) => {
    const qAmount = Number(rawAmount);
    if (!Number.isFinite(qAmount) || qAmount <= 0) return;
    const sig = `${qAmount}|${String(rawName ?? '')}`;
    if (sig === lastQuerySig) return;
    lastQuerySig = sig;
    const ev: SimulatorEvent = {
      id: `ev-cool-${Date.now()}`,
      name: String(rawName || t('analytics.simulator.events.defaultCoolingOff')).slice(0, 120),
      kind: 'one_time',
      monthOffset: 0,
      amount: -Math.abs(qAmount),
    };
    events.value = [...events.value.filter((e) => !e.id.startsWith('ev-cool-')), ev];
  },
  { immediate: true },
);

const clampNumber = (val: string | number | null | undefined, min: number, max: number, fallback: number, integer = false): number => {
  if (val === null || val === undefined || val === '') return fallback;
  const num = Number(val);
  if (!Number.isFinite(num)) return fallback;
  const clamped = Math.min(max, Math.max(min, num));
  return integer ? Math.round(clamped) : clamped;
};

const MAX_EVENTS = 25;

const payload = computed<SimulatorRequest>(() => ({
  horizonMonths: clampNumber(horizonMonths.value, 6, 60, 36, true),
  simulations: 800,
  safetyBuffer: clampNumber(safetyBuffer.value, -1_000_000_000, 1_000_000_000, 0),
  annualInflationPct: clampNumber(annualInflationPct.value, -20, 100, 5),
  annualReturnPct: clampNumber(annualReturnPct.value, -50, 100, 7),
  annualVolatilityPct: clampNumber(annualVolatilityPct.value, 0, 100, 12),
  wantAdjustmentPct: clampNumber(wantAdjustmentPct.value, -100, 200, 0),
  incomeAdjustmentPct: clampNumber(incomeAdjustmentPct.value, -100, 200, 0),
  events: events.value.slice(0, MAX_EVENTS).map((e) => {
    const name = e.name.trim().slice(0, 120) || t('analytics.simulator.events.defaultName');
    if (e.kind === 'one_time') {
      return {
        ...e,
        name,
        monthOffset: clampNumber(e.monthOffset, 0, 60, 0, true),
        amount: clampNumber(e.amount, -1_000_000_000, 1_000_000_000, 0),
      };
    }
    if (e.kind === 'recurring') {
      return {
        ...e,
        name,
        startMonth: clampNumber(e.startMonth, 1, 60, 1, true),
        endMonth: e.endMonth != null ? clampNumber(e.endMonth, 1, 60, 1, true) : null,
        monthlyAmount: clampNumber(e.monthlyAmount, -100_000_000, 100_000_000, 0),
      };
    }
    if (e.kind === 'loan') {
      const principal = clampNumber(e.principal, 0, 1_000_000_000, 0);
      return {
        ...e,
        name,
        startMonth: clampNumber(e.startMonth, 1, 60, 1, true),
        principal,
        downPayment: clampNumber(e.downPayment, 0, principal, 0),
        annualRatePct: clampNumber(e.annualRatePct, 0, 100, 0),
        termMonths: clampNumber(e.termMonths, 1, 360, 1, true),
      };
    }
    return {
      ...e,
      name,
      startMonth: clampNumber(e.startMonth, 1, 60, 1, true),
      durationMonths: clampNumber(e.durationMonths, 1, 60, 1, true),
      incomeDropPct: clampNumber(e.incomeDropPct, 0, 100, 0),
    };
  }),
}));

// Exclude event names from the reactive key so renaming an event never triggers a re-simulation.
const simulationKey = computed(() =>
  JSON.stringify({
    ...payload.value,
    events: events.value.map(({ name: _name, ...rest }) => rest),
  }),
);
const debouncedKey = refDebounced(simulationKey, 650);

const { data, isPending, isFetching, isError, refetch } = useQuery({
  queryKey: ['stats', 'simulator', debouncedKey],
  queryFn: () => runSimulator(payload.value),
  placeholderData: keepPreviousData,
});

const nextId = () => `ev-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

const scaledAmount = (incomeMultiplier: number, fallback: number): number => {
  const income = data.value?.calibration.avgMonthlyIncome ?? 0;
  if (income <= 0) return fallback;
  const raw = income * incomeMultiplier;
  const magnitude = Math.pow(10, Math.max(0, Math.floor(Math.log10(raw)) - 1));
  return Math.round(raw / magnitude) * magnitude;
};

const addOneTimeEvent = (
  amount = -scaledAmount(1, 500),
  monthOffset = 3,
  name = t('analytics.simulator.events.defaultOneTime'),
) => {
  if (events.value.length >= MAX_EVENTS) return;
  events.value = [
    ...events.value,
    { id: nextId(), name: name.slice(0, 120), kind: 'one_time', monthOffset, amount },
  ];
};

const addLoanEvent = (
  principal = scaledAmount(6, 3000),
  downPayment = scaledAmount(1.2, 600),
  name = t('analytics.simulator.events.defaultLoan'),
) => {
  if (events.value.length >= MAX_EVENTS) return;
  events.value = [
    ...events.value,
    {
      id: nextId(),
      name: name.slice(0, 120),
      kind: 'loan',
      startMonth: 2,
      principal,
      downPayment: Math.min(downPayment, principal),
      annualRatePct: 9.5,
      termMonths: 36,
    },
  ];
};

const addRecurringEvent = () => {
  if (events.value.length >= MAX_EVENTS) return;
  events.value = [
    ...events.value,
    {
      id: nextId(),
      name: t('analytics.simulator.events.defaultRecurring'),
      kind: 'recurring',
      startMonth: 1,
      endMonth: null,
      monthlyAmount: -scaledAmount(0.05, 25),
    },
  ];
};

const addIncomePauseEvent = () => {
  if (events.value.length >= MAX_EVENTS) return;
  events.value = [
    ...events.value,
    {
      id: nextId(),
      name: t('analytics.simulator.events.defaultPause'),
      kind: 'income_pause',
      startMonth: 3,
      durationMonths: 3,
      incomeDropPct: 100,
    },
  ];
};

const removeEvent = (id: string) => {
  events.value = events.value.filter((e) => e.id !== id);
};

const resetAll = () => {
  horizonMonths.value = 36;
  safetyBuffer.value = 0;
  annualInflationPct.value = 5;
  annualReturnPct.value = 7;
  annualVolatilityPct.value = 12;
  wantAdjustmentPct.value = 0;
  incomeAdjustmentPct.value = 0;
  events.value = [];
};

const applyPreset = (preset: 'bigCash' | 'bigLoan' | 'incomePause' | 'cutWants') => {
  resetAll();
  if (preset === 'bigCash') {
    addOneTimeEvent(-scaledAmount(6, 3000), 3, t('analytics.simulator.presets.bigCash'));
  } else if (preset === 'bigLoan') {
    addLoanEvent(scaledAmount(6, 3000), scaledAmount(1.2, 600), t('analytics.simulator.presets.bigLoan'));
  } else if (preset === 'incomePause') {
    addIncomePauseEvent();
  } else if (preset === 'cutWants') {
    wantAdjustmentPct.value = -30;
  }
};

const endingMedian = computed(() => {
  if (!data.value) return 0;
  return metric.value === 'cash'
    ? data.value.summary.endingCashP50
    : data.value.summary.endingNetWorthP50;
});

const endingDelta = computed(() => {
  if (!data.value) return 0;
  return metric.value === 'cash'
    ? data.value.summary.endingCashDeltaVsBaseline
    : data.value.summary.endingNetWorthDeltaVsBaseline;
});
</script>

<template>
  <div class="space-y-5">
    <div v-if="isPending && !data" class="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <div v-for="n in 4" :key="n" class="border-border bg-card rounded-lg border p-4">
        <div class="bg-muted mb-2 h-4 w-24 animate-pulse rounded" />
        <div class="bg-muted h-7 w-32 animate-pulse rounded" />
      </div>
    </div>

    <Callout v-else-if="isError" variant="warning">
      <div class="flex items-center justify-between gap-3">
        <span class="flex items-center gap-2">
          <TriangleAlertIcon class="size-4" />
          {{ $t('analytics.simulator.loadError') }}
        </span>
        <Button size="sm" variant="outline" @click="refetch()">
          {{ $t('common.actions.retry') }}
        </Button>
      </div>
    </Callout>

    <template v-if="data">
      <!-- KPI Summary Cards -->
      <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Card class="p-4">
          <div class="text-muted-foreground text-xs">
            {{ $t('analytics.simulator.kpi.endingMedian', { horizon: data.horizonMonths }) }}
          </div>
          <div class="mt-1 text-xl font-bold">{{ formatBaseCurrency(endingMedian) }}</div>
          <div
            class="mt-0.5 text-xs font-medium"
            :class="endingDelta >= 0 ? 'text-app-income-color' : 'text-app-expense-color'"
          >
            {{ maskAmountText({ text: `${endingDelta >= 0 ? '+' : ''}${formatBaseCurrency(endingDelta)}` }) }}
            {{ $t('analytics.simulator.kpi.vsBaseline') }}
          </div>
        </Card>

        <Card class="p-4">
          <div class="text-muted-foreground text-xs">
            {{ $t('analytics.simulator.kpi.breachRisk') }}
          </div>
          <div
            class="mt-1 text-xl font-bold"
            :class="
              data.summary.breachProbabilityPct > 20
                ? 'text-app-expense-color'
                : data.summary.breachProbabilityPct > 5
                  ? 'text-amber-500'
                  : 'text-app-income-color'
            "
          >
            {{ data.summary.breachProbabilityPct }}%
          </div>
          <div class="text-muted-foreground mt-0.5 text-xs">
            {{
              $t('analytics.simulator.kpi.breachOk', {
                pct: Math.round((100 - data.summary.breachProbabilityPct) * 10) / 10,
              })
            }}
          </div>
        </Card>

        <Card class="p-4">
          <div class="text-muted-foreground text-xs">
            {{ $t('analytics.simulator.kpi.worstMonth') }}
          </div>
          <div class="mt-1 text-xl font-bold">
            {{ formatBaseCurrency(data.summary.lowestCashP10) }}
          </div>
          <div class="text-muted-foreground mt-0.5 text-xs">
            {{ data.summary.worstMonthLabel ?? '—' }}
          </div>
        </Card>

        <Card class="p-4">
          <div class="text-muted-foreground text-xs">
            {{ $t('analytics.simulator.kpi.safeExtraSpend') }}
          </div>
          <div class="text-app-income-color mt-1 text-xl font-bold">
            {{ $t('analytics.simulator.kpi.perMonth', { amount: formatBaseCurrency(data.summary.safeExtraMonthlySpend) }) }}
          </div>
          <div class="text-muted-foreground mt-0.5 text-xs">
            {{ $t('analytics.simulator.kpi.safeExtraHint') }}
          </div>
        </Card>
      </div>

      <!-- Main Chart + Controls Grid -->
      <div class="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div class="space-y-4">
          <Card class="p-4">
            <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div class="bg-muted inline-flex rounded-md p-0.5 text-xs">
                <button
                  type="button"
                  class="rounded px-3 py-1 font-medium transition-colors"
                  :class="metric === 'cash' ? 'bg-background text-foreground shadow-xs' : 'text-muted-foreground'"
                  @click="metric = 'cash'"
                >
                  {{ $t('analytics.simulator.metrics.cash') }}
                </button>
                <button
                  type="button"
                  class="rounded px-3 py-1 font-medium transition-colors"
                  :class="metric === 'netWorth' ? 'bg-background text-foreground shadow-xs' : 'text-muted-foreground'"
                  @click="metric = 'netWorth'"
                >
                  {{ $t('analytics.simulator.metrics.netWorth') }}
                </button>
              </div>

              <Loader2Icon v-if="isFetching" class="text-muted-foreground size-4 animate-spin" />
            </div>

            <SimulatorFanChart
              :series="data.series"
              :metric="metric"
              :safety-buffer="data.safetyBuffer"
            />
          </Card>

          <!-- Calibration Strip -->
          <Card class="p-4">
            <div class="text-muted-foreground mb-2 text-xs font-semibold uppercase">
              {{ $t('analytics.simulator.calibration.title', { months: data.calibration.monthsAnalyzed }) }}
            </div>
            <div class="grid grid-cols-2 gap-3 text-xs sm:grid-cols-3 lg:grid-cols-6">
              <div>
                <div class="text-muted-foreground">{{ $t('analytics.simulator.calibration.cash') }}</div>
                <div class="font-semibold">{{ formatBaseCurrency(data.calibration.startingCash) }}</div>
              </div>
              <div>
                <div class="text-muted-foreground">{{ $t('analytics.simulator.calibration.investments') }}</div>
                <div class="font-semibold">{{ formatBaseCurrency(data.calibration.startingInvestments) }}</div>
              </div>
              <div>
                <div class="text-muted-foreground">{{ $t('analytics.simulator.calibration.income') }}</div>
                <div class="font-semibold">{{ formatBaseCurrency(data.calibration.avgMonthlyIncome) }}</div>
              </div>
              <div>
                <div class="text-muted-foreground">{{ $t('analytics.simulator.calibration.need') }}</div>
                <div class="font-semibold">{{ formatBaseCurrency(data.calibration.avgMonthlyNeedExpense) }}</div>
              </div>
              <div>
                <div class="text-muted-foreground">{{ $t('analytics.simulator.calibration.want') }}</div>
                <div class="font-semibold">{{ formatBaseCurrency(data.calibration.avgMonthlyWantExpense) }}</div>
              </div>
              <div>
                <div class="text-muted-foreground">{{ $t('analytics.simulator.calibration.other') }}</div>
                <div class="font-semibold">{{ formatBaseCurrency(data.calibration.avgMonthlyOtherExpense) }}</div>
              </div>
            </div>
          </Card>
        </div>

        <!-- Right Controls Sidebar -->
        <div class="space-y-4">
          <Card class="space-y-3 p-4">
            <div class="flex items-center justify-between">
              <h3 class="text-sm font-semibold">{{ $t('analytics.simulator.presets.title') }}</h3>
              <Button size="sm" variant="ghost" @click="resetAll">
                <RotateCcwIcon class="mr-1 size-3.5" />
                {{ $t('analytics.simulator.presets.reset') }}
              </Button>
            </div>
            <div class="flex flex-wrap gap-1.5">
              <Button size="sm" variant="outline" @click="applyPreset('bigCash')">
                {{ $t('analytics.simulator.presets.bigCash') }}
              </Button>
              <Button size="sm" variant="outline" @click="applyPreset('bigLoan')">
                {{ $t('analytics.simulator.presets.bigLoan') }}
              </Button>
              <Button size="sm" variant="outline" @click="applyPreset('incomePause')">
                {{ $t('analytics.simulator.presets.incomePause') }}
              </Button>
              <Button size="sm" variant="outline" @click="applyPreset('cutWants')">
                {{ $t('analytics.simulator.presets.cutWants') }}
              </Button>
            </div>
          </Card>

          <Card class="space-y-3 p-4">
            <h3 class="text-sm font-semibold">{{ $t('analytics.simulator.controls.title') }}</h3>

            <div class="space-y-2">
              <div class="flex justify-between text-xs">
                <span class="text-muted-foreground">{{ $t('analytics.simulator.controls.horizon') }}</span>
                <span class="font-semibold">{{ horizonMonths }}</span>
              </div>
              <Slider
                :model-value="horizonMonths"
                :min="12"
                :max="60"
                :step="6"
                @update:model-value="horizonMonths = $event"
              />
            </div>

            <InputField
              :model-value="safetyBuffer"
              type="number"
              size="sm"
              :label="$t('analytics.simulator.controls.safetyBuffer')"
              @update:model-value="safetyBuffer = clampNumber($event, -1_000_000_000, 1_000_000_000, 0)"
            />

            <div class="grid grid-cols-2 gap-2.5">
              <InputField
                :model-value="wantAdjustmentPct"
                type="number"
                size="sm"
                :label="$t('analytics.simulator.controls.wantAdjust')"
                @update:model-value="wantAdjustmentPct = clampNumber($event, -100, 200, 0)"
              />
              <InputField
                :model-value="incomeAdjustmentPct"
                type="number"
                size="sm"
                :label="$t('analytics.simulator.controls.incomeAdjust')"
                @update:model-value="incomeAdjustmentPct = clampNumber($event, -100, 200, 0)"
              />
              <InputField
                :model-value="annualInflationPct"
                type="number"
                size="sm"
                :label="$t('analytics.simulator.controls.inflation')"
                @update:model-value="annualInflationPct = clampNumber($event, -20, 100, 5)"
              />
              <InputField
                :model-value="annualReturnPct"
                type="number"
                size="sm"
                :label="$t('analytics.simulator.controls.returnPct')"
                @update:model-value="annualReturnPct = clampNumber($event, -50, 100, 7)"
              />
              <InputField
                :model-value="annualVolatilityPct"
                type="number"
                size="sm"
                only-positive
                :label="$t('analytics.simulator.controls.volatility')"
                @update:model-value="annualVolatilityPct = clampNumber($event, 0, 100, 12)"
              />
            </div>
          </Card>

          <!-- Events Builder -->
          <Card class="space-y-3 p-4">
            <h3 class="text-sm font-semibold">{{ $t('analytics.simulator.events.title') }}</h3>

            <div class="flex flex-wrap gap-1.5">
              <Button size="sm" variant="outline" :disabled="events.length >= MAX_EVENTS" @click="addOneTimeEvent()">
                <PlusIcon class="mr-1 size-3" />
                {{ $t('analytics.simulator.events.addOneTime') }}
              </Button>
              <Button size="sm" variant="outline" :disabled="events.length >= MAX_EVENTS" @click="addLoanEvent()">
                <PlusIcon class="mr-1 size-3" />
                {{ $t('analytics.simulator.events.addLoan') }}
              </Button>
              <Button size="sm" variant="outline" :disabled="events.length >= MAX_EVENTS" @click="addRecurringEvent()">
                <PlusIcon class="mr-1 size-3" />
                {{ $t('analytics.simulator.events.addRecurring') }}
              </Button>
              <Button size="sm" variant="outline" :disabled="events.length >= MAX_EVENTS" @click="addIncomePauseEvent()">
                <PlusIcon class="mr-1 size-3" />
                {{ $t('analytics.simulator.events.addPause') }}
              </Button>
            </div>

            <p v-if="!events.length" class="text-muted-foreground text-xs">
              {{ $t('analytics.simulator.events.empty') }}
            </p>

            <div v-else class="space-y-2">
              <div
                v-for="ev in events"
                :key="ev.id"
                class="border-border bg-muted/30 space-y-2 rounded-md border p-2.5"
              >
                <div class="flex items-end gap-2">
                  <InputField
                    :model-value="ev.name"
                    type="text"
                    size="sm"
                    class="flex-1"
                    @update:model-value="ev.name = String($event ?? '').slice(0, 120)"
                  />
                  <Button size="icon-sm" variant="ghost" @click="removeEvent(ev.id)">
                    <Trash2Icon class="size-3.5" />
                  </Button>
                </div>

                <div v-if="ev.kind === 'one_time'" class="grid grid-cols-2 gap-2">
                  <InputField
                    :model-value="ev.monthOffset"
                    type="number"
                    size="sm"
                    only-positive
                    :label="$t('analytics.simulator.events.monthOffset')"
                    @update:model-value="ev.monthOffset = clampNumber($event, 0, 60, 0, true)"
                  />
                  <InputField
                    :model-value="ev.amount"
                    type="number"
                    size="sm"
                    :label="$t('analytics.simulator.events.amount')"
                    @update:model-value="ev.amount = clampNumber($event, -1_000_000_000, 1_000_000_000, 0)"
                  />
                </div>

                <div v-else-if="ev.kind === 'recurring'" class="grid grid-cols-3 gap-2">
                  <InputField
                    :model-value="ev.startMonth"
                    type="number"
                    size="sm"
                    only-positive
                    :label="$t('analytics.simulator.events.startMonth')"
                    @update:model-value="ev.startMonth = clampNumber($event, 1, 60, 1, true)"
                  />
                  <InputField
                    :model-value="ev.endMonth ?? ''"
                    type="number"
                    size="sm"
                    only-positive
                    :label="$t('analytics.simulator.events.endMonth')"
                    @update:model-value="
                      ev.endMonth =
                        $event === '' || $event === null || $event === undefined
                          ? null
                          : clampNumber($event, 1, 60, 1, true)
                    "
                  />
                  <InputField
                    :model-value="ev.monthlyAmount"
                    type="number"
                    size="sm"
                    :label="$t('analytics.simulator.events.amount')"
                    @update:model-value="ev.monthlyAmount = clampNumber($event, -100_000_000, 100_000_000, 0)"
                  />
                </div>

                <div v-else-if="ev.kind === 'loan'" class="grid grid-cols-2 gap-2">
                  <InputField
                    :model-value="ev.startMonth"
                    type="number"
                    size="sm"
                    only-positive
                    :label="$t('analytics.simulator.events.startMonth')"
                    @update:model-value="ev.startMonth = clampNumber($event, 1, 60, 1, true)"
                  />
                  <InputField
                    :model-value="ev.principal"
                    type="number"
                    size="sm"
                    only-positive
                    :label="$t('analytics.simulator.events.principal')"
                    @update:model-value="
                      ev.principal = clampNumber($event, 0, 1_000_000_000, 0);
                      if (ev.downPayment > ev.principal) ev.downPayment = ev.principal;
                    "
                  />
                  <InputField
                    :model-value="ev.downPayment"
                    type="number"
                    size="sm"
                    only-positive
                    :label="$t('analytics.simulator.events.downPayment')"
                    @update:model-value="ev.downPayment = clampNumber($event, 0, ev.principal, 0)"
                  />
                  <InputField
                    :model-value="ev.annualRatePct"
                    type="number"
                    size="sm"
                    only-positive
                    :label="$t('analytics.simulator.events.rate')"
                    @update:model-value="ev.annualRatePct = clampNumber($event, 0, 100, 0)"
                  />
                  <InputField
                    :model-value="ev.termMonths"
                    type="number"
                    size="sm"
                    only-positive
                    :label="$t('analytics.simulator.events.term')"
                    @update:model-value="ev.termMonths = clampNumber($event, 1, 360, 1, true)"
                  />
                </div>

                <div v-else-if="ev.kind === 'income_pause'" class="grid grid-cols-3 gap-2">
                  <InputField
                    :model-value="ev.startMonth"
                    type="number"
                    size="sm"
                    only-positive
                    :label="$t('analytics.simulator.events.startMonth')"
                    @update:model-value="ev.startMonth = clampNumber($event, 1, 60, 1, true)"
                  />
                  <InputField
                    :model-value="ev.durationMonths"
                    type="number"
                    size="sm"
                    only-positive
                    :label="$t('analytics.simulator.events.duration')"
                    @update:model-value="ev.durationMonths = clampNumber($event, 1, 60, 1, true)"
                  />
                  <InputField
                    :model-value="ev.incomeDropPct"
                    type="number"
                    size="sm"
                    only-positive
                    :label="$t('analytics.simulator.events.dropPct')"
                    @update:model-value="ev.incomeDropPct = clampNumber($event, 0, 100, 0)"
                  />
                </div>
              </div>
            </div>
          </Card>
        </div>
      </div>
    </template>
  </div>
</template>
