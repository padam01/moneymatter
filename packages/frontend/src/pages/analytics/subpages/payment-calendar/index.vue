<script setup lang="ts">
import { loadAccounts } from '@/api/accounts';
import { loadSystemCategories } from '@/api/categories';
import { loadPayeeLookup } from '@/api/payees';
import { getDailyCalendar } from '@/api/stats';
import { loadTransactions } from '@/api/transactions';
import ResponsiveDialog from '@/components/common/responsive-dialog.vue';
import { Button } from '@/components/lib/ui/button';
import { Card } from '@/components/lib/ui/card';
import { Switch } from '@/components/lib/ui/switch';
import TransactionDetailsModal from '@/components/transactions-list/transaction-details-modal.vue';
import { useManageTransactionDialog } from '@/components/transactions-list/use-manage-transaction-dialog';
import { useFormatCurrency } from '@/composable/formatters';
import { useWorkHours } from '@/composable/use-work-hours';
import { CUSTOM_BREAKPOINTS, useWindowBreakpoints } from '@/composable/window-breakpoints';
import { areAmountsHidden, maskAmountText } from '@/js/helpers/formatters';
import { cn } from '@/lib/utils';
import type { DailyCalendarDay, TransactionModel } from '@bt/shared/types';
import { ArrowLeftIcon, ArrowRightIcon, Loader2Icon } from '@lucide/vue';
import { useQuery, useQueryClient } from '@tanstack/vue-query';
import { computed, defineAsyncComponent, ref } from 'vue';
import { useI18n } from 'vue-i18n';

const ManageTransactionDialogContent = defineAsyncComponent(
  () => import('@/components/dialogs/manage-transaction/dialog-content.vue'),
);

type DisplayMode = 'net' | 'expense' | 'income';

const { t, locale } = useI18n();
const queryClient = useQueryClient();
const { formatBaseCurrency } = useFormatCurrency();
const { formatWorkHours } = useWorkHours();
const isMobile = useWindowBreakpoints(CUSTOM_BREAKPOINTS.uiMobile, { wait: 50 });
const { isDialogVisible, dialogProps, isCompactDialog, handleRecordClick, closeDialog } = useManageTransactionDialog();

const openCalendarTx = (tx: TransactionModel) => {
  handleRecordClick([tx, undefined]);
};

const handleTxDialogClose = async () => {
  closeDialog();
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ['stats', 'daily-calendar'] }),
    queryClient.invalidateQueries({ queryKey: ['payment-calendar-day-txs'] }),
  ]);
};

const now = new Date();
const currentYear = ref(now.getFullYear());
const currentMonth = ref(now.getMonth() + 1); // 1-12
const displayMode = ref<DisplayMode>('net');
const excludePlanned = ref(true);
const includeTransfers = ref(false);

const selectedDay = ref<DailyCalendarDay | null>(null);
const dayDialogOpen = ref(false);

const { data, isPending, isError, refetch } = useQuery({
  queryKey: ['stats', 'daily-calendar', currentYear, currentMonth, excludePlanned, includeTransfers],
  queryFn: () =>
    getDailyCalendar({
      year: currentYear.value,
      month: currentMonth.value,
      excludePlanned: excludePlanned.value,
      includeTransfers: includeTransfers.value,
    }),
});

const monthLabel = computed(() => {
  const date = new Date(Date.UTC(currentYear.value, currentMonth.value - 1, 15));
  const monthName = new Intl.DateTimeFormat(locale.value || 'en', { month: 'short', timeZone: 'UTC' }).format(date);
  return `${currentYear.value}. ${monthName}`;
});

const weekdayLabels = computed(() => [
  t('analytics.paymentCalendar.weekdays.mon'),
  t('analytics.paymentCalendar.weekdays.tue'),
  t('analytics.paymentCalendar.weekdays.wed'),
  t('analytics.paymentCalendar.weekdays.thu'),
  t('analytics.paymentCalendar.weekdays.fri'),
  t('analytics.paymentCalendar.weekdays.sat'),
  t('analytics.paymentCalendar.weekdays.sun'),
]);

