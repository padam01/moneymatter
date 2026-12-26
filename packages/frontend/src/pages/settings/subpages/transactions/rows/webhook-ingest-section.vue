<script setup lang="ts">
import { loadAccounts } from '@/api/accounts';
import {
  createTransactionWebhook,
  deleteTransactionWebhook,
  listTransactionWebhooks,
  rotateTransactionWebhookToken,
  updateTransactionWebhook,
} from '@/api/transaction-webhooks';
import ResponsiveAlertDialog from '@/components/common/responsive-alert-dialog.vue';
import InputField from '@/components/fields/input-field.vue';
import { Button } from '@/components/lib/ui/button';
import { Switch } from '@/components/lib/ui/switch';
import { useNotificationCenter } from '@/components/notification-center';
import { getApiErrorMessage } from '@/js/errors';
import { ACCOUNT_CATEGORIES, ACCOUNT_STATUSES, WIDGET_SUMMARY_FIELDS, type TransactionWebhookInfo } from '@bt/shared/types';
import { CheckIcon, CopyIcon, PlusIcon, RefreshCwIcon, SmartphoneIcon, Trash2Icon } from '@lucide/vue';
import { useQuery, useQueryClient } from '@tanstack/vue-query';
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';

const { t } = useI18n();
const queryClient = useQueryClient();
const { addSuccessNotification, addErrorNotification } = useNotificationCenter();

const DEFAULT_SUMMARY_FIELDS = [
  'todayExpense',
  'monthIncome',
  'monthExpense',
  'monthNet',
  'liquidBalance',
  'portfolioValue',
  'netWorth',
  'budgetRemaining',
  'budgetUsagePct',
];

const newName = ref('Apple Pay / iOS Shortcut');
const newDefaultAccountId = ref('');
const newSaveAsPlannedOnSynced = ref(true);
const isCreating = ref(false);
const revealedUrl = ref<string | null>(null);
const revealedSummaryUrl = ref<string | null>(null);
const revealedName = ref<string | null>(null);
const widgetTheme = ref<'dark' | 'purple' | 'emerald' | 'light'>('dark');
const widgetLayout = ref<'auto' | 'grid' | 'list' | 'hero' | 'budget' | 'envelopes' | 'split'>('auto');
const copiedKey = ref<string | null>(null);

const revealedScriptableUrl = computed(() => {
  if (!revealedSummaryUrl.value) return null;
  const base = revealedSummaryUrl.value.replace('/webhooks/summary/', '/webhooks/scriptable/');
  return `${base}?theme=${widgetTheme.value}&layout=${widgetLayout.value}`;
});

const revealedScriptableLoader = computed(() => {
  if (!revealedScriptableUrl.value) return '';
  return `// MoneyMatter auto-updating widget loader\nconst code = await new Request("${revealedScriptableUrl.value}").loadString();\nawait eval(code);`;
});

const { data: webhooksData, isPending } = useQuery({
  queryKey: ['transaction-webhooks'],
  queryFn: () => listTransactionWebhooks(),
});

const { data: accountsData } = useQuery({
  queryKey: ['accounts-for-webhooks'],
  queryFn: () => loadAccounts(),
});

const webhooks = computed(() => webhooksData.value ?? []);
const accounts = computed(() =>
  (accountsData.value ?? []).filter(
    (acc) =>
      acc.status === ACCOUNT_STATUSES.active &&
      (!acc.share || acc.share.isOwner === true) &&
      acc.accountCategory !== ACCOUNT_CATEGORIES.loan &&
      acc.accountCategory !== ACCOUNT_CATEGORIES.vehicle &&
      acc.accountCategory !== ACCOUNT_CATEGORIES.asset,
  ),
);
const pendingWebhookAction = ref<{ type: 'rotate' | 'delete'; webhook: TransactionWebhookInfo } | null>(null);

const origin = computed(() => (typeof window !== 'undefined' ? window.location.origin : 'https://your-moneymatter-host'));

