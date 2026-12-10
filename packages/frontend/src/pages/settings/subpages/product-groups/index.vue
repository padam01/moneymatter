<script setup lang="ts">
import { seedReceiptCategories, syncAllReceiptTransactions } from '@/api/receipt-items';
import { VUE_QUERY_GLOBAL_PREFIXES } from '@/common/const';
import { Button } from '@/components/lib/ui/button';
import { PillTabs, type PillTabItem } from '@/components/lib/ui/pill-tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/lib/ui/select';
import { Switch } from '@/components/lib/ui/switch';
import BrandsManager from '@/components/receipt-items/brands-manager.vue';
import ProductGroupsManager from '@/components/receipt-items/product-groups-manager.vue';
import { useNotificationCenter } from '@/components/notification-center';
import { useUserSettings } from '@/composable/data-queries/user-settings';
import SettingRow from '@/pages/settings/components/setting-row.vue';
import SettingsPage from '@/pages/settings/components/settings-page.vue';
import SettingsSection from '@/pages/settings/components/settings-section.vue';
import { useCategoriesStore } from '@/stores';
import {
  RECEIPT_PRODUCT_NAME_LANGUAGES,
  RECEIPT_TRANSACTION_TAG_SYNC_MODES,
  type ReceiptProductNameLanguage,
  type ReceiptTransactionTagSyncMode,
} from '@bt/shared/types';
import { FolderPlusIcon, LoaderCircleIcon, PackageIcon, RefreshCwIcon, TagIcon } from '@lucide/vue';
import { useQueryClient } from '@tanstack/vue-query';
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';

defineOptions({
  name: 'settings-product-groups',
});

type SettingsTab = 'products' | 'brands';

const { t } = useI18n();
const { addErrorNotification, addSuccessNotification } = useNotificationCenter();
const { data: userSettings, patchAsync, isPatching } = useUserSettings();
const categoriesStore = useCategoriesStore();
const queryClient = useQueryClient();

const activeTab = ref<SettingsTab>('products');
const isSeedingCategories = ref(false);
const isSyncingAll = ref(false);

const autoExtractOnUpload = computed(() => userSettings.value?.receiptItems?.autoExtractOnUpload ?? false);
const productNameLanguage = computed<ReceiptProductNameLanguage>(
  () => userSettings.value?.receiptItems?.productNameLanguage ?? 'auto',
);
const autoSyncTransactionCategories = computed(
  () => userSettings.value?.receiptItems?.autoSyncTransactionCategories ?? false,
);
const transactionTagSyncMode = computed<ReceiptTransactionTagSyncMode>(
  () => userSettings.value?.receiptItems?.transactionTagSyncMode ?? 'dominant',
);

const handleToggleAutoExtract = async (next: boolean) => {
  await patchAsync({ receiptItems: { autoExtractOnUpload: next } });
  addSuccessNotification(t('settings.productGroups.aiPreferences.saved'));
};

const handleChangeLanguage = async (next: ReceiptProductNameLanguage) => {
  await patchAsync({ receiptItems: { productNameLanguage: next } });
  addSuccessNotification(t('settings.productGroups.aiPreferences.saved'));
};

const handleToggleAutoSync = async (next: boolean) => {
  await patchAsync({ receiptItems: { autoSyncTransactionCategories: next } });
  addSuccessNotification(t('settings.productGroups.aiPreferences.saved'));
};

const handleChangeTagSyncMode = async (next: ReceiptTransactionTagSyncMode) => {
  await patchAsync({ receiptItems: { transactionTagSyncMode: next } });
  addSuccessNotification(t('settings.productGroups.aiPreferences.saved'));
};

const handleSeedCategories = async () => {
  isSeedingCategories.value = true;
  try {
    const res = await seedReceiptCategories();
    await categoriesStore.loadCategories({ force: true });
    addSuccessNotification(
      res.createdCount > 0
        ? t('settings.productGroups.maintenance.seedSuccess', { count: res.createdCount })
        : t('settings.productGroups.maintenance.seedAlreadyExists'),
    );
  } catch (error) {
    addErrorNotification(error instanceof Error ? error.message : t('settings.productGroups.maintenance.seedFailed'));
  } finally {
    isSeedingCategories.value = false;
  }
};

const handleSyncAllTransactions = async () => {
  isSyncingAll.value = true;
  try {
    const res = await syncAllReceiptTransactions();
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: [VUE_QUERY_GLOBAL_PREFIXES.transactionChange] }),
      queryClient.invalidateQueries({ queryKey: ['receipt-analytics'] }),
    ]);
    addSuccessNotification(
      t('settings.productGroups.maintenance.syncSuccess', {
        updated: res.updatedCount,
        scanned: res.scannedCount,
      }),
    );
  } catch (error) {
    addErrorNotification(error instanceof Error ? error.message : t('settings.productGroups.maintenance.syncFailed'));
  } finally {
    isSyncingAll.value = false;
  }
};