const prevMonth = () => {
  if (currentMonth.value === 1) {
    currentMonth.value = 12;
    currentYear.value -= 1;
  } else {
    currentMonth.value -= 1;
  }
};

const nextMonth = () => {
  if (currentMonth.value === 12) {
    currentMonth.value = 1;
    currentYear.value += 1;
  } else {
    currentMonth.value += 1;
  }
};

const goToday = () => {
  const today = new Date();
  currentYear.value = today.getFullYear();
  currentMonth.value = today.getMonth() + 1;
};

const dayValue = (day: DailyCalendarDay): number => {
  if (displayMode.value === 'expense') return day.expense > 0 ? -day.expense : 0;
  if (displayMode.value === 'income') return day.income;
  return day.net;
};

const weekValue = (week: { net: number; expense: number; income: number }): number => {
  if (displayMode.value === 'expense') return week.expense > 0 ? -week.expense : 0;
  if (displayMode.value === 'income') return week.income;
  return week.net;
};

const monthHeadlineValue = computed(() => {
  if (!data.value) return 0;
  if (displayMode.value === 'expense') return data.value.totalExpense > 0 ? -data.value.totalExpense : 0;
  if (displayMode.value === 'income') return data.value.totalIncome;
  return data.value.totalNet;
});

const formatSigned = (value: number): string => {
  if (areAmountsHidden.value) return maskAmountText({ text: '' });
  const formatted = formatBaseCurrency(Math.abs(value));
  if (value > 0) return `+${formatted}`;
  if (value < 0) return `-${formatted}`;
  return formatted;
};

const formatCompactSigned = (value: number, currencyCode: string): string => {
  if (areAmountsHidden.value) return maskAmountText({ text: '' });
  const abs = Math.abs(value);
  const sign = value > 0 ? '+' : value < 0 ? '-' : '';
  const code = currencyCode.toUpperCase();
  const rounded = code === 'HUF' || code === 'JPY' ? Math.round(abs) : abs;

  let numStr: string;
  if (abs >= 1_000_000) {
    numStr = `${(abs / 1_000_000).toFixed(1)}M`;
  } else if (abs >= 10_000) {
    numStr = `${Math.round(abs / 1_000)}k`;
  } else if (code === 'HUF' || code === 'JPY') {
    numStr = new Intl.NumberFormat(locale.value || 'en', { maximumFractionDigits: 0 }).format(rounded);
  } else {
    numStr = new Intl.NumberFormat(locale.value || 'en', { minimumFractionDigits: 0, maximumFractionDigits: 1 }).format(
      rounded,
    );
  }

  const symbol = code === 'EUR' ? '€' : code === 'USD' ? '$' : code === 'GBP' ? '£' : ` ${code}`;
  return symbol.startsWith(' ') ? `${sign}${numStr}${symbol}` : `${sign}${symbol}${numStr}`;
};

const cellStyle = (day: DailyCalendarDay): Record<string, string> => {
  if (!day.inMonth || day.count === 0 || !data.value) return {};
  const val = dayValue(day);
  if (val === 0) return {};

  const maxRef =
    displayMode.value === 'expense'
      ? data.value.maxExpense
      : displayMode.value === 'income'
        ? data.value.maxIncome
        : data.value.maxAbsNet;

  if (maxRef <= 0) return {};
  const ratio = Math.min(1, Math.sqrt(Math.abs(val) / maxRef));
  const bgAlpha = 0.08 + ratio * 0.24;
  const borderAlpha = 0.22 + ratio * 0.42;

  if (val > 0) {
    return {
      backgroundColor: `rgba(16, 185, 129, ${bgAlpha.toFixed(3)})`,
      borderColor: `rgba(16, 185, 129, ${borderAlpha.toFixed(3)})`,
    };
  }
  return {
    backgroundColor: `rgba(244, 63, 94, ${bgAlpha.toFixed(3)})`,
    borderColor: `rgba(244, 63, 94, ${borderAlpha.toFixed(3)})`,
  };
};

