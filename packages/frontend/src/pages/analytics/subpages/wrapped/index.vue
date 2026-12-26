<script setup lang="ts">
import { getWrapped } from '@/api/stats';
import { Button } from '@/components/lib/ui/button';
import { Card } from '@/components/lib/ui/card';
import { useFormatCurrency } from '@/composable/formatters';
import { useWorkHours } from '@/composable/use-work-hours';
import { maskAmountText } from '@/js/helpers/formatters';
import { cn } from '@/lib/utils';
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CalendarIcon,
  LayoutGridIcon,
  Loader2Icon,
  PresentationIcon,
  ReceiptTextIcon,
  SparklesIcon,
  StoreIcon,
  TrendingUpIcon,
  TrophyIcon,
  WalletIcon,
} from '@lucide/vue';
import { useQuery } from '@tanstack/vue-query';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';

const { t, locale } = useI18n();
const { formatBaseCurrency } = useFormatCurrency();
const { formatWorkHours } = useWorkHours();

const currentYear = new Date().getFullYear();
const year = ref(currentYear);
const viewMode = ref<'story' | 'grid'>('story');
const activeSlide = ref(0);

const { data, isPending, isError, refetch } = useQuery({
  queryKey: ['stats', 'wrapped', year],
  queryFn: () => getWrapped({ year: year.value }),
});

const monthName = (monthNum: number): string => {
  const date = new Date(Date.UTC(year.value, monthNum - 1, 15));
  return new Intl.DateTimeFormat(locale.value || 'en', { month: 'short', timeZone: 'UTC' }).format(date);
};