const samplePayload = JSON.stringify(
  {
    merchant: 'Lidl',
    amount: '4 890 Ft',
    card: 'Visa',
    name: 'Lidl',
    isApplePay: true,
  },
  null,
  2,
);

const sampleScriptable = `const URL = "PASTE_YOUR_SUMMARY_URL_HERE";
const data = await new Request(URL).loadJSON();
const w = new ListWidget();
w.backgroundColor = new Color("#111318");
const title = w.addText("MoneyMatter");
title.font = Font.boldSystemFont(12);
title.textColor = new Color("#a78bfa");
w.addSpacer(4);
for (const card of (data.cards || []).slice(0, 4)) {
  const row = w.addText(card.label + ": " + card.formatted);
  row.font = Font.systemFont(11);
  row.textColor = Color.white();
}
Script.setWidget(w);
Script.complete();`;

const errorText = (err: unknown): string =>
  getApiErrorMessage({
    e: err,
    t,
    conflictKey: 'settings.general.webhookIngest.actionFailed',
    fallbackKey: 'settings.general.webhookIngest.actionFailed',
  });

const copyText = async (value: string, key: string) => {
  try {
    await navigator.clipboard.writeText(value);
    copiedKey.value = key;
    addSuccessNotification(t('settings.general.webhookIngest.copied'));
    window.setTimeout(() => {
      if (copiedKey.value === key) copiedKey.value = null;
    }, 1800);
  } catch {
    addErrorNotification(t('settings.general.webhookIngest.copyFailed'));
  }
};

const handleCreate = async () => {
  isCreating.value = true;
  try {
    const result = await createTransactionWebhook({
      name: newName.value.trim() || 'Apple Pay / iOS Shortcut',
      defaultAccountId: newDefaultAccountId.value || null,
      saveAsPlannedOnSynced: newSaveAsPlannedOnSynced.value,
      allowSummaryRead: true,
      summaryFields: [...DEFAULT_SUMMARY_FIELDS],
    });
    revealedUrl.value = `${origin.value}${result.ingestPath}`;
    revealedSummaryUrl.value = `${origin.value}${result.summaryPath}`;
    revealedName.value = result.webhook.name;
    await queryClient.invalidateQueries({ queryKey: ['transaction-webhooks'] });
    addSuccessNotification(t('settings.general.webhookIngest.created'));
  } catch (err) {
    addErrorNotification(errorText(err));
  } finally {
    isCreating.value = false;
  }
};

const handleToggleEnabled = async (webhook: TransactionWebhookInfo, value: boolean) => {
  try {
    await updateTransactionWebhook({ id: webhook.id, payload: { isEnabled: value } });
    await queryClient.invalidateQueries({ queryKey: ['transaction-webhooks'] });
  } catch (err) {
    addErrorNotification(errorText(err));
  }
};

const handleTogglePlanned = async (webhook: TransactionWebhookInfo, value: boolean) => {
  try {
    await updateTransactionWebhook({ id: webhook.id, payload: { saveAsPlannedOnSynced: value } });
    await queryClient.invalidateQueries({ queryKey: ['transaction-webhooks'] });
  } catch (err) {
    addErrorNotification(errorText(err));
  }
};

const handleToggleSummaryRead = async (webhook: TransactionWebhookInfo, value: boolean) => {
  try {
    await updateTransactionWebhook({ id: webhook.id, payload: { allowSummaryRead: value } });
    await queryClient.invalidateQueries({ queryKey: ['transaction-webhooks'] });
  } catch (err) {
    addErrorNotification(errorText(err));
  }
};

const activeSummaryFields = (webhook: TransactionWebhookInfo): string[] =>
  webhook.summaryFields && webhook.summaryFields.length > 0 ? webhook.summaryFields : DEFAULT_SUMMARY_FIELDS;

