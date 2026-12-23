<script setup lang="ts">
import { runSimulator } from '@/api/stats';
import { Button } from '@/components/lib/ui/button';
import { Callout } from '@/components/lib/ui/callout';
import { Card } from '@/components/lib/ui/card';
import { useFormatCurrency } from '@/composable/formatters';
import type { SimulatorEvent, SimulatorRequest } from '@bt/shared/types';
import { useQuery } from '@tanstack/vue-query';
import { refDebounced } from '@vueuse/core';
import { PlusIcon, RotateCcwIcon, Trash2Icon, TriangleAlertIcon } from '@lucide/vue';
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';

import SimulatorFanChart from './simulator-fan-chart.vue';

const { formatBaseCurrency } = useFormatCurrency();
useI18n();

const metric = ref<'cash' | 'netWorth'>('cash');
const horizonMonths = ref(36);
const safetyBuffer = ref(0);
const annualInflationPct = ref(5);
const annualReturnPct = ref(7);
const annualVolatilityPct = ref(12);
const wantAdjustmentPct = ref(0);
const incomeAdjustmentPct = ref(0);
const events = ref<SimulatorEvent[]>([]);

const payload = computed<SimulatorRequest>(() => ({
  horizonMonths: horizonMonths.value,
  simulations: 800,
  safetyBuffer: safetyBuffer.value,
  annualInflationPct: annualInflationPct.value,
  annualReturnPct: annualReturnPct.value,
  annualVolatilityPct: annualVolatilityPct.value,
  wantAdjustmentPct: wantAdjustmentPct.value,
  incomeAdjustmentPct: incomeAdjustmentPct.value,
  events: events.value,
}));

const debouncedPayload = refDebounced(payload, 250);

const { data, isPending, isFetching, isError, refetch } = useQuery({
  queryKey: ['stats', 'simulator', debouncedPayload],
  queryFn: () => runSimulator(debouncedPayload.value),
});

