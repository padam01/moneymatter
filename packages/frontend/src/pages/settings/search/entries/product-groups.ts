import { ROUTES_NAMES } from '@/routes/constants';

import type { SettingsSearchEntry } from '../types';

const page = 'product-groups';

export const PRODUCT_GROUPS_ENTRIES: SettingsSearchEntry[] = [
  {
    id: 'product-groups',
    page,
    routeName: ROUTES_NAMES.settingsProductGroups,
    isTab: true,
    labelKey: 'settings.navigation.productGroups',
    descriptionKey: 'settings.productGroups.aiPreferences.description',
  },
];