const handleToggleSummaryField = async (webhook: TransactionWebhookInfo, field: string) => {
  const current = new Set(activeSummaryFields(webhook));
  if (current.has(field)) {
    if (current.size <= 1) return;
    current.delete(field);
  } else {
    current.add(field);
  }
  try {
    await updateTransactionWebhook({
      id: webhook.id,
      payload: { summaryFields: [...current] },
    });
    await queryClient.invalidateQueries({ queryKey: ['transaction-webhooks'] });
  } catch (err) {
    addErrorNotification(errorText(err));
  }
};

const handleAccountChange = async (webhook: TransactionWebhookInfo, event: Event) => {
  const target = event.target as HTMLSelectElement;
  try {
    await updateTransactionWebhook({
      id: webhook.id,
      payload: { defaultAccountId: target.value || null },
    });
    await queryClient.invalidateQueries({ queryKey: ['transaction-webhooks'] });
    addSuccessNotification(t('settings.general.webhookIngest.updated'));
  } catch (err) {
    addErrorNotification(errorText(err));
  }
};

const handleRotate = async (webhook: TransactionWebhookInfo) => {
  try {
    const result = await rotateTransactionWebhookToken({ id: webhook.id });
    revealedUrl.value = `${origin.value}${result.ingestPath}`;
    revealedSummaryUrl.value = `${origin.value}${result.summaryPath}`;
    revealedName.value = result.webhook.name;
    await queryClient.invalidateQueries({ queryKey: ['transaction-webhooks'] });
    addSuccessNotification(t('settings.general.webhookIngest.rotated'));
  } catch (err) {
    addErrorNotification(errorText(err));
  }
};

const handleDelete = async (webhook: TransactionWebhookInfo) => {
  try {
    await deleteTransactionWebhook({ id: webhook.id });
    if (revealedName.value === webhook.name) {
      revealedUrl.value = null;
      revealedSummaryUrl.value = null;
      revealedName.value = null;
    }
    await queryClient.invalidateQueries({ queryKey: ['transaction-webhooks'] });
    addSuccessNotification(t('settings.general.webhookIngest.deleted'));
  } catch (err) {
    addErrorNotification(errorText(err));
  }
};

const confirmPendingWebhookAction = async () => {
  const pending = pendingWebhookAction.value;
  if (!pending) return;
  pendingWebhookAction.value = null;
  if (pending.type === 'rotate') {
    await handleRotate(pending.webhook);
  } else {
    await handleDelete(pending.webhook);
  }
};

const formatTimestamp = (iso: string | null): string => {
  if (!iso) return t('settings.general.webhookIngest.neverTriggered');
  return new Date(iso).toLocaleString();
};
</script>

