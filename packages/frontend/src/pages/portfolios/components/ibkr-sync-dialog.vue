<script setup lang="ts">
import {
  deleteIbkrSyncConnection,
  getIbkrSyncConnection,
  runIbkrSync,
  upsertIbkrSyncConnection,
} from '@/api/portfolios';
import ResponsiveAlertDialog from '@/components/common/responsive-alert-dialog.vue';
import ResponsiveDialog from '@/components/common/responsive-dialog.vue';
import UiButton from '@/components/lib/ui/button/Button.vue';
import { Label } from '@/components/lib/ui/label';
import { Switch } from '@/components/lib/ui/switch';
import { getErrorMessage } from '@/common/utils/error-message';
import { invalidatePortfolioState } from '@/composable/data-queries/invalidate-portfolio-state';
import type { IbkrSyncConnectionInfo, IbkrSyncSummary } from '@bt/shared/types';
import { useQueryClient } from '@tanstack/vue-query';
import { RefreshCwIcon, Trash2Icon } from '@lucide/vue';
import { toast } from 'vue-sonner';
import { ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';

const props = defineProps<{
  portfolioId: string;
}>();

const emit = defineEmits<{
  synced: [];
}>();

const isOpen = defineModel<boolean>('open', { default: false });

const { t } = useI18n();
const queryClient = useQueryClient();

const isLoading = ref(false);
const isSaving = ref(false);
const isSyncing = ref(false);
const isDeleting = ref(false);
const showDisconnectConfirm = ref(false);

const connection = ref<IbkrSyncConnectionInfo | null>(null);
const queryId = ref('');
const flexToken = ref('');
const autoSyncEnabled = ref(true);
const latestSummary = ref<IbkrSyncSummary | null>(null);

const loadConnection = async () => {
  isLoading.value = true;
  try {
    const data = await getIbkrSyncConnection({ portfolioId: props.portfolioId });
    connection.value = data;
    queryId.value = data?.queryId ?? '';
    autoSyncEnabled.value = data?.autoSyncEnabled ?? true;
    flexToken.value = '';
    latestSummary.value = data?.lastSyncSummary ?? null;
  } catch (error) {
    toast.error(getErrorMessage(error, t('portfolioDetail.ibkrSync.loadFailed')));
  } finally {
    isLoading.value = false;
  }
};

watch(isOpen, (open) => {
  if (open) {
    void loadConnection();
  }
});

const handleSave = async (): Promise<boolean> => {
  if (!queryId.value.trim()) {
    toast.error(t('portfolioDetail.ibkrSync.queryIdRequired'));
    return false;
  }
  if (!connection.value && !flexToken.value.trim()) {
    toast.error(t('portfolioDetail.ibkrSync.tokenRequired'));
    return false;
  }

  isSaving.value = true;
  try {
    connection.value = await upsertIbkrSyncConnection({
      portfolioId: props.portfolioId,
      payload: {
        queryId: queryId.value.trim(),
        ...(flexToken.value.trim() ? { flexToken: flexToken.value.trim() } : {}),
        autoSyncEnabled: autoSyncEnabled.value,
      },
    });
    flexToken.value = '';
    toast.success(t('portfolioDetail.ibkrSync.saved'));
    return true;
  } catch (error) {
    toast.error(getErrorMessage(error, t('portfolioDetail.ibkrSync.saveFailed')));
    return false;
  } finally {
    isSaving.value = false;
  }
};

const handleSyncNow = async () => {
  const isDirty =
    !connection.value ||
    queryId.value.trim() !== connection.value.queryId ||
    Boolean(flexToken.value.trim()) ||
    autoSyncEnabled.value !== connection.value.autoSyncEnabled;
  if (isDirty) {
    const saved = await handleSave();
    if (!saved) return;
  }

  isSyncing.value = true;
  try {
    const result = await runIbkrSync({ portfolioId: props.portfolioId });
    connection.value = result.connection;
    latestSummary.value = result.summary;
    await invalidatePortfolioState({ queryClient });
    emit('synced');
    toast.success(
      t('portfolioDetail.ibkrSync.syncSuccess', {
        trades: result.summary.tradesImported,
        cash: result.summary.cashTransactionsImported,
        fx: result.summary.fxImported,
      }),
    );
  } catch (error) {
    toast.error(getErrorMessage(error, t('portfolioDetail.ibkrSync.syncFailed')));
    await loadConnection();
  } finally {
    isSyncing.value = false;
  }
};

const handleDisconnect = async () => {
  showDisconnectConfirm.value = false;
  isDeleting.value = true;
  try {
    await deleteIbkrSyncConnection({ portfolioId: props.portfolioId });
    connection.value = null;
    queryId.value = '';
    flexToken.value = '';
    autoSyncEnabled.value = true;
    latestSummary.value = null;
    toast.success(t('portfolioDetail.ibkrSync.disconnected'));
  } catch (error) {
    toast.error(getErrorMessage(error, t('portfolioDetail.ibkrSync.disconnectFailed')));
  } finally {
    isDeleting.value = false;
  }
};
</script>

<template>
  <ResponsiveDialog v-model:open="isOpen">
    <template #title>{{ $t('portfolioDetail.ibkrSync.title') }}</template>
    <template #description>{{ $t('portfolioDetail.ibkrSync.description') }}</template>

    <div v-if="isLoading" class="text-muted-foreground py-6 text-center text-sm">
      {{ $t('portfolioDetail.loading') }}
    </div>

    <div v-else class="grid gap-4">
      <div class="bg-muted/50 text-muted-foreground rounded-lg border p-3 text-xs leading-relaxed">
        <p class="text-foreground mb-1 font-medium">{{ $t('portfolioDetail.ibkrSync.setupTitle') }}</p>
        <p>{{ $t('portfolioDetail.ibkrSync.setupSteps') }}</p>
      </div>

      <div class="grid gap-2">
        <Label for="ibkr-query-id">{{ $t('portfolioDetail.ibkrSync.queryIdLabel') }}</Label>
        <input
          id="ibkr-query-id"
          v-model="queryId"
          type="text"
          :placeholder="$t('portfolioDetail.ibkrSync.queryIdPlaceholder')"
          autocomplete="off"
          class="border-input bg-input-background placeholder:text-muted-foreground focus-visible:ring-ring/25 flex h-9 w-full rounded-md border px-3 py-2 text-sm focus-visible:ring-[3px] focus-visible:outline-hidden"
        />
      </div>

      <div class="grid gap-2">
        <Label for="ibkr-flex-token">{{ $t('portfolioDetail.ibkrSync.tokenLabel') }}</Label>
        <input
          id="ibkr-flex-token"
          v-model="flexToken"
          type="password"
          :placeholder="
            connection?.hasToken
              ? $t('portfolioDetail.ibkrSync.tokenSavedPlaceholder')
              : $t('portfolioDetail.ibkrSync.tokenPlaceholder')
          "
          autocomplete="off"
          class="border-input bg-input-background placeholder:text-muted-foreground focus-visible:ring-ring/25 flex h-9 w-full rounded-md border px-3 py-2 text-sm focus-visible:ring-[3px] focus-visible:outline-hidden"
        />
      </div>

      <div class="flex items-center justify-between gap-3 rounded-lg border p-3">
        <div class="grid gap-0.5">
          <Label for="ibkr-auto-sync" class="text-sm font-medium">
            {{ $t('portfolioDetail.ibkrSync.autoSyncLabel') }}
          </Label>
          <span class="text-muted-foreground text-xs">
            {{ $t('portfolioDetail.ibkrSync.autoSyncHint') }}
          </span>
        </div>
        <Switch id="ibkr-auto-sync" v-model="autoSyncEnabled" />
      </div>

      <div v-if="connection?.lastSyncAt" class="rounded-lg border p-3 text-xs">
        <div class="flex items-center justify-between gap-2">
          <span class="text-muted-foreground">{{ $t('portfolioDetail.ibkrSync.lastSync') }}</span>
          <span
            :class="
              connection.lastSyncStatus === 'error'
                ? 'text-destructive-text font-medium'
                : 'text-foreground font-medium'
            "
          >
            {{ new Date(connection.lastSyncAt).toLocaleString() }}
          </span>
        </div>
        <p v-if="connection.lastSyncError" class="text-destructive-text mt-1.5">
          {{ connection.lastSyncError }}
        </p>
        <p v-else-if="latestSummary" class="text-muted-foreground mt-1.5">
          {{
            $t('portfolioDetail.ibkrSync.summaryLine', {
              trades: latestSummary.tradesImported,
              cash: latestSummary.cashTransactionsImported,
              fx: latestSummary.fxImported,
              reconciled: latestSummary.cashBalancesReconciled,
            })
          }}
        </p>
        <ul v-if="latestSummary?.warnings?.length" class="text-warning-text mt-1.5 list-disc space-y-0.5 pl-4">
          <li v-for="(warning, idx) in latestSummary.warnings" :key="idx">{{ warning }}</li>
        </ul>
      </div>

      <div class="flex flex-wrap items-center justify-between gap-2 pt-2">
        <UiButton
          v-if="connection"
          variant="ghost"
          size="sm"
          class="text-destructive-text"
          :disabled="isDeleting || isSyncing"
          @click="showDisconnectConfirm = true"
        >
          <Trash2Icon class="size-4" />
          {{ $t('portfolioDetail.ibkrSync.disconnect') }}
        </UiButton>
        <div class="ml-auto flex items-center gap-2">
          <UiButton variant="outline" size="sm" :disabled="isSaving || isSyncing" @click="handleSave">
            {{ $t('portfolioDetail.ibkrSync.save') }}
          </UiButton>
          <UiButton size="sm" :disabled="isSyncing || isSaving" @click="handleSyncNow">
            <RefreshCwIcon :class="['size-4', isSyncing && 'animate-spin']" />
            {{ isSyncing ? $t('portfolioDetail.ibkrSync.syncing') : $t('portfolioDetail.ibkrSync.syncNow') }}
          </UiButton>
        </div>
      </div>
    </div>
  </ResponsiveDialog>

  <ResponsiveAlertDialog
    v-model:open="showDisconnectConfirm"
    confirm-variant="destructive"
    :confirm-label="$t('portfolioDetail.ibkrSync.disconnect')"
    @confirm="handleDisconnect"
  >
    <template #title>{{ $t('portfolioDetail.ibkrSync.disconnect') }}</template>
    <template #description>{{ $t('portfolioDetail.ibkrSync.description') }}</template>
  </ResponsiveAlertDialog>
</template>
