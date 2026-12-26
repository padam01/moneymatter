<script lang="ts" setup>
import {
  attachPendingEmailReceipt,
  dismissAllPendingEmailReceipts,
  dismissPendingEmailReceipt,
  loadPendingEmailReceiptFile,
  loadPendingEmailReceipts,
  searchEmailInboxTransactions,
} from '@/api/receipt-items';
import { VUE_QUERY_GLOBAL_PREFIXES } from '@/common/const';
import ResponsiveAlertDialog from '@/components/common/responsive-alert-dialog.vue';
import InputField from '@/components/fields/input-field.vue';
import { Button } from '@/components/lib/ui/button';
import * as Dialog from '@/components/lib/ui/dialog';
import { PillTabs, type PillTabItem } from '@/components/lib/ui/pill-tabs';
import { StatusBadge } from '@/components/lib/ui/status-badge';
import { useNotificationCenter } from '@/components/notification-center';
import { maskAmountText } from '@/js/helpers/formatters';
import type { EmailReceiptCandidateMatch, EmailReceiptStatus, PendingEmailReceiptModel } from '@bt/shared/types';
import {
  CheckIcon,
  DownloadIcon,
  ExternalLinkIcon,
  EyeIcon,
  FileTextIcon,
  ImageIcon,
  InboxIcon,
  LinkIcon,
  LoaderCircleIcon,
  SearchIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from '@lucide/vue';
import { useQuery, useQueryClient } from '@tanstack/vue-query';
import { computed, onBeforeUnmount, ref } from 'vue';
import { useI18n } from 'vue-i18n';

const emit = defineEmits<{
  openTransaction: [transactionId: string];
}>();

const { t } = useI18n();
const queryClient = useQueryClient();
const { addErrorNotification, addSuccessNotification } = useNotificationCenter();

const activeStatus = ref<EmailReceiptStatus>('pending');
const busyReceiptId = ref<string | null>(null);
const busyTxId = ref<string | null>(null);
const isDismissingAll = ref(false);
const showDismissAllConfirm = ref(false);

const statusTabs = computed<PillTabItem[]>(() => [
  { value: 'pending', label: t('analytics.receiptItems.inbox.statusPending') },
  { value: 'attached', label: t('analytics.receiptItems.inbox.statusAttached') },
  { value: 'dismissed', label: t('analytics.receiptItems.inbox.statusDismissed') },
]);

const { data: receipts, isPending } = useQuery({
  queryKey: computed(() => ['email-receipt-inbox', activeStatus.value]),
  queryFn: () => loadPendingEmailReceipts({ status: activeStatus.value }),
});

// Manual search drawer per receipt row
const searchOpenReceiptId = ref<string | null>(null);
const searchQuery = ref('');
const searchResults = ref<EmailReceiptCandidateMatch[]>([]);
const isSearching = ref(false);
let searchTimer: number | null = null;

// Preview dialog state
const previewOpen = ref(false);
const previewReceipt = ref<PendingEmailReceiptModel | null>(null);
const previewUrl = ref<string | null>(null);
const isPreviewLoading = ref(false);

const revokePreviewUrl = () => {
  if (previewUrl.value) {
    URL.revokeObjectURL(previewUrl.value);
    previewUrl.value = null;
  }
};

onBeforeUnmount(() => {
  revokePreviewUrl();
  if (searchTimer !== null) window.clearTimeout(searchTimer);
});

const invalidateInbox = async () => {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: ['email-receipt-inbox'] }),
    queryClient.invalidateQueries({ queryKey: ['receipt-unprocessed-attachments'] }),
  ]);
};

const formatSize = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

const formatMoney = ({ value, currencyCode }: { value: number; currencyCode: string }): string =>
  maskAmountText({
    text: `${new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value)} ${currencyCode}`,
  });

const formatDateTime = (iso: string): string => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

const reasonLabel = (reason: EmailReceiptCandidateMatch['matchReasons'][number]): string => {
  switch (reason) {
    case 'exact_amount':
      return t('analytics.receiptItems.inbox.reasonExactAmount');
    case 'near_amount':
      return t('analytics.receiptItems.inbox.reasonNearAmount');
    case 'store_match':
      return t('analytics.receiptItems.inbox.reasonStoreMatch');
    case 'date_close':
      return t('analytics.receiptItems.inbox.reasonDateClose');
  }
};

let previewRequestSeq = 0;