<template>
  <div class="space-y-4 p-4">
    <!-- Newly created / rotated secret URLs banner -->
    <div
      v-if="revealedUrl"
      class="space-y-3 rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-sm"
    >
      <div class="font-semibold text-emerald-500">
        {{ t('settings.general.webhookIngest.secretBannerTitle', { name: revealedName ?? '' }) }}
      </div>
      <p class="text-muted-foreground text-xs">
        {{ t('settings.general.webhookIngest.secretBannerHint') }}
      </p>

      <div class="space-y-1">
        <div class="text-xs font-medium">POST — Apple Pay / Ingest URL</div>
        <div class="flex flex-wrap items-center gap-2">
          <code class="bg-background/80 flex-1 overflow-x-auto rounded border px-2.5 py-1.5 text-xs break-all">
            {{ revealedUrl }}
          </code>
          <Button size="sm" variant="outline" @click="copyText(revealedUrl, 'secret-url')">
            <CheckIcon v-if="copiedKey === 'secret-url'" class="mr-1 size-3.5 text-emerald-500" />
            <CopyIcon v-else class="mr-1 size-3.5" />
            {{ t('settings.general.webhookIngest.copy') }}
          </Button>
        </div>
      </div>

      <div v-if="revealedSummaryUrl" class="space-y-2">
        <div class="text-xs font-medium">GET — {{ t('settings.general.webhookIngest.summaryUrlLabel') }}</div>
        <div class="flex flex-wrap items-center gap-2">
          <code class="bg-background/80 flex-1 overflow-x-auto rounded border px-2.5 py-1.5 text-xs break-all">
            {{ revealedSummaryUrl }}
          </code>
          <Button size="sm" variant="outline" @click="copyText(revealedSummaryUrl, 'summary-url')">
            <CheckIcon v-if="copiedKey === 'summary-url'" class="mr-1 size-3.5 text-emerald-500" />
            <CopyIcon v-else class="mr-1 size-3.5" />
            {{ t('settings.general.webhookIngest.copy') }}
          </Button>
        </div>

        <div class="border-border/50 space-y-2 border-t pt-2">
          <div class="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span class="font-medium">Scriptable Auto-Sync Loader (2 lines)</span>
            <div class="flex items-center gap-2">
              <select
                v-model="widgetTheme"
                class="border-input bg-background text-foreground h-7 rounded-md border px-2 text-xs [color-scheme:dark] focus:ring-primary focus:ring-1 focus:outline-none"
              >
                <option value="dark">Dark</option>
                <option value="purple">Purple</option>
                <option value="emerald">Emerald</option>
                <option value="light">Light</option>
              </select>
              <select
                v-model="widgetLayout"
                class="border-input bg-background text-foreground h-7 rounded-md border px-2 text-xs [color-scheme:dark] focus:ring-primary focus:ring-1 focus:outline-none"
              >
                <option value="auto">Auto</option>
                <option value="grid">Grid (2×2)</option>
                <option value="hero">Hero (Net Worth)</option>
                <option value="budget">Budget Focus</option>
                <option value="envelopes">Budget Envelopes (Lines)</option>
                <option value="split">Split (Flow | Balance)</option>
                <option value="list">List</option>
              </select>
            </div>
          </div>
          <pre class="bg-background/80 overflow-x-auto rounded border p-2 text-[11px]">{{ revealedScriptableLoader }}</pre>
          <div class="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" @click="copyText(revealedScriptableLoader, 'scriptable-loader')">
              <CheckIcon v-if="copiedKey === 'scriptable-loader'" class="mr-1 size-3.5 text-emerald-500" />
              <CopyIcon v-else class="mr-1 size-3.5" />
              Copy 2-line loader
            </Button>
            <Button v-if="revealedScriptableUrl" size="sm" variant="outline" as-child>
              <a :href="`${revealedScriptableUrl}&download=1`" download="MoneyMatterWidget.js">
                Download .js
              </a>
            </Button>
          </div>
        </div>
      </div>
    </div>

    <!-- Existing webhooks list -->
    <div v-if="isPending" class="text-muted-foreground py-3 text-sm">
      {{ t('settings.general.webhookIngest.loading') }}
    </div>

    <div v-else-if="webhooks.length > 0" class="space-y-3">
      <div v-for="wh in webhooks" :key="wh.id" class="border-border/70 space-y-3 rounded-lg border p-3">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="min-w-0">
            <div class="flex items-center gap-2">
              <SmartphoneIcon class="text-muted-foreground size-4 shrink-0" />
              <span class="truncate font-semibold">{{ wh.name }}</span>
              <code class="bg-muted text-muted-foreground rounded px-1.5 py-0.5 text-[11px]">
                …{{ wh.tokenPrefix }}
              </code>
            </div>
            <div class="text-muted-foreground mt-1 text-xs">
              {{ t('settings.general.webhookIngest.lastTriggered') }}: {{ formatTimestamp(wh.lastTriggeredAt) }}
              <span v-if="wh.lastStatus" class="bg-muted ml-1 rounded px-1.5 py-0.5 font-mono text-[10px]">
                {{ wh.lastStatus }}
              </span>
            </div>
            <div v-if="wh.lastPayloadSummary" class="text-muted-foreground mt-0.5 truncate text-xs italic">
              {{ wh.lastPayloadSummary }}
            </div>
          </div>

          <div class="flex items-center gap-2">
            <Switch :model-value="wh.isEnabled" @update:model-value="(val) => handleToggleEnabled(wh, val)" />
            <Button
              size="sm"
              variant="outline"
              :title="t('settings.general.webhookIngest.rotateToken')"
              @click="pendingWebhookAction = { type: 'rotate', webhook: wh }"
            >
              <RefreshCwIcon class="size-3.5" />
            </Button>
            <Button
              size="sm"
              variant="outline"
              class="text-rose-500 hover:text-rose-500"
              :title="t('settings.general.webhookIngest.delete')"
              @click="pendingWebhookAction = { type: 'delete', webhook: wh }"
            >
              <Trash2Icon class="size-3.5" />
            </Button>
          </div>
        </div>

        <div class="border-border/50 flex flex-wrap items-center justify-between gap-3 border-t pt-3">
          <label class="flex items-center gap-2 text-xs">
            <span class="text-muted-foreground">{{ t('settings.general.webhookIngest.defaultAccount') }}:</span>
            <select
              :value="wh.defaultAccountId ?? ''"
              class="border-input bg-background text-foreground h-8 rounded-md border px-2 text-xs [color-scheme:dark] focus:ring-primary focus:ring-1 focus:outline-none"
              @change="(e) => handleAccountChange(wh, e)"
            >
              <option value="">{{ t('settings.general.webhookIngest.autoAccount') }}</option>
              <option v-for="acc in accounts" :key="acc.id" :value="acc.id">
                {{ acc.name }} ({{ acc.currencyCode }})
              </option>
            </select>
          </label>

          <label class="text-muted-foreground flex cursor-pointer items-center gap-2 text-xs">
            <Switch
              :model-value="wh.saveAsPlannedOnSynced"
              @update:model-value="(val) => handleTogglePlanned(wh, val)"
            />
            <span>{{ t('settings.general.webhookIngest.saveAsPlannedOnSynced') }}</span>
          </label>
        </div>

        <!-- Universal Summary / Widget API settings -->
        <div class="border-border/50 space-y-2 border-t pt-3">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="text-xs font-medium">{{ t('settings.general.webhookIngest.summarySectionTitle') }}</div>
            <label class="text-muted-foreground flex cursor-pointer items-center gap-2 text-xs">
              <Switch
                :model-value="wh.allowSummaryRead"
                @update:model-value="(val) => handleToggleSummaryRead(wh, val)"
              />
              <span>{{ t('settings.general.webhookIngest.allowSummaryRead') }}</span>
            </label>
          </div>

          <div v-if="wh.allowSummaryRead" class="flex flex-wrap gap-1.5">
            <button
              v-for="field in WIDGET_SUMMARY_FIELDS"
              :key="field"
              type="button"
              :class="[
                'rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors',
                activeSummaryFields(wh).includes(field)
                  ? 'border-primary/50 bg-primary/15 text-primary'
                  : 'border-border text-muted-foreground hover:text-foreground',
              ]"
              @click="handleToggleSummaryField(wh, field)"
            >
              {{ t(`settings.general.webhookIngest.summaryFields.${field}`) }}
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- Create new webhook -->
    <div class="border-border/70 bg-muted/20 space-y-3 rounded-lg border border-dashed p-3">
      <div class="text-sm font-medium">{{ t('settings.general.webhookIngest.createTitle') }}</div>
      <div class="grid gap-3 sm:grid-cols-2">
        <InputField
          v-model="newName"
          :label="t('settings.general.webhookIngest.nameLabel')"
          placeholder="Apple Pay / iOS Shortcut"
        />
        <label class="flex flex-col gap-1.5 text-xs font-medium">
          <span>{{ t('settings.general.webhookIngest.defaultAccount') }}</span>
          <select
            v-model="newDefaultAccountId"
            class="border-input bg-background text-foreground h-9 rounded-md border px-2.5 text-sm font-normal [color-scheme:dark] focus:ring-primary focus:ring-1 focus:outline-none"
          >
            <option value="">{{ t('settings.general.webhookIngest.autoAccount') }}</option>
            <option v-for="acc in accounts" :key="acc.id" :value="acc.id">
              {{ acc.name }} ({{ acc.currencyCode }})
            </option>
          </select>
        </label>
      </div>
      <div class="flex flex-wrap items-center justify-between gap-2">
        <label class="text-muted-foreground flex cursor-pointer items-center gap-2 text-xs">
          <Switch :model-value="newSaveAsPlannedOnSynced" @update:model-value="newSaveAsPlannedOnSynced = $event" />
          <span>{{ t('settings.general.webhookIngest.saveAsPlannedOnSynced') }}</span>
        </label>
        <Button size="sm" :disabled="isCreating" @click="handleCreate">
          <PlusIcon class="mr-1 size-4" />
          {{ t('settings.general.webhookIngest.createButton') }}
        </Button>
      </div>
    </div>

    <!-- Setup guide -->
    <div class="border-border/60 space-y-2 rounded-lg border p-3 text-xs">
      <div class="font-semibold">{{ t('settings.general.webhookIngest.guideTitle') }}</div>
      <ol class="text-muted-foreground list-decimal space-y-1 pl-4">
        <li>{{ t('settings.general.webhookIngest.guideStep1') }}</li>
        <li>{{ t('settings.general.webhookIngest.guideStep2') }}</li>
        <li>{{ t('settings.general.webhookIngest.guideStep3') }}</li>
        <li>{{ t('settings.general.webhookIngest.guideStep4') }}</li>
      </ol>
      <p class="text-muted-foreground pt-1">{{ t('settings.general.webhookIngest.iosNote') }}</p>
      <div class="grid gap-2 pt-1 sm:grid-cols-2">
        <div class="space-y-1">
          <div class="flex items-center justify-between font-medium">
            <span>{{ t('settings.general.webhookIngest.applePayJson') }}</span>
            <button
              type="button"
              class="text-primary inline-flex items-center gap-1 hover:underline"
              @click="copyText(samplePayload, 'sample-apple')"
            >
              <CheckIcon v-if="copiedKey === 'sample-apple'" class="size-3" />
              <CopyIcon v-else class="size-3" />
              {{ t('settings.general.webhookIngest.copy') }}
            </button>
          </div>
          <pre class="bg-muted/50 overflow-x-auto rounded p-2 text-[11px]">{{ samplePayload }}</pre>
        </div>
        <div class="space-y-1">
          <div class="flex items-center justify-between font-medium">
            <span>iOS Scriptable Widget (GET summary URL)</span>
            <button
              type="button"
              class="text-primary inline-flex items-center gap-1 hover:underline"
              @click="copyText(sampleScriptable, 'sample-scriptable')"
            >
              <CheckIcon v-if="copiedKey === 'sample-scriptable'" class="size-3" />
              <CopyIcon v-else class="size-3" />
              {{ t('settings.general.webhookIngest.copy') }}
            </button>
          </div>
          <pre class="bg-muted/50 max-h-40 overflow-auto rounded p-2 text-[11px]">{{ sampleScriptable }}</pre>
        </div>
      </div>
    </div>

    <ResponsiveAlertDialog
      :open="pendingWebhookAction !== null"
      :confirm-variant="pendingWebhookAction?.type === 'delete' ? 'destructive' : 'default'"
      :confirm-label="
        pendingWebhookAction?.type === 'delete'
          ? t('settings.general.webhookIngest.delete')
          : t('settings.general.webhookIngest.rotateToken')
      "
      @update:open="if (!$event) pendingWebhookAction = null;"
      @confirm="confirmPendingWebhookAction"
    >
      <template #title>
        {{
          pendingWebhookAction?.type === 'delete'
            ? t('settings.general.webhookIngest.delete')
            : t('settings.general.webhookIngest.rotateToken')
        }}
      </template>
      <template #description>
        {{ pendingWebhookAction?.webhook.name }}
      </template>
    </ResponsiveAlertDialog>
  </div>
</template>