const fullDate = (dateStr: string): string => {
  const date = new Date(`${dateStr}T12:00:00Z`);
  return new Intl.DateTimeFormat(locale.value || 'en', {
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(date);
};

const slides = computed(() => {
  const list = ['hero', 'rhythm', 'categories', 'payees', 'biggest'];
  if (data.value && data.value.receipts.totalItems > 0) list.push('receipts');
  if (
    data.value &&
    (data.value.investments.tradeCount > 0 ||
      data.value.investments.deposits > 0 ||
      data.value.investments.withdrawals > 0 ||
      data.value.investments.dividends > 0)
  ) {
    list.push('investments');
  }
  return list;
});

const maxMonthlyValue = computed(() => {
  if (!data.value) return 1;
  return Math.max(1e-9, ...data.value.monthly.flatMap((m) => [m.income, m.expense]));
});

const prevYear = () => {
  year.value -= 1;
  activeSlide.value = 0;
};

const nextYear = () => {
  if (year.value >= currentYear) return;
  year.value += 1;
  activeSlide.value = 0;
};

const prevSlide = () => {
  activeSlide.value = Math.max(0, activeSlide.value - 1);
};

const nextSlide = () => {
  activeSlide.value = Math.min(slides.value.length - 1, activeSlide.value + 1);
};

const currentSlideKey = computed(() => slides.value[activeSlide.value] ?? 'hero');

const onKeyDown = (event: KeyboardEvent) => {
  if (viewMode.value !== 'story') return;
  const target = event.target as HTMLElement | null;
  if (
    target &&
    (target.tagName === 'INPUT' ||
      target.tagName === 'TEXTAREA' ||
      target.tagName === 'SELECT' ||
      target.isContentEditable)
  ) {
    return;
  }
  if (event.key === 'ArrowRight') nextSlide();
  if (event.key === 'ArrowLeft') prevSlide();
};

onMounted(() => window.addEventListener('keydown', onKeyDown));
onBeforeUnmount(() => window.removeEventListener('keydown', onKeyDown));
</script>

<template>
  <div class="space-y-4">
    <!-- Controls bar -->
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="bg-muted/60 inline-flex rounded-lg p-1">
        <button
          type="button"
          :class="
            cn(
              'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors',
              viewMode === 'story' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
            )
          "
          @click="viewMode = 'story'"
        >
          <PresentationIcon class="size-3.5" />
          {{ t('analytics.wrapped.modes.story') }}
        </button>
        <button
          type="button"
          :class="
            cn(
              'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors',
              viewMode === 'grid' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
            )
          "
          @click="viewMode = 'grid'"
        >
          <LayoutGridIcon class="size-3.5" />
          {{ t('analytics.wrapped.modes.grid') }}
        </button>
      </div>

      <div class="flex items-center gap-1">
        <Button variant="outline" size="sm" class="h-8 w-8 p-0" @click="prevYear">
          <ArrowLeftIcon class="size-4" />
        </Button>
        <span class="min-w-20 text-center text-sm font-bold tabular-nums">{{ year }}</span>
        <Button variant="outline" size="sm" class="h-8 w-8 p-0" :disabled="year >= currentYear" @click="nextYear">
          <ArrowRightIcon class="size-4" />
        </Button>
      </div>
    </div>

    <div v-if="isPending" class="flex min-h-80 items-center justify-center">
      <Loader2Icon class="text-muted-foreground size-7 animate-spin" />
    </div>

    <Card v-else-if="isError" class="flex min-h-64 flex-col items-center justify-center gap-2 p-6 text-sm">
      <p class="text-muted-foreground">{{ t('analytics.wrapped.loadError') }}</p>
      <Button variant="outline" size="sm" @click="refetch()">{{ t('analytics.wrapped.retry') }}</Button>
    </Card>

    <Card
      v-else-if="data && data.transactionCount === 0"
      class="flex min-h-64 flex-col items-center justify-center gap-2 p-8 text-center"
    >
      <SparklesIcon class="text-muted-foreground size-8" />
      <p class="text-base font-semibold">{{ t('analytics.wrapped.emptyTitle', { year }) }}</p>
      <p class="text-muted-foreground text-sm">{{ t('analytics.wrapped.emptyDescription') }}</p>
    </Card>

    <!-- STORY MODE -->
    <div v-else-if="data && viewMode === 'story'" class="mx-auto max-w-3xl space-y-4">
      <!-- Progress bar -->
      <div class="flex gap-1.5">
        <button
          v-for="(slide, idx) in slides"
          :key="slide"
          type="button"
          class="bg-muted h-1.5 flex-1 overflow-hidden rounded-full"
          @click="activeSlide = idx"
        >
          <span
            :class="
              cn(
                'block h-full rounded-full transition-all duration-300',
                idx <= activeSlide ? 'bg-primary w-full' : 'w-0',
              )
            "
          />
        </button>
      </div>

      <!-- Hero Slide -->
      <div
        v-if="currentSlideKey === 'hero'"
        class="rounded-2xl border border-indigo-500/30 bg-gradient-to-br from-indigo-600/20 via-purple-600/15 to-emerald-500/10 p-8 shadow-lg"
      >
        <div class="text-primary mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-widest">
          <SparklesIcon class="size-4" />
          {{ t('analytics.wrapped.heroEyebrow', { year }) }}
        </div>
        <h2 class="text-3xl font-extrabold tracking-tight sm:text-4xl">
          {{ t('analytics.wrapped.heroTitle', { count: data.transactionCount }) }}
        </h2>
        <div class="mt-8 grid gap-4 sm:grid-cols-3">
          <div class="bg-background/60 min-w-0 rounded-xl border p-4 backdrop-blur-sm">
            <div class="text-muted-foreground text-xs">{{ t('analytics.wrapped.totalIncome') }}</div>
            <div class="mt-1 whitespace-nowrap text-lg font-bold text-emerald-500 tabular-nums xl:text-xl">
              {{ maskAmountText({ text: `+${formatBaseCurrency(data.totalIncome)}` }) }}
            </div>
          </div>
          <div class="bg-background/60 min-w-0 rounded-xl border p-4 backdrop-blur-sm">
            <div class="text-muted-foreground text-xs">{{ t('analytics.wrapped.totalExpense') }}</div>
            <div class="mt-1 whitespace-nowrap text-lg font-bold text-rose-500 tabular-nums xl:text-xl">
              {{ maskAmountText({ text: `-${formatBaseCurrency(data.totalExpense)}` }) }}
            </div>
            <div
              v-if="formatWorkHours(data.totalExpense, { ignoreThreshold: true, includeDays: true })"
              class="text-muted-foreground mt-0.5 text-[11px] tabular-nums"
            >
              ≈ {{ formatWorkHours(data.totalExpense, { ignoreThreshold: true, includeDays: true }) }}
            </div>
          </div>
          <div class="bg-background/60 min-w-0 rounded-xl border p-4 backdrop-blur-sm">
            <div class="text-muted-foreground text-xs">{{ t('analytics.wrapped.savingsRate') }}</div>
            <div
              :class="
                cn(
                  'mt-1 whitespace-nowrap text-lg font-bold tabular-nums xl:text-xl',
                  data.savingsRate >= 0 ? 'text-emerald-500' : 'text-rose-500',
                )
              "
            >
              {{ data.savingsRate }}%
            </div>
          </div>
        </div>
        <p class="text-muted-foreground mt-6 text-sm tabular-nums">
          {{
            t('analytics.wrapped.netSummary', {
              amount: formatBaseCurrency(data.netSavings),
              avg: formatBaseCurrency(data.averageDailyExpense),
            })
          }}
        </p>
      </div>

      <!-- Rhythm Slide -->
      <div
        v-else-if="currentSlideKey === 'rhythm'"
        class="rounded-2xl border border-emerald-500/30 bg-gradient-to-br from-emerald-500/15 via-background to-sky-500/10 p-8 shadow-lg"
      >
        <div class="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-emerald-500">
          <CalendarIcon class="size-4" />
          {{ t('analytics.wrapped.rhythmEyebrow') }}
        </div>
        <h2 class="text-3xl font-extrabold tracking-tight">
          {{ t('analytics.wrapped.noSpendTitle', { days: data.noSpendDays }) }}
        </h2>
        <p class="text-muted-foreground mt-1 text-sm">
          {{ t('analytics.wrapped.activeDaysNote', { active: data.activeDays, total: data.daysInPeriod }) }}
        </p>

        <!-- 12-month mini bar chart -->
        <div class="mt-8 grid h-40 grid-cols-12 items-end gap-1.5">
          <div v-for="m in data.monthly" :key="m.month" class="flex h-full flex-col items-center justify-end gap-1">
            <div class="flex h-32 w-full items-end justify-center gap-0.5">
              <div
                class="w-1/2 rounded-t bg-emerald-500/80 transition-all"
                :style="{ height: `${Math.max(m.income > 0 ? 4 : 0, Math.round((m.income / maxMonthlyValue) * 100))}%` }"
              />
              <div
                class="w-1/2 rounded-t bg-rose-500/80 transition-all"
                :style="{
                  height: `${Math.max(m.expense > 0 ? 4 : 0, Math.round((m.expense / maxMonthlyValue) * 100))}%`,
                }"
              />
            </div>
            <span class="text-muted-foreground text-[10px]">{{ monthName(m.month) }}</span>
          </div>
        </div>

        <div class="mt-6 grid gap-3 sm:grid-cols-2">
          <div v-if="data.bestSavingMonth" class="bg-background/60 rounded-xl border p-3">
            <div class="text-muted-foreground text-xs">{{ t('analytics.wrapped.bestMonth') }}</div>
            <div class="text-base font-bold">{{ monthName(data.bestSavingMonth.month) }}</div>
            <div
              :class="
                cn(
                  'text-xs font-semibold tabular-nums',
                  data.bestSavingMonth.net >= 0 ? 'text-emerald-500' : 'text-rose-500',
                )
              "
            >
              {{
                maskAmountText({
                  text: `${data.bestSavingMonth.net >= 0 ? '+' : ''}${formatBaseCurrency(data.bestSavingMonth.net)}`,
                })
              }}
            </div>
          </div>
          <div v-if="data.highestSpendingMonth" class="bg-background/60 rounded-xl border p-3">
            <div class="text-muted-foreground text-xs">{{ t('analytics.wrapped.highestSpendMonth') }}</div>
            <div class="text-base font-bold">{{ monthName(data.highestSpendingMonth.month) }}</div>
            <div class="text-xs font-semibold text-rose-500 tabular-nums">
              {{ maskAmountText({ text: `-${formatBaseCurrency(data.highestSpendingMonth.expense)}` }) }}
            </div>
          </div>
        </div>
      </div>

      <!-- Top Categories Slide -->
      <div
        v-else-if="currentSlideKey === 'categories'"
        class="rounded-2xl border border-purple-500/30 bg-gradient-to-br from-purple-500/15 via-background to-fuchsia-500/10 p-8 shadow-lg"
      >
        <div class="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-purple-400">
          <WalletIcon class="size-4" />
          {{ t('analytics.wrapped.categoriesEyebrow') }}
        </div>
        <h2 class="text-3xl font-extrabold tracking-tight">{{ t('analytics.wrapped.categoriesTitle') }}</h2>
        <div class="mt-6 space-y-4">
          <div v-for="(cat, idx) in data.topCategories" :key="cat.name" class="space-y-1">
            <div class="flex items-center justify-between text-sm">
              <span class="font-semibold">
                {{ idx + 1 }}. {{ cat.name }}
                <span class="text-muted-foreground text-xs font-normal">({{ cat.percentage }}%)</span>
              </span>
              <span class="font-bold tabular-nums">
                {{ formatBaseCurrency(cat.total) }}
                <span
                  v-if="formatWorkHours(cat.total, { ignoreThreshold: true })"
                  class="text-muted-foreground ml-1 text-xs font-normal"
                >
                  (≈ {{ formatWorkHours(cat.total, { ignoreThreshold: true }) }})
                </span>
              </span>
            </div>
            <div class="bg-muted h-2.5 overflow-hidden rounded-full">
              <div
                class="h-full rounded-full transition-all"
                :style="{ width: `${Math.min(100, cat.percentage)}%`, backgroundColor: cat.color || '#a855f7' }"
              />
            </div>
          </div>
        </div>
      </div>

      <!-- Top Payees Slide -->
      <div
        v-else-if="currentSlideKey === 'payees'"
        class="rounded-2xl border border-amber-500/30 bg-gradient-to-br from-amber-500/15 via-background to-orange-500/10 p-8 shadow-lg"
      >
        <div class="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-amber-500">
          <StoreIcon class="size-4" />
          {{ t('analytics.wrapped.payeesEyebrow') }}
        </div>
        <h2 class="text-3xl font-extrabold tracking-tight">{{ t('analytics.wrapped.payeesTitle') }}</h2>
        <div class="mt-6 space-y-3">
          <div
            v-for="(payee, idx) in data.topPayees"
            :key="payee.name"
            class="bg-background/60 flex items-center justify-between rounded-xl border px-4 py-3"
          >
            <div>
              <div class="font-semibold">{{ idx + 1 }}. {{ payee.name }}</div>
              <div class="text-muted-foreground text-xs">
                {{ t('analytics.wrapped.visitCount', { count: payee.count }) }}
              </div>
            </div>
            <div class="text-base font-bold tabular-nums">{{ formatBaseCurrency(payee.total) }}</div>
          </div>
        </div>
      </div>

      <!-- Biggest Day & Largest Expense Slide -->
      <div
        v-else-if="currentSlideKey === 'biggest'"
        class="rounded-2xl border border-rose-500/30 bg-gradient-to-br from-rose-500/15 via-background to-pink-500/10 p-8 shadow-lg"
      >
        <div class="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-rose-500">
          <TrophyIcon class="size-4" />
          {{ t('analytics.wrapped.biggestEyebrow') }}
        </div>
        <h2 class="text-3xl font-extrabold tracking-tight">{{ t('analytics.wrapped.biggestTitle') }}</h2>
        <div class="mt-6 grid gap-4 sm:grid-cols-2">
          <div v-if="data.biggestSpendingDay" class="bg-background/60 rounded-xl border p-5">
            <div class="text-muted-foreground text-xs uppercase tracking-wider">
              {{ t('analytics.wrapped.biggestDay') }}
            </div>
            <div class="mt-2 text-2xl font-extrabold text-rose-500 tabular-nums">
              {{ formatBaseCurrency(data.biggestSpendingDay.total) }}
            </div>
            <div class="mt-1 text-sm font-medium">{{ fullDate(data.biggestSpendingDay.date) }}</div>
            <div class="text-muted-foreground text-xs">
              {{ t('analytics.wrapped.visitCount', { count: data.biggestSpendingDay.count }) }}
            </div>
          </div>

          <div v-if="data.largestExpense" class="bg-background/60 rounded-xl border p-5">
            <div class="text-muted-foreground text-xs uppercase tracking-wider">
              {{ t('analytics.wrapped.largestExpense') }}
            </div>
            <div class="mt-2 text-2xl font-extrabold text-rose-500 tabular-nums">
              {{ formatBaseCurrency(data.largestExpense.amount) }}
            </div>
            <div class="mt-1 truncate text-sm font-medium">{{ data.largestExpense.label }}</div>
            <div class="text-muted-foreground text-xs">
              {{ fullDate(data.largestExpense.date) }}
              <span v-if="data.largestExpense.categoryName"> · {{ data.largestExpense.categoryName }}</span>
            </div>
          </div>
        </div>
      </div>

      <!-- Receipts Slide -->
      <div
        v-else-if="currentSlideKey === 'receipts'"
        class="rounded-2xl border border-cyan-500/30 bg-gradient-to-br from-cyan-500/15 via-background to-teal-500/10 p-8 shadow-lg"
      >
        <div class="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-cyan-400">
          <ReceiptTextIcon class="size-4" />
          {{ t('analytics.wrapped.receiptsEyebrow') }}
        </div>
        <h2 class="text-3xl font-extrabold tracking-tight">
          {{ t('analytics.wrapped.receiptsTitle', { items: data.receipts.totalItems }) }}
        </h2>
        <p class="text-muted-foreground mt-1 text-sm">
          {{
            t('analytics.wrapped.receiptsSummary', {
              receipts: data.receipts.totalReceipts,
              discounts: formatBaseCurrency(data.receipts.totalDiscountsSaved),
            })
          }}
        </p>

        <div class="mt-6 grid gap-4 sm:grid-cols-2">
          <div v-if="data.receipts.topProduct" class="bg-background/60 rounded-xl border p-4">
            <div class="text-muted-foreground text-xs uppercase">{{ t('analytics.wrapped.topProduct') }}</div>
            <div class="mt-1 text-lg font-bold">{{ data.receipts.topProduct.name }}</div>
            <div class="text-muted-foreground mt-1 text-xs tabular-nums">
              {{ data.receipts.topProduct.itemCount }}× · {{ formatBaseCurrency(data.receipts.topProduct.totalSpent) }}
            </div>
          </div>
          <div v-if="data.receipts.topBrand" class="bg-background/60 rounded-xl border p-4">
            <div class="text-muted-foreground text-xs uppercase">{{ t('analytics.wrapped.topBrand') }}</div>
            <div class="mt-1 text-lg font-bold">{{ data.receipts.topBrand.name }}</div>
            <div class="text-muted-foreground mt-1 text-xs tabular-nums">
              {{ data.receipts.topBrand.itemCount }}× · {{ formatBaseCurrency(data.receipts.topBrand.totalSpent) }}
            </div>
          </div>
        </div>
      </div>

      <!-- Investments Slide -->
      <div
        v-else-if="currentSlideKey === 'investments'"
        class="rounded-2xl border border-blue-500/30 bg-gradient-to-br from-blue-500/15 via-background to-indigo-500/10 p-8 shadow-lg"
      >
        <div class="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-widest text-blue-400">
          <TrendingUpIcon class="size-4" />
          {{ t('analytics.wrapped.investmentsEyebrow') }}
        </div>
        <h2 class="text-3xl font-extrabold tracking-tight">{{ t('analytics.wrapped.investmentsTitle') }}</h2>
        <div class="mt-6 grid gap-4 sm:grid-cols-3">
          <div class="bg-background/60 rounded-xl border p-4">
            <div class="text-muted-foreground text-xs">{{ t('analytics.wrapped.netDeposits') }}</div>
            <div class="mt-1 text-xl font-bold text-blue-400 tabular-nums">
              {{ formatBaseCurrency(data.investments.netDeposits) }}
            </div>
          </div>
          <div class="bg-background/60 rounded-xl border p-4">
            <div class="text-muted-foreground text-xs">{{ t('analytics.wrapped.dividends') }}</div>
            <div class="mt-1 text-xl font-bold text-emerald-500 tabular-nums">
              {{ maskAmountText({ text: `+${formatBaseCurrency(data.investments.dividends)}` }) }}
            </div>
          </div>
          <div class="bg-background/60 rounded-xl border p-4">
            <div class="text-muted-foreground text-xs">{{ t('analytics.wrapped.tradeCount') }}</div>
            <div class="mt-1 text-xl font-bold tabular-nums">{{ data.investments.tradeCount }}</div>
          </div>
        </div>
        <p v-if="data.investments.topSecurity" class="text-muted-foreground mt-4 text-sm">
          {{
            t('analytics.wrapped.topSecurity', {
              symbol: data.investments.topSecurity.symbol,
              name: data.investments.topSecurity.name,
              count: data.investments.topSecurity.tradeCount,
            })
          }}
        </p>
      </div>

      <!-- Prev/Next buttons -->
      <div class="flex items-center justify-between">
        <Button variant="outline" :disabled="activeSlide === 0" @click="prevSlide">
          <ArrowLeftIcon class="mr-1 size-4" />
          {{ t('analytics.wrapped.prev') }}
        </Button>
        <span class="text-muted-foreground text-xs tabular-nums">{{ activeSlide + 1 }} / {{ slides.length }}</span>
        <Button :disabled="activeSlide >= slides.length - 1" @click="nextSlide">
          {{ t('analytics.wrapped.next') }}
          <ArrowRightIcon class="ml-1 size-4" />
        </Button>
      </div>
    </div>

    <!-- OVERVIEW GRID MODE -->
    <div v-else-if="data && viewMode === 'grid'" class="grid gap-4 md:grid-cols-2">
      <Card class="p-5 md:col-span-2">
        <div class="grid gap-4 sm:grid-cols-4">
          <div>
            <div class="text-muted-foreground text-xs">{{ t('analytics.wrapped.totalIncome') }}</div>
            <div class="mt-1 text-2xl font-bold text-emerald-500 tabular-nums">
              {{ maskAmountText({ text: `+${formatBaseCurrency(data.totalIncome)}` }) }}
            </div>
          </div>
          <div>
            <div class="text-muted-foreground text-xs">{{ t('analytics.wrapped.totalExpense') }}</div>
            <div class="mt-1 text-2xl font-bold text-rose-500 tabular-nums">
              {{ maskAmountText({ text: `-${formatBaseCurrency(data.totalExpense)}` }) }}
            </div>
            <div
              v-if="formatWorkHours(data.totalExpense, { ignoreThreshold: true, includeDays: true })"
              class="text-muted-foreground mt-0.5 text-[11px] tabular-nums"
            >
              ≈ {{ formatWorkHours(data.totalExpense, { ignoreThreshold: true, includeDays: true }) }}
            </div>
          </div>
          <div>
            <div class="text-muted-foreground text-xs">{{ t('analytics.wrapped.savingsRate') }}</div>
            <div class="mt-1 text-2xl font-bold tabular-nums">{{ data.savingsRate }}%</div>
          </div>
          <div>
            <div class="text-muted-foreground text-xs">{{ t('analytics.wrapped.noSpendTitle', { days: data.noSpendDays }) }}</div>
            <div class="mt-1 text-2xl font-bold tabular-nums">{{ data.noSpendDays }} / {{ data.daysInPeriod }}</div>
          </div>
        </div>
      </Card>

      <Card class="p-5">
        <h3 class="mb-3 font-semibold">{{ t('analytics.wrapped.categoriesTitle') }}</h3>
        <div class="space-y-3">
          <div v-for="(cat, idx) in data.topCategories" :key="cat.name" class="space-y-1">
            <div class="flex justify-between text-sm">
              <span>{{ idx + 1 }}. {{ cat.name }}</span>
              <span class="font-semibold tabular-nums">
                {{ formatBaseCurrency(cat.total) }} ({{ cat.percentage }}%)
                <span
                  v-if="formatWorkHours(cat.total, { ignoreThreshold: true })"
                  class="text-muted-foreground ml-1 text-xs font-normal"
                >
                  ≈ {{ formatWorkHours(cat.total, { ignoreThreshold: true }) }}
                </span>
              </span>
            </div>
            <div class="bg-muted h-2 overflow-hidden rounded-full">
              <div
                class="h-full rounded-full"
                :style="{ width: `${Math.min(100, cat.percentage)}%`, backgroundColor: cat.color || '#a855f7' }"
              />
            </div>
          </div>
        </div>
      </Card>

      <Card class="p-5">
        <h3 class="mb-3 font-semibold">{{ t('analytics.wrapped.payeesTitle') }}</h3>
        <div class="space-y-2">
          <div v-for="(payee, idx) in data.topPayees" :key="payee.name" class="flex justify-between text-sm">
            <span>{{ idx + 1 }}. {{ payee.name }} ({{ payee.count }}×)</span>
            <span class="font-semibold tabular-nums">{{ formatBaseCurrency(payee.total) }}</span>
          </div>
        </div>
      </Card>

      <Card v-if="data.receipts.totalItems > 0" class="p-5">
        <h3 class="mb-2 font-semibold">{{ t('analytics.wrapped.receiptsEyebrow') }}</h3>
        <p class="text-sm">
          {{ t('analytics.wrapped.receiptsTitle', { items: data.receipts.totalItems }) }}
        </p>
        <p class="text-muted-foreground mt-1 text-xs">
          {{
            t('analytics.wrapped.receiptsSummary', {
              receipts: data.receipts.totalReceipts,
              discounts: formatBaseCurrency(data.receipts.totalDiscountsSaved),
            })
          }}
        </p>
      </Card>

      <Card
        v-if="
          data.investments.tradeCount > 0 ||
          data.investments.deposits > 0 ||
          data.investments.withdrawals > 0 ||
          data.investments.dividends > 0
        "
        class="p-5"
      >
        <h3 class="mb-2 font-semibold">{{ t('analytics.wrapped.investmentsTitle') }}</h3>
        <div class="space-y-1 text-sm tabular-nums">
          <div>{{ t('analytics.wrapped.netDeposits') }}: {{ formatBaseCurrency(data.investments.netDeposits) }}</div>
          <div>{{ t('analytics.wrapped.dividends') }}: {{ maskAmountText({ text: `+${formatBaseCurrency(data.investments.dividends)}` }) }}</div>
          <div>{{ t('analytics.wrapped.tradeCount') }}: {{ data.investments.tradeCount }}</div>
        </div>
      </Card>
    </div>
  </div>
</template>