const todayYmd = computed(() => {
  const tNow = new Date();
  return `${tNow.getFullYear()}-${String(tNow.getMonth() + 1).padStart(2, '0')}-${String(tNow.getDate()).padStart(2, '0')}`;
});

const openDayDetail = (day: DailyCalendarDay) => {
  if (!day.inMonth || day.count === 0) return;
  selectedDay.value = day;
  dayDialogOpen.value = true;
};

const selectedDayFrom = computed(() => {
  if (!selectedDay.value) return undefined;
  return new Date(`${selectedDay.value.date}T00:00:00`).toISOString();
});

const selectedDayTo = computed(() => {
  if (!selectedDay.value) return undefined;
  return new Date(`${selectedDay.value.date}T23:59:59.999`).toISOString();
});

const { data: dayTransactionsData, isPending: isLoadingDayTxs } = useQuery({
  queryKey: ['payment-calendar-day-txs', selectedDayFrom, selectedDayTo, excludePlanned, includeTransfers],
  queryFn: () =>
    loadTransactions({
      from: selectedDayFrom.value,
      to: selectedDayTo.value,
      limit: 100,
      excludeTransfer: !includeTransfers.value,
      ...(excludePlanned.value ? { isPlanned: false } : {}),
    }),
  enabled: computed(() => Boolean(dayDialogOpen.value && selectedDay.value)),
});

const dayTransactions = computed(() => dayTransactionsData.value ?? []);

const { data: accountsData } = useQuery({
  queryKey: ['accounts-for-calendar'],
  queryFn: () => loadAccounts(),
  enabled: dayDialogOpen,
});

const { data: categoriesData } = useQuery({
  queryKey: ['categories-for-calendar'],
  queryFn: () => loadSystemCategories(),
  enabled: dayDialogOpen,
});

const { data: payeesData } = useQuery({
  queryKey: ['payees-lookup-for-calendar'],
  queryFn: () => loadPayeeLookup(),
  enabled: dayDialogOpen,
});

const accountNameById = computed(() => {
  const map = new Map<string, string>();
  for (const a of accountsData.value ?? []) map.set(a.id, a.name);
  return map;
});

const categoryNameById = computed(() => {
  const map = new Map<string, string>();
  for (const c of categoriesData.value ?? []) map.set(c.id, c.name);
  return map;
});

const payeeNameById = computed(() => {
  const map = new Map<string, string>();
  for (const p of payeesData.value ?? []) map.set(p.id, p.name);
  return map;
});

const dayTitle = (dateStr: string): string => {
  const d = new Date(`${dateStr}T12:00:00Z`);
  return new Intl.DateTimeFormat(locale.value || 'en', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    weekday: 'long',
    timeZone: 'UTC',
  }).format(d);
};
</script>

