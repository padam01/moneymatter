<script setup lang="ts">
import { getBehavior } from '@/api/stats';
import { Button } from '@/components/lib/ui/button';
import { Callout } from '@/components/lib/ui/callout';
import { Card } from '@/components/lib/ui/card';
import { useFormatCurrency } from '@/composable/formatters';
import { useWorkHours } from '@/composable/use-work-hours';
import { areAmountsHidden } from '@/js/helpers/formatters';
import { ROUTES_NAMES } from '@/routes';
import type {
  BehaviorHeatmapCell,
  BehaviorPeriod,
  PaydayCurvePoint,
  TimeSlotBucket,
} from '@bt/shared/types';
import { keepPreviousData, useQuery } from '@tanstack/vue-query';
import { HourglassIcon, TriangleAlertIcon, XIcon } from '@lucide/vue';
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';

type DrilldownFilter =
  | { kind: 'payday'; dayOffset: number }
  | { kind: 'cell'; dayOfWeek: number; slot: TimeSlotBucket }
  | { kind: 'payee'; payee: string }
  | null;

const { t } = useI18n();
const { formatBaseCurrency } = useFormatCurrency();
const { formatWorkHours } = useWorkHours();

const period = ref<BehaviorPeriod>('1y');
const periods: BehaviorPeriod[] = ['3m', '6m', '1y', 'all'];
const slots: TimeSlotBucket[] = ['night', 'morning', 'midday', 'afternoon', 'evening', 'late'];
const days = [0, 1, 2, 3, 4, 5, 6];

const hoveredBar = ref<PaydayCurvePoint | null>(null);
const selectedFilter = ref<DrilldownFilter>(null);

const { data, isPending, isError, refetch } = useQuery({
  queryKey: ['stats', 'behavior', period],
  queryFn: () => getBehavior({ period: period.value }),
  placeholderData: keepPreviousData,
});

const maxPaydayTotal = computed(() => {
  if (!data.value?.paydayCurve.length) return 1;
  return Math.max(1e-9, ...data.value.paydayCurve.map((p) => p.avgTotal));
});

const maxCellWant = computed(() => {
  if (!data.value?.heatmap.length) return 1;
  return Math.max(1e-9, ...data.value.heatmap.map((c) => c.wantAmount));
});

const cellMap = computed(() => {
  const map = new Map<string, BehaviorHeatmapCell>();
  for (const c of data.value?.heatmap ?? []) {
    map.set(`${c.dayOfWeek}:${c.slot}`, c);
  }
  return map;
});

const cellOpacity = (wantAmount: number): number => {
  if (wantAmount <= 0) return 0.05;
  return Math.max(0.18, Math.min(0.95, wantAmount / maxCellWant.value));
};

const formatCellAmount = (wantAmount: number): string => {
  if (wantAmount <= 0) return '';
  if (areAmountsHidden.value) return '••••';
  if (wantAmount < 1000) return `${Math.round(wantAmount)}`;
  return `${Math.round(wantAmount / 1000)}k`;
};

const peakLabel = computed(() => {
  const p = data.value?.summary.peakDangerWindow;
  if (!p) return '—';
  return `${t(`analytics.behavior.days.${p.dayOfWeek}`)} ${t(`analytics.behavior.slots.${p.slot}`)}`;
});

const togglePayday = (dayOffset: number) => {
  if (selectedFilter.value?.kind === 'payday' && selectedFilter.value.dayOffset === dayOffset) {
    selectedFilter.value = null;
  } else {
    selectedFilter.value = { kind: 'payday', dayOffset };
  }
};

const toggleCell = (dayOfWeek: number, slot: TimeSlotBucket) => {
  if (
    selectedFilter.value?.kind === 'cell' &&
    selectedFilter.value.dayOfWeek === dayOfWeek &&
    selectedFilter.value.slot === slot
  ) {
    selectedFilter.value = null;
  } else {
    selectedFilter.value = { kind: 'cell', dayOfWeek, slot };
  }
};

const togglePayee = (payee: string) => {
  if (selectedFilter.value?.kind === 'payee' && selectedFilter.value.payee === payee) {
    selectedFilter.value = null;
  } else {
    selectedFilter.value = { kind: 'payee', payee };
  }
};

const filterLabel = computed(() => {
  const f = selectedFilter.value;
  if (!f) return t('analytics.behavior.drilldown.defaultHint');
  if (f.kind === 'payday') return `D+${f.dayOffset}`;
  if (f.kind === 'cell') {
    return `${t(`analytics.behavior.days.${f.dayOfWeek}`)} ${t(`analytics.behavior.slots.${f.slot}`)} (${t('analytics.behavior.paydayLegend.want')})`;
  }
  return `${f.payee} (${t('analytics.behavior.paydayLegend.want')})`;
});

