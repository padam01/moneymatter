<template>
  <div class="flex flex-col gap-6">
    <AiUsageMeterCard />

    <SettingsSection :title="$t('settings.ai.features.title')" :description="$t('settings.ai.features.description')">
      <template v-if="isLoadingFeatures">
        <div v-for="i in 4" :key="i" class="flex items-center gap-3 p-4">
          <div class="bg-muted size-4 animate-pulse rounded" />
          <div class="flex-1 space-y-2">
            <div class="bg-muted h-4 w-40 animate-pulse rounded" />
            <div class="bg-muted/60 h-3 w-64 animate-pulse rounded" />
          </div>
        </div>
      </template>

      <div v-else-if="featuresUnknown" class="flex flex-col items-center gap-2 p-6 text-center">
        <TriangleAlertIcon class="text-destructive-text size-8" aria-hidden="true" />
        <p class="text-muted-foreground max-w-md text-sm">{{ $t('settings.ai.features.loadError') }}</p>
        <Button variant="outline" class="mt-2" :disabled="isRefetchingFeatures" @click="refetchFeatures()">
          <RotateCwIcon class="size-4" />
          {{ $t('common.actions.retry') }}
        </Button>
      </div>

      <template v-else>
        <ModelSelectorCard
          v-for="status in configurableFeaturesStatus"
          :key="status.feature"
          :feature-status="status"
          :data-setting-id="AI_FEATURE_SETTING_IDS[status.feature]"
          :open="openFeatures.has(status.feature)"
          @update:open="(open: boolean) => setFeatureOpen({ feature: status.feature, open })"
        >
          <template v-if="FEATURE_EXTRAS[status.feature]" #extras>
            <component :is="FEATURE_EXTRAS[status.feature]" />
          </template>
        </ModelSelectorCard>
      </template>
    </SettingsSection>
    <ChatSettings :data-setting-id="AI_CHAT_SETTINGS_ID" />
  </div>
</template>

<script setup lang="ts">
import { Button } from '@/components/lib/ui/button';
import { pickConfigurableFeatureStatuses, type ConfigurableAIFeature } from '@/common/const';
import { useAiSettings } from '@/composable/data-queries/ai-settings';
import SettingsSection from '@/pages/settings/components/settings-section.vue';
import {
  AI_CHAT_SETTINGS_ID,
  AI_CUSTOM_INSTRUCTIONS_SETTING_ID,
  AI_FEATURE_SETTING_IDS,
} from '@/pages/settings/search/entries/ai';
import { SETTING_QUERY_PARAM } from '@/pages/settings/search/use-settings-search';
import { AI_FEATURE } from '@bt/shared/types';
import { RotateCwIcon, TriangleAlertIcon } from '@lucide/vue';
import { computed, type Component, ref, watch } from 'vue';
import { useRoute } from 'vue-router';

import AiUsageMeterCard from './ai-usage-meter-card.vue';
import ChatSettings from './features/chat-settings.vue';
import CustomInstructions from './features/custom-instructions.vue';
import ModelSelectorCard from './shared/model-selector-card.vue';

const FEATURE_EXTRAS: Partial<Record<AI_FEATURE, Component>> = {
  [AI_FEATURE.categorization]: CustomInstructions,
};

const route = useRoute();
const { featuresStatus, isLoadingFeatures, featuresUnknown, isRefetchingFeatures, refetchFeatures } = useAiSettings();
const configurableFeaturesStatus = computed(() => pickConfigurableFeatureStatuses({ statuses: featuresStatus.value }));

const openFeatures = ref(new Set<AI_FEATURE>());
const setFeatureOpen = ({ feature, open }: { feature: AI_FEATURE; open: boolean }) => {
  if (open) openFeatures.value.add(feature);
  else openFeatures.value.delete(feature);
};

// Collapsed cards do not render their content, so a search hit inside one has to open it.
watch(
  () => route.query[SETTING_QUERY_PARAM],
  (target) => {
    const feature =
      target === AI_CUSTOM_INSTRUCTIONS_SETTING_ID
        ? AI_FEATURE.categorization
        : (Object.entries(AI_FEATURE_SETTING_IDS).find(([, settingId]) => settingId === target)?.[0] as
            | ConfigurableAIFeature
            | undefined);
    if (feature) setFeatureOpen({ feature, open: true });
  },
  { immediate: true },
);
</script>