<template>
  <div class="space-y-4">
    <!-- Top summary + controls card -->
    <Card class="p-4">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="flex flex-wrap items-center gap-2">
          <div class="bg-muted/60 inline-flex rounded-lg p-1">
            <button
              v-for="mode in (['net', 'expense', 'income'] as const)"
              :key="mode"
              type="button"
              :class="
                cn(
                  'rounded-md px-3 py-1 text-xs font-medium transition-colors',
                  displayMode === mode
                    ? 'bg-background text-foreground shadow-sm'
                    : 'text-muted-foreground hover:text-foreground',
                )
              "
              @click="displayMode = mode"
            >
              {{ t(`analytics.paymentCalendar.modes.${mode}`) }}
            </button>
          </div>

          <label class="text-muted-foreground ml-2 flex cursor-pointer items-center gap-2 text-xs">
            <Switch :model-value="excludePlanned" @update:model-value="excludePlanned = $event" />
            <span>{{ t('analytics.paymentCalendar.excludePlanned') }}</span>
          </label>

          <label class="text-muted-foreground ml-2 flex cursor-pointer items-center gap-2 text-xs">
            <Switch :model-value="includeTransfers" @update:model-value="includeTransfers = $event" />
            <span>{{ t('analytics.paymentCalendar.includeTransfers') }}</span>
          </label>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <span
            v-if="data"
            :class="
              cn(
                'rounded-full border px-3 py-1 text-xs font-semibold tabular-nums',
                monthHeadlineValue > 0
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-500'
                  : monthHeadlineValue < 0
                    ? 'border-rose-500/40 bg-rose-500/10 text-rose-500'
                    : 'border-border bg-muted/50 text-muted-foreground',
              )
            "
          >
            {{ formatSigned(monthHeadlineValue) }}
          </span>

          <div class="flex items-center gap-1">
            <Button variant="outline" size="sm" class="h-8 w-8 p-0" @click="prevMonth">
              <ArrowLeftIcon class="size-4" />
            </Button>
            <button
              type="button"
              class="hover:bg-muted min-w-28 rounded-md px-2 py-1 text-center text-sm font-semibold tabular-nums transition-colors"
              @click="goToday"
            >
              {{ monthLabel }}
            </button>
            <Button variant="outline" size="sm" class="h-8 w-8 p-0" @click="nextMonth">
              <ArrowRightIcon class="size-4" />
            </Button>
          </div>
        </div>
      </div>

      <!-- Monthly mini KPIs -->
      <div v-if="data" class="border-border/60 mt-4 grid grid-cols-2 gap-3 border-t pt-3 sm:grid-cols-4">
        <div>
          <div class="text-muted-foreground text-[11px] uppercase tracking-wider">
            {{ t('analytics.paymentCalendar.kpi.income') }}
          </div>
          <div class="text-sm font-semibold text-emerald-500 tabular-nums">
            {{ maskAmountText({ text: `+${formatBaseCurrency(data.totalIncome)}` }) }}
          </div>
        </div>
        <div>
          <div class="text-muted-foreground text-[11px] uppercase tracking-wider">
            {{ t('analytics.paymentCalendar.kpi.expense') }}
          </div>
          <div class="text-sm font-semibold text-rose-500 tabular-nums">
            {{ maskAmountText({ text: `-${formatBaseCurrency(data.totalExpense)}` }) }}
          </div>
          <div
            v-if="formatWorkHours(data.totalExpense, { ignoreThreshold: true, includeDays: true })"
            class="text-muted-foreground text-[11px] tabular-nums"
          >
            ≈ {{ formatWorkHours(data.totalExpense, { ignoreThreshold: true, includeDays: true }) }}
          </div>
        </div>
        <div>
          <div class="text-muted-foreground text-[11px] uppercase tracking-wider">
            {{ t('analytics.paymentCalendar.kpi.net') }}
          </div>
          <div
            :class="
              cn(
                'text-sm font-semibold tabular-nums',
                data.totalNet > 0 ? 'text-emerald-500' : data.totalNet < 0 ? 'text-rose-500' : 'text-foreground',
              )
            "
          >
            {{ formatSigned(data.totalNet) }}
          </div>
        </div>
        <div>
          <div class="text-muted-foreground text-[11px] uppercase tracking-wider">
            {{ t('analytics.paymentCalendar.kpi.count') }}
          </div>
          <div class="text-sm font-semibold tabular-nums">
            {{ t('analytics.paymentCalendar.txCount', { count: data.totalCount }) }}
          </div>
        </div>
      </div>
    </Card>

    <!-- Calendar heatmap grid -->
    <Card class="overflow-x-auto p-4">
      <div v-if="isPending" class="flex min-h-64 items-center justify-center">
        <Loader2Icon class="text-muted-foreground size-6 animate-spin" />
      </div>

      <div v-else-if="isError" class="flex min-h-64 flex-col items-center justify-center gap-2 text-sm">
        <p class="text-muted-foreground">{{ t('analytics.paymentCalendar.loadError') }}</p>
        <Button variant="outline" size="sm" @click="refetch()">{{ t('analytics.paymentCalendar.retry') }}</Button>
      </div>

      <div v-else-if="data" class="min-w-[740px]">
        <!-- Column headers -->
        <div class="mb-2 grid grid-cols-[repeat(7,minmax(0,1fr))_minmax(96px,1.05fr)] gap-2">
          <div
            v-for="label in weekdayLabels"
            :key="label"
            class="text-muted-foreground text-center text-[11px] font-semibold uppercase tracking-wider"
          >
            {{ label }}
          </div>
          <div class="text-muted-foreground text-center text-[11px] font-semibold uppercase tracking-wider">
            {{ t('analytics.paymentCalendar.weekColumn') }}
          </div>
        </div>

        <!-- Weeks -->
        <div class="space-y-2">
          <div
            v-for="week in data.weeks"
            :key="week.weekIndex"
            class="grid grid-cols-[repeat(7,minmax(0,1fr))_minmax(96px,1.05fr)] gap-2"
          >
            <button
              v-for="day in week.days"
              :key="day.date"
              type="button"
              :disabled="!day.inMonth || day.count === 0"
              :style="cellStyle(day)"
              :class="
                cn(
                  'border-border/70 flex min-h-[78px] flex-col justify-between rounded-lg border p-2 text-left transition-all',
                  !day.inMonth && 'bg-muted/20 border-border/30 opacity-40',
                  day.inMonth && day.count === 0 && 'bg-background/40 cursor-default',
                  day.inMonth && day.count > 0 && 'cursor-pointer hover:brightness-110 hover:ring-1 hover:ring-primary/50',
                  day.date === todayYmd && 'ring-primary ring-1',
                )
              "
              @click="openDayDetail(day)"
            >
              <div class="flex items-center justify-between">
                <span
                  :class="
                    cn(
                      'text-xs font-medium tabular-nums',
                      day.inMonth ? 'text-muted-foreground' : 'text-muted-foreground/60',
                      day.date === todayYmd && 'text-primary font-bold',
                    )
                  "
                >
                  {{ Number(day.date.slice(8, 10)) }}
                </span>
                <span v-if="day.inMonth && day.count > 0" class="text-muted-foreground/80 text-[10px] tabular-nums">
                  {{ t('analytics.paymentCalendar.txCount', { count: day.count }) }}
                </span>
              </div>

              <div v-if="day.inMonth && day.count > 0" class="mt-2">
                <div
                  :class="
                    cn(
                      'truncate text-sm font-bold tabular-nums',
                      dayValue(day) > 0
                        ? 'text-emerald-500'
                        : dayValue(day) < 0
                          ? 'text-rose-500'
                          : 'text-foreground',
                    )
                  "
                >
                  {{ formatCompactSigned(dayValue(day), data.currencyCode) }}
                </div>
                <div
                  v-if="displayMode === 'net' && day.income > 0 && day.expense > 0"
                  class="text-muted-foreground truncate text-[10px] tabular-nums"
                >
                  {{
                    areAmountsHidden
                      ? maskAmountText({ text: '' })
                      : `+${formatCompactSigned(day.income, data.currencyCode).replace(/^\+/, '')} / -${formatCompactSigned(day.expense, data.currencyCode).replace(/^\+/, '')}`
                  }}
                </div>
              </div>
            </button>

            <!-- Weekly summary cell -->
            <div
              class="border-border/60 bg-muted/40 flex min-h-[78px] flex-col items-center justify-center rounded-lg border px-2 text-center"
            >
              <template v-if="week.count > 0">
                <div
                  :class="
                    cn(
                      'text-sm font-bold tabular-nums',
                      weekValue(week) > 0
                        ? 'text-emerald-500'
                        : weekValue(week) < 0
                          ? 'text-rose-500'
                          : 'text-foreground',
                    )
                  "
                >
                  {{ formatCompactSigned(weekValue(week), data.currencyCode) }}
                </div>
                <div class="text-muted-foreground mt-0.5 text-[10px] tabular-nums">
                  {{ t('analytics.paymentCalendar.txCount', { count: week.count }) }}
                </div>
              </template>
              <span v-else class="text-muted-foreground/60 text-sm">-</span>
            </div>
          </div>
        </div>
      </div>
    </Card>

    <!-- Day detail dialog -->
    <ResponsiveDialog v-model:open="dayDialogOpen" dialog-content-class="sm:max-w-lg">
      <template #title>{{ selectedDay ? dayTitle(selectedDay.date) : '' }}</template>
      <template #description>
        <span v-if="selectedDay" class="tabular-nums">
          {{
            areAmountsHidden
              ? maskAmountText({ text: '' })
              : `+${formatBaseCurrency(selectedDay.income)} / -${formatBaseCurrency(selectedDay.expense)}`
          }} ·
          {{ t('analytics.paymentCalendar.txCount', { count: selectedDay.count }) }}
        </span>
      </template>

      <div class="max-h-[60vh] space-y-2 overflow-y-auto py-2">
        <div v-if="isLoadingDayTxs" class="flex justify-center py-8">
          <Loader2Icon class="text-muted-foreground size-5 animate-spin" />
        </div>
        <div v-else-if="dayTransactions.length === 0" class="text-muted-foreground py-6 text-center text-sm">
          {{ t('analytics.paymentCalendar.noTransactions') }}
        </div>
        <button
          v-for="tx in dayTransactions"
          :key="tx.id"
          type="button"
          class="border-border/70 hover:bg-muted/40 flex w-full cursor-pointer items-center justify-between gap-3 rounded-lg border px-3 py-2 text-left transition-colors"
          @click="openCalendarTx(tx)"
        >
          <div class="min-w-0">
            <div class="truncate text-sm font-medium">
              {{
                (tx.payeeId ? payeeNameById.get(tx.payeeId) : undefined) ||
                tx.note ||
                categoryNameById.get(tx.categoryId) ||
                t('analytics.paymentCalendar.unnamedTx')
              }}
            </div>
            <div class="text-muted-foreground flex items-center gap-2 text-xs">
              <span v-if="categoryNameById.get(tx.categoryId)">{{ categoryNameById.get(tx.categoryId) }}</span>
              <span v-if="accountNameById.get(tx.accountId)">· {{ accountNameById.get(tx.accountId) }}</span>
              <span v-if="tx.isPlanned" class="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-500">
                {{ t('analytics.paymentCalendar.plannedBadge') }}
              </span>
            </div>
          </div>
          <div class="shrink-0 text-right">
            <div
              :class="
                cn(
                  'text-sm font-semibold tabular-nums',
                  tx.transactionType === 'income' ? 'text-emerald-500' : 'text-rose-500',
                )
              "
            >
              {{
                maskAmountText({
                  text: `${tx.transactionType === 'income' ? '+' : '-'}${formatBaseCurrency(Math.abs(Number(tx.refAmount)))}`,
                })
              }}
            </div>
            <div
              v-if="tx.transactionType === 'expense' && formatWorkHours(Math.abs(Number(tx.refAmount)))"
              class="text-muted-foreground text-[11px] tabular-nums"
            >
              ≈ {{ formatWorkHours(Math.abs(Number(tx.refAmount))) }}
            </div>
          </div>
        </button>
      </div>
    </ResponsiveDialog>

    <!-- Transaction editor modal -->
    <TransactionDetailsModal v-model:open="isDialogVisible" :mobile="isMobile" :is-compact="isCompactDialog">
      <ManageTransactionDialogContent v-bind="dialogProps" @close-modal="handleTxDialogClose" />
    </TransactionDetailsModal>
  </div>
</template>
