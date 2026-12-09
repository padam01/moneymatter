<script setup lang="ts">
import { PillTabs, type PillTabItem } from '@/components/lib/ui/pill-tabs';
import BrandsManager from '@/components/receipt-items/brands-manager.vue';
import ProductGroupsManager from '@/components/receipt-items/product-groups-manager.vue';
import SettingsPage from '@/pages/settings/components/settings-page.vue';
import SettingsSection from '@/pages/settings/components/settings-section.vue';
import { PackageIcon, TagIcon } from '@lucide/vue';
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';

defineOptions({
  name: 'settings-product-groups',
});

type SettingsTab = 'products' | 'brands';

const { t } = useI18n();
const activeTab = ref<SettingsTab>('products');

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
