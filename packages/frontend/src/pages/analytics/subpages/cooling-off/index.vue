<script setup lang="ts">
import {
  createCoolingOffItem,
  deleteCoolingOffItem,
  listCoolingOffItems,
  resolveCoolingOffItem,
} from '@/api/cooling-off';
import ResponsiveAlertDialog from '@/components/common/responsive-alert-dialog.vue';
import InputField from '@/components/fields/input-field.vue';
import { Button } from '@/components/lib/ui/button';
import { Callout } from '@/components/lib/ui/callout';
import { Card } from '@/components/lib/ui/card';
import { useExchangeRates } from '@/composable/data-queries/currencies';
import { notifyMutationError } from '@/composable/data-queries/use-invalidating-mutation';
import { useFormatCurrency } from '@/composable/formatters';
import { useWorkHours } from '@/composable/use-work-hours';
import { ROUTES_NAMES } from '@/routes';
import { useMutation, useQuery, useQueryClient } from '@tanstack/vue-query';
import {
  CheckCircle2Icon,
  ClockIcon,
  HourglassIcon,
  ShieldCheckIcon,
  ShoppingBagIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from '@lucide/vue';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';

const { t } = useI18n();
const router = useRouter();
const { formatBaseCurrency, formatAmountByCurrencyCode } = useFormatCurrency();
const { formatWorkHours } = useWorkHours();
const { convert: convertCurrency } = useExchangeRates();
const queryClient = useQueryClient();

const name = ref('');
const amount = ref<number | string>('');
const waitHours = ref(48);
const note = ref('');
const nowMs = ref(Date.now());
const confirmDeleteId = ref<string | null>(null);

let ticker: ReturnType<typeof setInterval> | null = null;
onMounted(() => {
  ticker = setInterval(() => {
    nowMs.value = Date.now();
  }, 30_000);
});
onBeforeUnmount(() => {
  if (ticker) clearInterval(ticker);
});

const { data, isPending, isError, refetch } = useQuery({
  queryKey: ['cooling-off'],
  queryFn: listCoolingOffItems,
});

const invalidate = () => queryClient.invalidateQueries({ queryKey: ['cooling-off'] });

const createMutation = useMutation({
  mutationFn: createCoolingOffItem,
  onSuccess: () => {
    name.value = '';
    amount.value = '';
    note.value = '';
    invalidate();
  },
  onError: (error) => notifyMutationError({ error, fallbackKey: 'errors.api.unexpectedError' }),
});

const resolveMutation = useMutation({
  mutationFn: resolveCoolingOffItem,
  onSuccess: invalidate,
  onError: (error) => notifyMutationError({ error, fallbackKey: 'errors.api.unexpectedError' }),
});

const deleteMutation = useMutation({
  mutationFn: deleteCoolingOffItem,
  onSuccess: invalidate,
  onError: (error) => notifyMutationError({ error, fallbackKey: 'errors.api.unexpectedError' }),
});

const openInSimulator = (item: { name: string; amount: number; currencyCode: string }) => {
  const baseCurrency = data.value?.currencyCode;
  let simAmount = item.amount;
  if (baseCurrency && item.currencyCode !== baseCurrency) {
    const converted = convertCurrency({
      amount: item.amount,
      from: item.currencyCode,
      to: baseCurrency,
    });
    if (converted !== null) simAmount = converted;
  }
  router.push({
    name: ROUTES_NAMES.analyticsSimulator,
    query: {
      name: item.name,
      amount: String(simAmount),
    },
  });
};

const isFormValid = computed(() => {
  const numAmount = Number(amount.value);
  return name.value.trim().length > 0 && Number.isFinite(numAmount) && numAmount > 0;
});

const handleAdd = () => {
  if (!isFormValid.value) return;
  const numAmount = Number(amount.value);
  createMutation.mutate({
    name: name.value.trim(),
    amount: numAmount,
    waitHours: waitHours.value,
    note: note.value.trim() || null,
  });
};

const confirmDelete = () => {
  if (!confirmDeleteId.value) return;
  const id = confirmDeleteId.value;
  confirmDeleteId.value = null;
  deleteMutation.mutate({ id });
};

const waitingItems = computed(() =>
  (data.value?.items ?? []).filter((i) => i.status === 'waiting'),
);
const historyItems = computed(() =>
  (data.value?.items ?? []).filter((i) => i.status !== 'waiting'),
);

const formatCountdown = (unlockAt: string): { unlocked: boolean; label: string } => {
  const diffMs = new Date(unlockAt).getTime() - nowMs.value;
  if (diffMs <= 0) return { unlocked: true, label: t('analytics.coolingOff.ready') };
  const totalMins = Math.ceil(diffMs / 60_000);
  const hrs = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  return { unlocked: false, label: `${hrs}h ${mins}m` };
};
</script>

<template>
  <div class="space-y-5">
    <div v-if="isPending && !data" class="grid grid-cols-1 gap-4 sm:grid-cols-3">
      <div v-for="n in 3" :key="n" class="border-border bg-card h-24 animate-pulse rounded-lg border" />
    </div>

    <Callout v-else-if="isError" variant="warning">
      <div class="flex items-center justify-between gap-3">
        <span class="flex items-center gap-2">
          <TriangleAlertIcon class="size-4" />
          {{ $t('analytics.coolingOff.loadError') }}
        </span>
        <Button size="sm" variant="outline" @click="refetch()">
          {{ $t('common.actions.retry') }}
        </Button>
      </div>
    </Callout>

    <template v-if="data">
      <!-- Summary KPI Cards -->
      <div class="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Card class="p-4">
          <div class="text-muted-foreground text-xs">{{ $t('analytics.coolingOff.kpi.saved') }}</div>
          <div class="text-app-income-color mt-1 text-xl font-bold">
            {{ formatBaseCurrency(data.summary.savedTotalAmount) }}
          </div>
          <div class="text-muted-foreground mt-0.5 text-xs">
            {{ $t('analytics.coolingOff.kpi.skippedCount', { count: data.summary.skippedCount }) }}
            <span v-if="formatWorkHours(data.summary.savedTotalAmount)">
              · {{ formatWorkHours(data.summary.savedTotalAmount) }}
            </span>
          </div>
        </Card>

        <Card class="p-4">
          <div class="text-muted-foreground text-xs">{{ $t('analytics.coolingOff.kpi.locked') }}</div>
          <div class="mt-1 text-xl font-bold">
            {{ formatBaseCurrency(data.summary.activeTotalAmount) }}
          </div>
          <div class="text-muted-foreground mt-0.5 text-xs">
            {{ $t('analytics.coolingOff.kpi.activeCount', { count: data.summary.activeCount }) }}
          </div>
        </Card>

        <Card class="p-4">
          <div class="text-muted-foreground text-xs">{{ $t('analytics.coolingOff.kpi.resistance') }}</div>
          <div class="mt-1 text-xl font-bold">
            {{ data.summary.resistanceRatePct !== null ? `${data.summary.resistanceRatePct}%` : '—' }}
          </div>
          <div class="text-muted-foreground mt-0.5 text-xs">
            {{ $t('analytics.coolingOff.kpi.boughtCount', { count: data.summary.boughtCount }) }}
          </div>
        </Card>
      </div>

      <!-- Add to Cooling-Off Chamber -->
      <Card class="space-y-3 p-4">
        <h3 class="text-sm font-semibold">{{ $t('analytics.coolingOff.form.title') }}</h3>
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-12 sm:items-end">
          <InputField
            v-model="name"
            type="text"
            size="sm"
            class="sm:col-span-4"
            :label="$t('analytics.coolingOff.form.name')"
            :placeholder="$t('analytics.coolingOff.form.namePlaceholder')"
          />
          <InputField
            v-model="amount"
            type="number"
            size="sm"
            only-positive
            class="sm:col-span-3"
            :label="$t('analytics.coolingOff.form.amount')"
          />
          <div class="space-y-1 sm:col-span-3">
            <div class="text-muted-foreground text-xs font-medium">
              {{ $t('analytics.coolingOff.form.waitHours') }}
            </div>
            <div class="bg-muted inline-flex w-full rounded-md p-0.5 text-xs">
              <button
                v-for="hrs in [24, 48, 72]"
                :key="hrs"
                type="button"
                class="flex-1 rounded px-2 py-1.5 font-medium transition-colors"
                :class="waitHours === hrs ? 'bg-background text-foreground shadow-xs' : 'text-muted-foreground'"
                @click="waitHours = hrs"
              >
                {{ hrs }}h
              </button>
            </div>
          </div>
          <div class="sm:col-span-2">
            <Button
              class="w-full"
              size="sm"
              :disabled="!isFormValid || createMutation.isPending.value"
              @click="handleAdd"
            >
              <HourglassIcon class="mr-1.5 size-3.5" />
              {{ $t('analytics.coolingOff.form.add') }}
            </Button>
          </div>
        </div>
        <InputField
          v-model="note"
          type="text"
          size="sm"
          :label="$t('analytics.coolingOff.form.note')"
          :placeholder="$t('analytics.coolingOff.form.notePlaceholder')"
        />
      </Card>

      <!-- Active Waiting Queue -->
      <div class="space-y-3">
        <h3 class="text-sm font-semibold">{{ $t('analytics.coolingOff.activeTitle') }}</h3>

        <Card v-if="!waitingItems.length" class="text-muted-foreground p-6 text-center text-sm">
          {{ $t('analytics.coolingOff.emptyActive') }}
        </Card>

        <div v-else class="grid grid-cols-1 gap-3 md:grid-cols-2">
          <Card v-for="item in waitingItems" :key="item.id" class="space-y-3 p-4">
            <div class="flex items-start justify-between gap-2">
              <div>
                <div class="font-semibold">{{ item.name }}</div>
                <div class="text-muted-foreground text-xs">
                  {{ formatAmountByCurrencyCode({ amount: item.amount, currencyCode: item.currencyCode }) }}
                  <span v-if="item.currencyCode === data.currencyCode && formatWorkHours(item.amount)">
                    · {{ formatWorkHours(item.amount) }}
                  </span>
                </div>
              </div>
              <span
                class="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium"
                :class="
                  formatCountdown(item.unlockAt).unlocked
                    ? 'bg-emerald-500/15 text-emerald-400'
                    : 'bg-amber-500/15 text-amber-400'
                "
              >
                <ClockIcon class="size-3" />
                {{ formatCountdown(item.unlockAt).label }}
              </span>
            </div>

            <p v-if="item.note" class="text-muted-foreground text-xs">{{ item.note }}</p>

            <div class="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="default"
                :disabled="resolveMutation.isPending.value"
                @click="resolveMutation.mutate({ id: item.id, status: 'skipped' })"
              >
                <ShieldCheckIcon class="mr-1 size-3.5" />
                {{ $t('analytics.coolingOff.actions.skip') }}
              </Button>
              <Button
                size="sm"
                variant="outline"
                :disabled="!formatCountdown(item.unlockAt).unlocked || resolveMutation.isPending.value"
                @click="resolveMutation.mutate({ id: item.id, status: 'bought' })"
              >
                <ShoppingBagIcon class="mr-1 size-3.5" />
                {{ $t('analytics.coolingOff.actions.buy') }}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                @click="openInSimulator(item)"
              >
                {{ $t('analytics.coolingOff.actions.checkImpact') }}
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                class="ml-auto"
                :disabled="deleteMutation.isPending.value"
                @click="confirmDeleteId = item.id"
              >
                <Trash2Icon class="size-3.5" />
              </Button>
            </div>
          </Card>
        </div>
      </div>

      <!-- History -->
      <Card v-if="historyItems.length" class="space-y-2 p-4">
        <h3 class="text-sm font-semibold">{{ $t('analytics.coolingOff.historyTitle') }}</h3>
        <div class="divide-border divide-y text-xs">
          <div
            v-for="item in historyItems"
            :key="item.id"
            class="flex items-center justify-between gap-3 py-2"
          >
            <div class="flex items-center gap-2 truncate">
              <CheckCircle2Icon
                v-if="item.status === 'skipped'"
                class="text-app-income-color size-4 shrink-0"
              />
              <ShoppingBagIcon v-else class="text-muted-foreground size-4 shrink-0" />
              <span class="truncate font-medium">{{ item.name }}</span>
              <span class="text-muted-foreground">
                ({{ item.status === 'skipped' ? $t('analytics.coolingOff.statusSkipped') : $t('analytics.coolingOff.statusBought') }})
              </span>
            </div>
            <div class="flex items-center gap-2">
              <span class="font-semibold">
                {{ formatAmountByCurrencyCode({ amount: item.amount, currencyCode: item.currencyCode }) }}
              </span>
              <Button
                size="icon-sm"
                variant="ghost"
                :disabled="deleteMutation.isPending.value"
                @click="confirmDeleteId = item.id"
              >
                <Trash2Icon class="size-3.5" />
              </Button>
            </div>
          </div>
        </div>
      </Card>
    </template>

    <ResponsiveAlertDialog
      :open="Boolean(confirmDeleteId)"
      confirm-variant="destructive"
      :confirm-disabled="deleteMutation.isPending.value"
      @update:open="(val) => { if (!val) confirmDeleteId = null; }"
      @confirm="confirmDelete"
    >
      <template #title>{{ $t('analytics.coolingOff.confirmDeleteTitle') }}</template>
      <template #description>{{ $t('analytics.coolingOff.confirmDeleteDescription') }}</template>
    </ResponsiveAlertDialog>
  </div>
</template>