const tabs = computed<PillTabItem[]>(() => [
  {
    value: 'products',
    label: t('analytics.receiptItems.summary.productGroups'),
    icon: PackageIcon,
  },
  {
    value: 'brands',
    label: t('analytics.receiptItems.brands.tab'),
    icon: TagIcon,
  },
]);
</script>

<template>
  <SettingsPage class="max-w-5xl" :title="$t('settings.navigation.productGroups')">
    <SettingsSection
      class="mb-5"
      :title="$t('settings.productGroups.aiPreferences.title')"
      :description="$t('settings.productGroups.aiPreferences.description')"
    >
      <SettingRow
        :label="$t('settings.productGroups.aiPreferences.autoExtractLabel')"
        :description="$t('settings.productGroups.aiPreferences.autoExtractDescription')"
      >
        <Switch
          :model-value="autoExtractOnUpload"
          :disabled="isPatching"
          @update:model-value="handleToggleAutoExtract"
        />
      </SettingRow>

      <SettingRow
        :label="$t('settings.productGroups.aiPreferences.languageLabel')"
        :description="$t('settings.productGroups.aiPreferences.languageDescription')"
      >
        <Select
          :model-value="productNameLanguage"
          :disabled="isPatching"
          @update:model-value="handleChangeLanguage($event as ReceiptProductNameLanguage)"
        >
          <SelectTrigger size="sm" class="w-48">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem v-for="lang in RECEIPT_PRODUCT_NAME_LANGUAGES" :key="lang" :value="lang">
              {{ $t(`settings.productGroups.aiPreferences.languages.${lang}`) }}
            </SelectItem>
          </SelectContent>
        </Select>
      </SettingRow>

      <SettingRow
        :label="$t('settings.productGroups.aiPreferences.autoSyncLabel')"
        :description="$t('settings.productGroups.aiPreferences.autoSyncDescription')"
      >
        <Switch
          :model-value="autoSyncTransactionCategories"
          :disabled="isPatching"
          @update:model-value="handleToggleAutoSync"
        />
      </SettingRow>

      <SettingRow
        :label="$t('settings.productGroups.aiPreferences.tagSyncModeLabel')"
        :description="$t('settings.productGroups.aiPreferences.tagSyncModeDescription')"
      >
        <Select
          :model-value="transactionTagSyncMode"
          :disabled="isPatching"
          @update:model-value="handleChangeTagSyncMode($event as ReceiptTransactionTagSyncMode)"
        >
          <SelectTrigger size="sm" class="w-56">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem v-for="mode in RECEIPT_TRANSACTION_TAG_SYNC_MODES" :key="mode" :value="mode">
              {{ $t(`settings.productGroups.aiPreferences.tagSyncModes.${mode}`) }}
            </SelectItem>
          </SelectContent>
        </Select>
      </SettingRow>
    </SettingsSection>

    <SettingsSection
      class="mb-5"
      :title="$t('settings.productGroups.maintenance.title')"
      :description="$t('settings.productGroups.maintenance.description')"
    >
      <SettingRow
        :label="$t('settings.productGroups.maintenance.seedLabel')"
        :description="$t('settings.productGroups.maintenance.seedDescription')"
      >
        <Button type="button" variant="outline" size="sm" :disabled="isSeedingCategories" @click="handleSeedCategories">
          <LoaderCircleIcon v-if="isSeedingCategories" class="mr-1.5 size-4 animate-spin" />
          <FolderPlusIcon v-else class="mr-1.5 size-4" />
          {{ $t('settings.productGroups.maintenance.seedButton') }}
        </Button>
      </SettingRow>

      <SettingRow
        :label="$t('settings.productGroups.maintenance.syncLabel')"
        :description="$t('settings.productGroups.maintenance.syncDescription')"
      >
        <Button type="button" variant="outline" size="sm" :disabled="isSyncingAll" @click="handleSyncAllTransactions">
          <LoaderCircleIcon v-if="isSyncingAll" class="mr-1.5 size-4 animate-spin" />
          <RefreshCwIcon v-else class="mr-1.5 size-4" />
          {{ $t('settings.productGroups.maintenance.syncButton') }}
        </Button>
      </SettingRow>
    </SettingsSection>

    <div class="mb-4">
      <PillTabs :model-value="activeTab" :items="tabs" @update:model-value="activeTab = $event as SettingsTab" />
    </div>

    <SettingsSection>
      <div class="p-4">
        <ProductGroupsManager v-if="activeTab === 'products'" />
        <BrandsManager v-else />
      </div>
    </SettingsSection>
  </SettingsPage>
</template>