const openPreview = async (receipt: PendingEmailReceiptModel) => {
  const requestId = ++previewRequestSeq;
  revokePreviewUrl();
  previewReceipt.value = receipt;
  previewOpen.value = true;
  isPreviewLoading.value = true;
  try {
    const blob = await loadPendingEmailReceiptFile({ id: receipt.id, mimeType: receipt.mimeType });
    const url = URL.createObjectURL(blob);
    if (requestId !== previewRequestSeq || !previewOpen.value || previewReceipt.value?.id !== receipt.id) {
      URL.revokeObjectURL(url);
      return;
    }
    revokePreviewUrl();
    previewUrl.value = url;
  } catch (err) {
    if (requestId === previewRequestSeq && previewOpen.value && previewReceipt.value?.id === receipt.id) {
      addErrorNotification(err instanceof Error ? err.message : t('analytics.receiptItems.inbox.previewFailed'));
      previewOpen.value = false;
    }
  } finally {
    if (requestId === previewRequestSeq) {
      isPreviewLoading.value = false;
    }
  }
};

const handlePreviewOpenChange = (next: boolean) => {
  previewOpen.value = next;
  if (!next) {
    previewRequestSeq += 1;
    revokePreviewUrl();
    previewReceipt.value = null;
    isPreviewLoading.value = false;
  }
};

const downloadPreviewFile = () => {
  if (!previewUrl.value || !previewReceipt.value) return;
  const link = document.createElement('a');
  link.href = previewUrl.value;
  link.download = previewReceipt.value.filename;
  link.click();
};

let searchRequestSeq = 0;

const runSearch = async ({ query, aroundDate }: { query: string; aroundDate?: string }) => {
  const requestId = ++searchRequestSeq;
  isSearching.value = true;
  try {
    const results = await searchEmailInboxTransactions({ query, aroundDate });
    if (requestId !== searchRequestSeq) return;
    searchResults.value = results;
  } catch (err) {
    if (requestId === searchRequestSeq) {
      addErrorNotification(err instanceof Error ? err.message : t('analytics.receiptItems.inbox.searchFailed'));
    }
  } finally {
    if (requestId === searchRequestSeq) {
      isSearching.value = false;
    }
  }
};

const toggleManualSearch = (receipt: PendingEmailReceiptModel) => {
  if (searchOpenReceiptId.value === receipt.id) {
    searchOpenReceiptId.value = null;
    searchQuery.value = '';
    searchResults.value = [];
    return;
  }
  searchOpenReceiptId.value = receipt.id;
  searchQuery.value = '';
  void runSearch({ query: '', aroundDate: receipt.emailDate });
};

const handleSearchInput = ({ value, aroundDate }: { value: string; aroundDate: string }) => {
  searchQuery.value = value;
  if (searchTimer !== null) window.clearTimeout(searchTimer);
  searchTimer = window.setTimeout(() => {
    void runSearch({ query: value, aroundDate });
  }, 250);
};

const handleAttach = async ({ receiptId, transactionId }: { receiptId: string; transactionId: string }) => {
  busyReceiptId.value = receiptId;
  busyTxId.value = transactionId;
  try {
    await attachPendingEmailReceipt({ id: receiptId, transactionId, triggerExtract: false });
    addSuccessNotification(t('analytics.receiptItems.inbox.attachedSuccess'));
    if (searchOpenReceiptId.value === receiptId) {
      searchOpenReceiptId.value = null;
    }
    await Promise.all([
      invalidateInbox(),
      queryClient.invalidateQueries({ queryKey: [VUE_QUERY_GLOBAL_PREFIXES.transactionChange] }),
    ]);
  } catch (err) {
    addErrorNotification(err instanceof Error ? err.message : t('analytics.receiptItems.inbox.attachFailed'));
  } finally {
    busyReceiptId.value = null;
    busyTxId.value = null;
  }
};

const handleDismiss = async (receiptId: string) => {
  busyReceiptId.value = receiptId;
  try {
    await dismissPendingEmailReceipt({ id: receiptId });
    addSuccessNotification(t('analytics.receiptItems.inbox.dismissedSuccess'));
    await invalidateInbox();
  } catch (err) {
    addErrorNotification(err instanceof Error ? err.message : t('analytics.receiptItems.inbox.dismissFailed'));
  } finally {
    busyReceiptId.value = null;
  }
};