const filteredTransactions = computed(() => {
  const list = data.value?.transactions ?? [];
  const f = selectedFilter.value;
  if (!f) {
    return list.filter((tx) => tx.kind === 'want').slice(0, 25);
  }
  if (f.kind === 'payday') {
    return list.filter((tx) => tx.dayOffset === f.dayOffset).slice(0, 50);
  }
  if (f.kind === 'cell') {
    return list
      .filter((tx) => tx.kind === 'want' && tx.dayOfWeek === f.dayOfWeek && tx.slot === f.slot)
      .slice(0, 50);
  }
  return list.filter((tx) => tx.kind === 'want' && tx.payee === f.payee).slice(0, 50);
});
</script>

<template>
  <div class="space-y-5">
    <!-- Period selector -->
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="bg-muted inline-flex rounded-md p-0.5 text-xs">
        <button
          v-for="p in periods"
          :key="p"
          type="button"
          class="rounded px-3 py-1 font-medium transition-colors"
          :class="period === p ? 'bg-background text-foreground shadow-xs' : 'text-muted-foreground'"
          @click="
            period = p;
            selectedFilter = null;
          "
        >
          {{ $t(`analytics.behavior.periods.${p}`) }}
        </button>
      </div>

      <Button as-child size="sm" variant="outline">
        <router-link :to="{ name: ROUTES_NAMES.analyticsCoolingOff }">
          <HourglassIcon class="mr-1.5 size-3.5" />
          {{ $t('analytics.behavior.coolingCta') }}
        </router-link>
      </Button>
    </div>

    <div v-if="isPending && !data" class="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <div v-for="n in 4" :key="n" class="border-border bg-card h-24 animate-pulse rounded-lg border" />
    </div>

    <Callout v-else-if="isError" variant="warning">
      <div class="flex items-center justify-between gap-3">
        <span class="flex items-center gap-2">
          <TriangleAlertIcon class="size-4" />
          {{ $t('analytics.behavior.loadError') }}
        </span>
        <Button size="sm" variant="outline" @click="refetch()">
          {{ $t('common.actions.retry') }}
        </Button>
      </div>
    </Callout>

    <template v-if="data">
      <!-- KPI Cards -->
      <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Card class="p-4">
          <div class="text-muted-foreground text-xs">
            {{ $t('analytics.behavior.kpi.first5Days') }}
          </div>
          <div class="mt-1 text-xl font-bold">{{ data.summary.first5DaysWantSharePct }}%</div>
          <div class="text-muted-foreground mt-0.5 text-xs">
            {{
              $t('analytics.behavior.kpi.first5Hint', {
                pct: data.summary.first5DaysTotalSharePct,
                count: data.summary.paydayCount,
              })
            }}
          </div>
        </Card>

        <Card class="p-4">
          <div class="text-muted-foreground text-xs">
            {{ $t('analytics.behavior.kpi.dangerWindow') }}
          </div>
          <div class="text-app-expense-color mt-1 text-xl font-bold">{{ peakLabel }}</div>
          <div class="text-muted-foreground mt-0.5 text-xs">
            <template v-if="data.summary.peakDangerWindow">
              {{
                $t('analytics.behavior.kpi.dangerMultiplier', {
                  mult: data.summary.peakDangerWindow.multiplierVsAvg,
                })
              }}
            </template>
          </div>
        </Card>

        <Card class="p-4">
          <div class="text-muted-foreground text-xs">
            {{ $t('analytics.behavior.kpi.weekendWant') }}
          </div>
          <div class="mt-1 text-xl font-bold">{{ data.summary.weekendWantSharePct }}%</div>
          <div class="text-muted-foreground mt-0.5 text-xs">
            {{ $t('analytics.behavior.kpi.weekendHint') }}
          </div>
        </Card>

        <Card class="p-4">
          <div class="text-muted-foreground text-xs">
            {{ $t('analytics.behavior.kpi.timestamps') }}
          </div>
          <div class="mt-1 text-xl font-bold">
            {{
              data.summary.totalTxCount > 0
                ? Math.round((data.summary.timestampedTxCount / data.summary.totalTxCount) * 100)
                : 0
            }}%
          </div>
          <div class="text-muted-foreground mt-0.5 text-xs">
            {{
              $t('analytics.behavior.kpi.timestampsHint', {
                count: data.summary.timestampedTxCount,
                total: data.summary.totalTxCount,
              })
            }}
          </div>
        </Card>
      </div>

      <!-- Interactive Payday Effect Curve -->
      <Card class="relative space-y-3 p-4">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h3 class="text-sm font-semibold">{{ $t('analytics.behavior.paydayTitle') }}</h3>
          <div class="flex items-center gap-3 text-xs">
            <span class="flex items-center gap-1">
              <span class="inline-block size-2.5 rounded-xs bg-emerald-500" />
              {{ $t('analytics.behavior.paydayLegend.need') }}
            </span>
            <span class="flex items-center gap-1">
              <span class="inline-block size-2.5 rounded-xs bg-rose-500" />
              {{ $t('analytics.behavior.paydayLegend.want') }}
            </span>
            <span class="flex items-center gap-1">
              <span class="inline-block size-2.5 rounded-xs bg-slate-400" />
              {{ $t('analytics.behavior.paydayLegend.other') }}
            </span>
          </div>
        </div>

        <div
          v-if="hoveredBar"
          class="border-border bg-popover/95 text-popover-foreground pointer-events-none absolute top-11 right-4 z-10 rounded-md border px-3 py-2 text-xs shadow-md backdrop-blur-sm"
        >
          <div class="font-semibold">D+{{ hoveredBar.dayOffset }} ({{ hoveredBar.txCount }} tx)</div>
          <div class="text-muted-foreground mt-0.5 space-y-0.5">
            <div>{{ t('analytics.behavior.totalAvg') }}: <span class="text-foreground font-medium">{{ formatBaseCurrency(hoveredBar.avgTotal) }}</span></div>
            <div>{{ t('analytics.behavior.paydayLegend.want') }}: <span class="font-medium text-rose-400">{{ formatBaseCurrency(hoveredBar.avgWant) }}</span></div>
            <div>{{ t('analytics.behavior.paydayLegend.need') }}: <span class="font-medium text-emerald-400">{{ formatBaseCurrency(hoveredBar.avgNeed) }}</span></div>
          </div>
        </div>

        <div class="flex h-44 items-end gap-1 pt-2">
          <button
            v-for="pt in data.paydayCurve"
            :key="pt.dayOffset"
            type="button"
            class="group flex h-full flex-1 cursor-pointer flex-col justify-end rounded-xs transition-opacity"
            :class="
              selectedFilter?.kind === 'payday' && selectedFilter.dayOffset !== pt.dayOffset
                ? 'opacity-40 hover:opacity-80'
                : 'opacity-100'
            "
            @mouseenter="hoveredBar = pt"
            @mouseleave="hoveredBar = null"
            @click="togglePayday(pt.dayOffset)"
          >
            <div
              class="flex w-full flex-col justify-end overflow-hidden rounded-t-xs transition-all"
              :class="
                selectedFilter?.kind === 'payday' && selectedFilter.dayOffset === pt.dayOffset
                  ? 'ring-primary ring-2'
                  : 'group-hover:brightness-110'
              "
              :style="{ height: `${Math.max(pt.avgTotal > 0 ? 4 : 0, (pt.avgTotal / maxPaydayTotal) * 100)}%` }"
            >
              <div
                v-if="pt.avgOther > 0"
                class="w-full bg-slate-400/80"
                :style="{ height: `${(pt.avgOther / Math.max(1e-9, pt.avgTotal)) * 100}%` }"
              />
              <div
                v-if="pt.avgWant > 0"
                class="w-full bg-rose-500/85"
                :style="{ height: `${(pt.avgWant / Math.max(1e-9, pt.avgTotal)) * 100}%` }"
              />
              <div
                v-if="pt.avgNeed > 0"
                class="w-full bg-emerald-500/85"
                :style="{ height: `${(pt.avgNeed / Math.max(1e-9, pt.avgTotal)) * 100}%` }"
              />
            </div>
            <div class="text-muted-foreground mt-1 text-center text-[9px]">
              {{ pt.dayOffset % 5 === 0 ? `D+${pt.dayOffset}` : '' }}
            </div>
          </button>
        </div>
      </Card>

      <!-- Heatmap + Top Triggers -->
      <div class="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <Card class="space-y-3 p-4">
          <h3 class="text-sm font-semibold">{{ $t('analytics.behavior.heatmapTitle') }}</h3>

          <div class="overflow-x-auto">
            <div class="grid min-w-[460px] grid-cols-[3rem_repeat(6,minmax(0,1fr))] gap-1.5 text-xs">
              <div />
              <div
                v-for="slot in slots"
                :key="slot"
                class="text-muted-foreground text-center text-[11px] font-medium"
              >
                {{ $t(`analytics.behavior.slots.${slot}`) }}
              </div>

              <template v-for="d in days" :key="d">
                <div class="text-muted-foreground flex items-center text-[11px] font-medium">
                  {{ $t(`analytics.behavior.days.${d}`) }}
                </div>
                <button
                  v-for="slot in slots"
                  :key="`${d}-${slot}`"
                  type="button"
                  class="border-border/50 flex h-11 cursor-pointer flex-col items-center justify-center rounded-md border text-[10px] transition-all hover:brightness-110"
                  :class="
                    selectedFilter?.kind === 'cell' &&
                    selectedFilter.dayOfWeek === d &&
                    selectedFilter.slot === slot
                      ? 'ring-primary ring-2'
                      : ''
                  "
                  :style="{
                    backgroundColor: `rgba(244, 63, 94, ${cellOpacity(cellMap.get(`${d}:${slot}`)?.wantAmount ?? 0)})`,
                  }"
                  @click="toggleCell(d, slot)"
                >
                  <span
                    v-if="(cellMap.get(`${d}:${slot}`)?.wantAmount ?? 0) > 0"
                    class="font-semibold"
                    :class="cellOpacity(cellMap.get(`${d}:${slot}`)?.wantAmount ?? 0) >= 0.5 ? 'text-white' : 'text-foreground'"
                  >
                    {{ formatCellAmount(cellMap.get(`${d}:${slot}`)?.wantAmount ?? 0) }}
                  </span>
                </button>
              </template>
            </div>
          </div>
        </Card>

        <Card class="space-y-3 p-4">
          <h3 class="text-sm font-semibold">{{ $t('analytics.behavior.triggersTitle') }}</h3>
          <p v-if="!data.topTriggers.length" class="text-muted-foreground text-xs">
            {{ $t('analytics.behavior.triggersEmpty') }}
          </p>
          <div v-else class="divide-border divide-y text-xs">
            <button
              v-for="trig in data.topTriggers"
              :key="trig.name"
              type="button"
              class="hover:bg-muted/60 flex w-full cursor-pointer items-center justify-between gap-2 rounded px-1.5 py-2 text-left transition-colors"
              :class="
                selectedFilter?.kind === 'payee' && selectedFilter.payee === trig.name
                  ? 'bg-muted'
                  : ''
              "
              @click="togglePayee(trig.name)"
            >
              <div class="min-w-0">
                <div class="truncate font-medium">{{ trig.name }}</div>
                <div class="text-muted-foreground text-[11px]">
                  {{ trig.count }} tx
                  <span v-if="trig.peakSlot">
                    · {{ $t(`analytics.behavior.slots.${trig.peakSlot}`) }}
                  </span>
                  <span v-if="formatWorkHours(trig.wantAmount)">
                    · {{ formatWorkHours(trig.wantAmount) }}
                  </span>
                </div>
              </div>
              <div class="text-app-expense-color shrink-0 font-semibold">
                {{ formatBaseCurrency(trig.wantAmount) }}
              </div>
            </button>
          </div>
        </Card>
      </div>

      <!-- Transaction Drilldown -->
      <Card class="space-y-3 p-4">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 class="text-sm font-semibold">{{ $t('analytics.behavior.drilldown.title') }}</h3>
            <p class="text-muted-foreground text-xs">{{ filterLabel }}</p>
          </div>
          <Button
            v-if="selectedFilter"
            size="sm"
            variant="ghost"
            @click="selectedFilter = null"
          >
            <XIcon class="mr-1 size-3.5" />
            {{ $t('analytics.behavior.drilldown.clear') }}
          </Button>
        </div>

        <p v-if="!filteredTransactions.length" class="text-muted-foreground py-4 text-center text-xs">
          {{ $t('analytics.behavior.drilldown.empty') }}
        </p>

        <div v-else class="divide-border max-h-96 divide-y overflow-y-auto text-xs">
          <div
            v-for="tx in filteredTransactions"
            :key="tx.id"
            class="flex items-center justify-between gap-3 py-2"
          >
            <div class="min-w-0 space-y-0.5">
              <div class="flex items-center gap-2">
                <span class="font-medium">{{ tx.payee }}</span>
                <span
                  class="rounded px-1.5 py-0.5 text-[10px] font-medium uppercase"
                  :class="
                    tx.kind === 'want'
                      ? 'bg-rose-500/15 text-rose-400'
                      : tx.kind === 'need'
                        ? 'bg-emerald-500/15 text-emerald-400'
                        : 'bg-muted text-muted-foreground'
                  "
                >
                  {{ t(`analytics.behavior.paydayLegend.${tx.kind}`) }}
                </span>
                <span v-if="tx.dayOffset !== null" class="text-muted-foreground text-[10px]">
                  D+{{ tx.dayOffset }}
                </span>
              </div>
              <div class="text-muted-foreground truncate text-[11px]">
                {{ tx.date }}<span v-if="tx.time"> {{ tx.time }}</span>
                <span v-if="tx.note"> · {{ tx.note }}</span>
              </div>
            </div>
            <div class="shrink-0 text-right">
              <div class="font-semibold">{{ formatBaseCurrency(tx.amount) }}</div>
              <div v-if="formatWorkHours(tx.amount)" class="text-muted-foreground text-[10px]">
                {{ formatWorkHours(tx.amount) }}
              </div>
            </div>
          </div>
        </div>
      </Card>
    </template>
  </div>
</template>
