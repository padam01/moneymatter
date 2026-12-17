import { getAIFeatureDisplayInfo } from '@/common/const';
import type { ConfigurableAIFeature } from '@/common/const';
import { ROUTES_NAMES } from '@/routes/constants';
import { AI_FEATURE } from '@bt/shared/types';

import type { SettingsSearchEntry } from '../types';

const page = 'ai';

export const AI_FEATURE_SETTING_IDS: Record<ConfigurableAIFeature, string> = {
  [AI_FEATURE.categorization]: 'ai-feature-categorization',
  [AI_FEATURE.statementParsing]: 'ai-feature-statement-parsing',
  [AI_FEATURE.investmentTransactionsParsing]: 'ai-feature-investment-transactions-parsing',
  [AI_FEATURE.receiptParsing]: 'ai-feature-receipt-parsing',
  [AI_FEATURE.trackerMatching]: 'ai-feature-tracker-matching',
  [AI_FEATURE.transferMatching]: 'ai-feature-transfer-matching',
};

export const AI_CHAT_SETTINGS_ID = 'ai-chat-settings';
export const AI_CUSTOM_INSTRUCTIONS_SETTING_ID = 'ai-custom-instructions';

const featuresTab = {
  page,
  routeName: ROUTES_NAMES.settingsAiFeatures,
  tabLabelKey: 'settings.ai.tabs.features',
};

const connectedAppsTab = {
  page,
  routeName: ROUTES_NAMES.settingsAiConnectedApps,
  tabLabelKey: 'settings.ai.tabs.connectedApps',
};

export const AI_ENTRIES: SettingsSearchEntry[] = [
  ...Object.values(AI_FEATURE).filter((feature) => feature !== AI_FEATURE.chat).map((feature) => {
    const { nameKey, descriptionKey } = getAIFeatureDisplayInfo({ feature });
    return {
      ...featuresTab,
      id: AI_FEATURE_SETTING_IDS[feature as ConfigurableAIFeature],
      labelKey: nameKey,
      descriptionKey,
    };
  }),
  {
    ...featuresTab,
    id: AI_CHAT_SETTINGS_ID,
    labelKey: 'settings.ai.chat.title',
    descriptionKey: 'settings.ai.chat.description',
  },
  {
    ...featuresTab,
    id: AI_CUSTOM_INSTRUCTIONS_SETTING_ID,
    labelKey: 'settings.ai.customInstructions.title',
    descriptionKey: 'settings.ai.customInstructions.description',
  },
  {
    id: 'ai-connections',
    page,
    routeName: ROUTES_NAMES.settingsAiModels,
    tabLabelKey: 'settings.ai.tabs.models',
    labelKey: 'settings.ai.connections.title',
    descriptionKey: 'settings.ai.connections.description',
  },
  {
    ...connectedAppsTab,
    id: 'ai-mcp-server',
    labelKey: 'settings.aiIntegrations.mcpServer.title',
    descriptionKey: 'settings.aiIntegrations.mcpServer.description',
  },
  {
    ...connectedAppsTab,
    id: 'ai-quick-connect',
    labelKey: 'settings.aiIntegrations.quickConnect.title',
    descriptionKey: 'settings.aiIntegrations.quickConnect.description',
  },
  {
    ...connectedAppsTab,
    id: 'ai-connected-apps',
    labelKey: 'settings.aiIntegrations.connectedApps.title',
    descriptionKey: 'settings.aiIntegrations.connectedApps.description',
  },
];