const handleDismissAll = async () => {
  if (!receipts.value?.length) return;
  showDismissAllConfirm.value = false;
  isDismissingAll.value = true;
  try {
    await dismissAllPendingEmailReceipts();
    addSuccessNotification(t('analytics.receiptItems.inbox.dismissedSuccess'));
    await invalidateInbox();
  } catch (err) {
    addErrorNotification(err instanceof Error ? err.message : t('analytics.receiptItems.inbox.dismissFailed'));
  } finally {
    isDismissingAll.value = false;
  }
};
</script>

<template>
  <div class="grid gap-4">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="space-y-1">
        <p class="text-muted-foreground text-sm">
          {{ t('analytics.receiptItems.inbox.description') }}
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <PillTabs
          :model-value="activeStatus"
          :items="statusTabs"
          @update:model-value="(val) => (activeStatus = val as EmailReceiptStatus)"
        />
        <Button
          v-if="activeStatus === 'pending' && receipts?.length"
          type="button"
          variant="outline"
          size="sm"
          :disabled="isDismissingAll"
          @click="showDismissAllConfirm = true"
        >
          <LoaderCircleIcon v-if="isDismissingAll" class="mr-1.5 size-3.5 animate-spin" />
          <Trash2Icon v-else class="mr-1.5 size-3.5" />
          {{ t('analytics.receiptItems.inbox.dismissAll') }}
        </Button>
      </div>
    </div>

    <div v-if="isPending" class="text-muted-foreground flex items-center justify-center gap-2 py-10 text-sm">
      <LoaderCircleIcon class="size-4 animate-spin" />
      {{ t('analytics.receiptItems.inbox.loading') }}
    </div>

    <div v-else-if="receipts?.length" class="grid gap-3">
      <div
        v-for="receipt in receipts"
        :key="receipt.id"
        class="border-border/70 bg-background/40 grid gap-3 rounded-lg border p-3"
      >
        <div class="flex flex-wrap items-start justify-between gap-3">
          <div class="flex min-w-0 flex-1 items-start gap-3">
            <div class="bg-muted text-muted-foreground mt-0.5 flex size-10 shrink-0 items-center justify-center rounded-md">
              <component :is="receipt.mimeType === 'application/pdf' ? FileTextIcon : ImageIcon" class="size-4" />
            </div>
            <div class="min-w-0 flex-1 space-y-0.5">
              <div class="flex flex-wrap items-center gap-2">
                <span class="truncate text-sm font-semibold">{{ receipt.filename }}</span>
                <span class="text-muted-foreground text-xs">{{ formatSize(receipt.size) }}</span>
                <StatusBadge v-if="receipt.parsedAmount !== null" variant="info">
                  {{
                    formatMoney({
                      value: receipt.parsedAmount,
                      currencyCode: receipt.parsedCurrencyCode ?? '',
                    })
                  }}
                </StatusBadge>
              </div>
              <div v-if="receipt.subject" class="truncate text-xs font-medium">{{ receipt.subject }}</div>
              <div class="text-muted-foreground truncate text-xs tabular-nums">
                {{ formatDateTime(receipt.emailDate) }}
                <template v-if="receipt.sender"> · {{ receipt.sender }}</template>
              </div>
            </div>
          </div>

          <div class="flex shrink-0 flex-wrap items-center gap-2">
            <Button
              v-if="receipt.status === 'pending'"
              type="button"
              variant="outline"
              size="sm"
              @click="openPreview(receipt)"
            >
              <EyeIcon class="mr-1.5 size-3.5" />
              {{ t('analytics.receiptItems.inbox.preview') }}
            </Button>

            <Button
              v-if="receipt.status === 'pending'"
              type="button"
              variant="outline"
              size="sm"
              @click="toggleManualSearch(receipt)"
            >
              <SearchIcon class="mr-1.5 size-3.5" />
              {{ t('analytics.receiptItems.inbox.pickOther') }}
            </Button>

            <Button
              v-if="receipt.status === 'pending'"
              type="button"
              variant="outline"
              size="sm"
              class="text-rose-500 hover:text-rose-500"
              :disabled="busyReceiptId === receipt.id"
              @click="handleDismiss(receipt.id)"
            >
              <LoaderCircleIcon v-if="busyReceiptId === receipt.id && !busyTxId" class="mr-1.5 size-3.5 animate-spin" />
              <Trash2Icon v-else class="mr-1.5 size-3.5" />
              {{ t('analytics.receiptItems.inbox.dismiss') }}
            </Button>

            <Button
              v-if="receipt.status === 'attached' && receipt.attachedTransactionId"
              type="button"
              variant="outline"
              size="sm"
              @click="emit('openTransaction', receipt.attachedTransactionId)"
            >
              <ExternalLinkIcon class="mr-1.5 size-3.5" />
              {{ t('analytics.receiptItems.inbox.openTransaction') }}
            </Button>
          </div>
        </div>

        <!-- Suggested matches -->
        <div v-if="receipt.status === 'pending' && receipt.candidates.length" class="border-border/50 grid gap-2 border-t pt-2.5">
          <div class="text-muted-foreground text-xs font-medium">
            {{ t('analytics.receiptItems.inbox.suggestedMatches') }}
          </div>
          <div
            v-for="cand in receipt.candidates"
            :key="cand.transactionId"
            class="border-border/50 bg-card flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2"
          >
            <button
              type="button"
              class="hover:bg-muted/60 min-w-0 flex-1 cursor-pointer space-y-0.5 rounded px-1.5 py-0.5 text-left transition-colors"
              :title="t('analytics.receiptItems.inbox.openTransaction')"
              @click="emit('openTransaction', cand.transactionId)"
            >
              <div class="flex flex-wrap items-center gap-2 text-xs">
                <span class="inline-flex items-center gap-1 font-medium underline-offset-2 hover:underline">
                  {{ cand.payeeName ?? cand.note ?? t('analytics.receiptItems.unprocessed.unknownStore') }}
                  <ExternalLinkIcon class="text-muted-foreground size-3 shrink-0" />
                </span>
                <span class="text-muted-foreground tabular-nums">{{ formatDateTime(cand.time) }}</span>
                <span class="font-semibold tabular-nums">
                  {{ formatMoney({ value: cand.amount, currencyCode: cand.currencyCode }) }}
                </span>
                <span v-if="cand.accountName" class="text-muted-foreground">· {{ cand.accountName }}</span>
              </div>
              <div class="flex flex-wrap items-center gap-1.5">
                <span
                  v-for="reason in cand.matchReasons"
                  :key="reason"
                  class="bg-muted text-muted-foreground rounded px-1.5 py-0.5 text-[10px] font-medium"
                >
                  {{ reasonLabel(reason) }}
                </span>
                <span
                  v-if="cand.attachmentCount > 0"
                  class="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-500"
                >
                  <TriangleAlertIcon class="size-3" />
                  {{ t('analytics.receiptItems.inbox.hasAttachments', { count: cand.attachmentCount }) }}
                </span>
                <span v-if="cand.note && cand.payeeName" class="text-muted-foreground truncate text-[11px]">
                  {{ cand.note }}
                </span>
              </div>
            </button>
            <Button
              type="button"
              size="sm"
              :disabled="busyReceiptId === receipt.id"
              @click="handleAttach({ receiptId: receipt.id, transactionId: cand.transactionId })"
            >
              <LoaderCircleIcon
                v-if="busyReceiptId === receipt.id && busyTxId === cand.transactionId"
                class="mr-1.5 size-3.5 animate-spin"
              />
              <LinkIcon v-else class="mr-1.5 size-3.5" />
              {{ t('analytics.receiptItems.inbox.attach') }}
            </Button>
          </div>
        </div>

        <div
          v-else-if="receipt.status === 'pending' && searchOpenReceiptId !== receipt.id"
          class="text-muted-foreground border-border/50 border-t pt-2 text-xs"
        >
          {{ t('analytics.receiptItems.inbox.noAutoMatch') }}
        </div>

        <!-- Manual transaction search -->
        <div
          v-if="receipt.status === 'pending' && searchOpenReceiptId === receipt.id"
          class="border-border/50 grid gap-2 border-t pt-2.5"
        >
          <InputField
            :model-value="searchQuery"
            :placeholder="t('analytics.receiptItems.inbox.searchPlaceholder')"
            @update:model-value="(val) => handleSearchInput({ value: String(val ?? ''), aroundDate: receipt.emailDate })"
          >
            <template #iconLeading>
              <SearchIcon class="text-muted-foreground size-4" />
            </template>
          </InputField>

          <div v-if="isSearching" class="text-muted-foreground flex items-center gap-2 py-2 text-xs">
            <LoaderCircleIcon class="size-3.5 animate-spin" />
            {{ t('analytics.receiptItems.inbox.loading') }}
          </div>

          <div v-else-if="searchResults.length" class="grid max-h-64 gap-1.5 overflow-y-auto pr-1">
            <div
              v-for="tx in searchResults"
              :key="tx.transactionId"
              class="border-border/50 bg-card flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-1.5"
            >
              <button
                type="button"
                class="hover:bg-muted/60 min-w-0 flex-1 cursor-pointer rounded px-1.5 py-0.5 text-left text-xs transition-colors"
                :title="t('analytics.receiptItems.inbox.openTransaction')"
                @click="emit('openTransaction', tx.transactionId)"
              >
                <div class="flex flex-wrap items-center gap-2">
                  <span class="inline-flex items-center gap-1 font-medium underline-offset-2 hover:underline">
                    {{ tx.payeeName ?? tx.note ?? t('analytics.receiptItems.unprocessed.unknownStore') }}
                    <ExternalLinkIcon class="text-muted-foreground size-3 shrink-0" />
                  </span>
                  <span class="text-muted-foreground tabular-nums">{{ formatDateTime(tx.time) }}</span>
                  <span class="font-semibold tabular-nums">
                    {{ formatMoney({ value: tx.amount, currencyCode: tx.currencyCode }) }}
                  </span>
                  <span v-if="tx.accountName" class="text-muted-foreground">· {{ tx.accountName }}</span>
                  <span
                    v-if="tx.attachmentCount > 0"
                    class="inline-flex items-center gap-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-500"
                  >
                    <TriangleAlertIcon class="size-3" />
                    {{ t('analytics.receiptItems.inbox.hasAttachments', { count: tx.attachmentCount }) }}
                  </span>
                </div>
                <div v-if="tx.note && tx.payeeName" class="text-muted-foreground truncate text-[11px]">
                  {{ tx.note }}
                </div>
              </button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                :disabled="busyReceiptId === receipt.id"
                @click="handleAttach({ receiptId: receipt.id, transactionId: tx.transactionId })"
              >
                <CheckIcon class="mr-1.5 size-3.5" />
                {{ t('analytics.receiptItems.inbox.attach') }}
              </Button>
            </div>
          </div>

          <div v-else class="text-muted-foreground py-2 text-xs">
            {{ t('analytics.receiptItems.inbox.noSearchResults') }}
          </div>
        </div>
      </div>
    </div>

    <div v-else class="flex flex-col items-center justify-center gap-2 py-10 text-center">
      <InboxIcon class="text-muted-foreground size-8" />
      <p class="text-muted-foreground text-sm">
        {{ t('analytics.receiptItems.inbox.empty') }}
      </p>
    </div>

    <!-- Inline PDF / Image Preview Dialog -->
    <Dialog.Dialog :open="previewOpen" @update:open="handlePreviewOpenChange">
      <Dialog.DialogContent class="max-w-4xl">
        <Dialog.DialogHeader>
          <Dialog.DialogTitle class="truncate">
            {{ previewReceipt?.filename }}
          </Dialog.DialogTitle>
          <Dialog.DialogDescription v-if="previewReceipt?.subject || previewReceipt?.sender" class="truncate">
            {{ previewReceipt?.subject }}
            <template v-if="previewReceipt?.sender"> · {{ previewReceipt.sender }}</template>
          </Dialog.DialogDescription>
        </Dialog.DialogHeader>

        <div class="flex min-h-[300px] items-center justify-center">
          <LoaderCircleIcon v-if="isPreviewLoading" class="text-muted-foreground size-6 animate-spin" />
          <iframe
            v-else-if="previewUrl && previewReceipt?.mimeType === 'application/pdf'"
            :src="previewUrl"
            class="h-[68vh] w-full rounded border bg-white"
          />
          <img
            v-else-if="previewUrl && previewReceipt"
            :src="previewUrl"
            :alt="previewReceipt.filename"
            class="max-h-[68vh] w-auto rounded object-contain"
          />
        </div>

        <Dialog.DialogFooter v-if="previewUrl">
          <Button type="button" variant="outline" size="sm" @click="downloadPreviewFile">
            <DownloadIcon class="mr-1.5 size-3.5" />
            {{ t('analytics.receiptItems.inbox.download') }}
          </Button>
        </Dialog.DialogFooter>
      </Dialog.DialogContent>
    </Dialog.Dialog>

    <ResponsiveAlertDialog
      v-model:open="showDismissAllConfirm"
      confirm-variant="destructive"
      :confirm-label="t('analytics.receiptItems.inbox.dismissAll')"
      @confirm="handleDismissAll"
    >
      <template #title>{{ t('analytics.receiptItems.inbox.dismissAll') }}</template>
      <template #description>
        {{ t('analytics.receiptItems.inbox.dismissAllConfirm', { count: receipts?.length ?? 0 }) }}
      </template>
    </ResponsiveAlertDialog>
  </div>
</template>