const nextId = () => `ev-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

const addOneTimeEvent = (amount = -500000, monthOffset = 3, name = 'One-time item') => {
  events.value = [
    ...events.value,
    { id: nextId(), name, kind: 'one_time', monthOffset, amount },
  ];
};

const addLoanEvent = (principal = 2500000, downPayment = 500000) => {
  events.value = [
    ...events.value,
    {
      id: nextId(),
      name: 'Loan purchase',
      kind: 'loan',
      startMonth: 2,
      principal,
      downPayment,
      annualRatePct: 9.5,
      termMonths: 36,
    },
  ];
};

const addRecurringEvent = () => {
  events.value = [
    ...events.value,
    {
      id: nextId(),
      name: 'Monthly change',
      kind: 'recurring',
      startMonth: 1,
      endMonth: null,
      monthlyAmount: -25000,
    },
  ];
};

const addIncomePauseEvent = () => {
  events.value = [
    ...events.value,
    {
      id: nextId(),
      name: 'Income pause',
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
    addOneTimeEvent(-2500000, 3, '2.5M purchase (cash)');
  } else if (preset === 'bigLoan') {
    addLoanEvent(2500000, 500000);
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
            {{ endingDelta >= 0 ? '+' : '' }}{{ formatBaseCurrency(endingDelta) }}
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
            {{ formatBaseCurrency(data.summary.safeExtraMonthlySpend) }}/mo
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

              <span v-if="isFetching" class="text-muted-foreground text-xs">…</span>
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

          <Card class="space-y-3 p-4 text-xs">
            <h3 class="text-sm font-semibold">{{ $t('analytics.simulator.controls.title') }}</h3>

            <label class="block space-y-1">
              <div class="flex justify-between">
                <span>{{ $t('analytics.simulator.controls.horizon') }}</span>
                <span class="font-semibold">{{ horizonMonths }}</span>
              </div>
              <input v-model.number="horizonMonths" type="range" min="12" max="60" step="6" class="w-full" />
            </label>

            <label class="block space-y-1">
              <span class="block">{{ $t('analytics.simulator.controls.safetyBuffer') }}</span>
              <input
                v-model.number="safetyBuffer"
                type="number"
                step="50000"
                class="border-input bg-background w-full rounded-md border px-2.5 py-1.5 text-xs"
              />
            </label>

            <div class="grid grid-cols-2 gap-2">
              <label class="block space-y-1">
                <span>{{ $t('analytics.simulator.controls.wantAdjust') }}</span>
                <input
                  v-model.number="wantAdjustmentPct"
                  type="number"
                  min="-100"
                  max="200"
                  step="5"
                  class="border-input bg-background w-full rounded-md border px-2 py-1 text-xs"
                />
              </label>
              <label class="block space-y-1">
                <span>{{ $t('analytics.simulator.controls.incomeAdjust') }}</span>
                <input
                  v-model.number="incomeAdjustmentPct"
                  type="number"
                  min="-100"
                  max="200"
                  step="5"
                  class="border-input bg-background w-full rounded-md border px-2 py-1 text-xs"
                />
              </label>
              <label class="block space-y-1">
                <span>{{ $t('analytics.simulator.controls.inflation') }}</span>
                <input
                  v-model.number="annualInflationPct"
                  type="number"
                  min="-10"
                  max="50"
                  step="0.5"
                  class="border-input bg-background w-full rounded-md border px-2 py-1 text-xs"
                />
              </label>
              <label class="block space-y-1">
                <span>{{ $t('analytics.simulator.controls.returnPct') }}</span>
                <input
                  v-model.number="annualReturnPct"
                  type="number"
                  min="-30"
                  max="40"
                  step="0.5"
                  class="border-input bg-background w-full rounded-md border px-2 py-1 text-xs"
                />
              </label>
            </div>
          </Card>

          <!-- Events Builder -->
          <Card class="space-y-3 p-4 text-xs">
            <h3 class="text-sm font-semibold">{{ $t('analytics.simulator.events.title') }}</h3>

            <div class="flex flex-wrap gap-1.5">
              <Button size="sm" variant="outline" @click="addOneTimeEvent()">
                <PlusIcon class="mr-1 size-3" />
                {{ $t('analytics.simulator.events.addOneTime') }}
              </Button>
              <Button size="sm" variant="outline" @click="addLoanEvent()">
                <PlusIcon class="mr-1 size-3" />
                {{ $t('analytics.simulator.events.addLoan') }}
              </Button>
              <Button size="sm" variant="outline" @click="addRecurringEvent()">
                <PlusIcon class="mr-1 size-3" />
                {{ $t('analytics.simulator.events.addRecurring') }}
              </Button>
              <Button size="sm" variant="outline" @click="addIncomePauseEvent()">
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
                <div class="flex items-center gap-2">
                  <input
                    v-model="ev.name"
                    type="text"
                    class="border-input bg-background flex-1 rounded border px-2 py-1 text-xs font-medium"
                  />
                  <Button size="icon-sm" variant="ghost" @click="removeEvent(ev.id)">
                    <Trash2Icon class="size-3.5" />
                  </Button>
                </div>

                <div v-if="ev.kind === 'one_time'" class="grid grid-cols-2 gap-2">
                  <label class="space-y-0.5">
                    <span class="text-muted-foreground">{{ $t('analytics.simulator.events.monthOffset') }}</span>
                    <input
                      v-model.number="ev.monthOffset"
                      type="number"
                      min="0"
                      max="60"
                      class="border-input bg-background w-full rounded border px-2 py-1"
                    />
                  </label>
                  <label class="space-y-0.5">
                    <span class="text-muted-foreground">{{ $t('analytics.simulator.events.amount') }}</span>
                    <input
                      v-model.number="ev.amount"
                      type="number"
                      step="10000"
                      class="border-input bg-background w-full rounded border px-2 py-1"
                    />
                  </label>
                </div>

                <div v-else-if="ev.kind === 'recurring'" class="grid grid-cols-2 gap-2">
                  <label class="space-y-0.5">
                    <span class="text-muted-foreground">{{ $t('analytics.simulator.events.startMonth') }}</span>
                    <input
                      v-model.number="ev.startMonth"
                      type="number"
                      min="1"
                      max="60"
                      class="border-input bg-background w-full rounded border px-2 py-1"
                    />
                  </label>
                  <label class="space-y-0.5">
                    <span class="text-muted-foreground">{{ $t('analytics.simulator.events.amount') }}</span>
                    <input
                      v-model.number="ev.monthlyAmount"
                      type="number"
                      step="5000"
                      class="border-input bg-background w-full rounded border px-2 py-1"
                    />
                  </label>
                </div>

                <div v-else-if="ev.kind === 'loan'" class="grid grid-cols-2 gap-2">
                  <label class="space-y-0.5">
                    <span class="text-muted-foreground">{{ $t('analytics.simulator.events.principal') }}</span>
                    <input
                      v-model.number="ev.principal"
                      type="number"
                      step="50000"
                      class="border-input bg-background w-full rounded border px-2 py-1"
                    />
                  </label>
                  <label class="space-y-0.5">
                    <span class="text-muted-foreground">{{ $t('analytics.simulator.events.downPayment') }}</span>
                    <input
                      v-model.number="ev.downPayment"
                      type="number"
                      step="50000"
                      class="border-input bg-background w-full rounded border px-2 py-1"
                    />
                  </label>
                  <label class="space-y-0.5">
                    <span class="text-muted-foreground">{{ $t('analytics.simulator.events.rate') }}</span>
                    <input
                      v-model.number="ev.annualRatePct"
                      type="number"
                      step="0.5"
                      class="border-input bg-background w-full rounded border px-2 py-1"
                    />
                  </label>
                  <label class="space-y-0.5">
                    <span class="text-muted-foreground">{{ $t('analytics.simulator.events.term') }}</span>
                    <input
                      v-model.number="ev.termMonths"
                      type="number"
                      min="1"
                      max="360"
                      class="border-input bg-background w-full rounded border px-2 py-1"
                    />
                  </label>
                </div>

                <div v-else-if="ev.kind === 'income_pause'" class="grid grid-cols-3 gap-2">
                  <label class="space-y-0.5">
                    <span class="text-muted-foreground">{{ $t('analytics.simulator.events.startMonth') }}</span>
                    <input
                      v-model.number="ev.startMonth"
                      type="number"
                      min="1"
                      max="60"
                      class="border-input bg-background w-full rounded border px-2 py-1"
                    />
                  </label>
                  <label class="space-y-0.5">
                    <span class="text-muted-foreground">{{ $t('analytics.simulator.events.duration') }}</span>
                    <input
                      v-model.number="ev.durationMonths"
                      type="number"
                      min="1"
                      max="60"
                      class="border-input bg-background w-full rounded border px-2 py-1"
                    />
                  </label>
                  <label class="space-y-0.5">
                    <span class="text-muted-foreground">{{ $t('analytics.simulator.events.dropPct') }}</span>
                    <input
                      v-model.number="ev.incomeDropPct"
                      type="number"
                      min="0"
                      max="100"
                      class="border-input bg-background w-full rounded border px-2 py-1"
                    />
                  </label>
                </div>
              </div>
            </div>
          </Card>
        </div>
      </div>
    </template>
  </div>
</template>
