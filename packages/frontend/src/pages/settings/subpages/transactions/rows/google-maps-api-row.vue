<template>
  <SettingRow
    setting-id="google-maps-api"
    :label="$t('settings.general.googleMapsApi.label')"
    :description="$t('settings.general.googleMapsApi.description')"
  >
    <div class="flex w-full max-w-md items-center gap-2">
      <div class="relative flex-1">
        <input
          v-model="apiKeyInput"
          :type="showKey ? 'text' : 'password'"
          :placeholder="$t('settings.general.googleMapsApi.placeholder')"
          :disabled="isPatching || !userSettings"
          class="border-input bg-background text-foreground focus:ring-primary h-9 w-full rounded-md border pr-9 pl-2.5 text-sm focus:ring-1 focus:outline-none"
        />
        <button
          type="button"
          class="text-muted-foreground hover:text-foreground absolute top-1/2 right-2 -translate-y-1/2 cursor-pointer"
          @click="showKey = !showKey"
        >
          <EyeOffIcon v-if="showKey" class="size-4" />
          <EyeIcon v-else class="size-4" />
        </button>
      </div>
      <Button size="sm" :disabled="isPatching || !userSettings" @click="saveKey">
        {{ $t('settings.general.googleMapsApi.save') }}
      </Button>
      <Button
        v-if="userSettings?.googleMapsApiKey"
        size="sm"
        variant="outline"
        :disabled="isPatching"
        @click="clearKey"
      >
        {{ $t('settings.general.googleMapsApi.clear') }}
      </Button>
    </div>
  </SettingRow>
</template>

<script setup lang="ts">
import { Button } from '@/components/lib/ui/button';
import { useNotificationCenter } from '@/components/notification-center';
import { useUserSettings } from '@/composable/data-queries/user-settings';
import SettingRow from '@/pages/settings/components/setting-row.vue';
import { EyeIcon, EyeOffIcon } from '@lucide/vue';
import { ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';

const { t } = useI18n();
const { addSuccessNotification } = useNotificationCenter();
const { data: userSettings, patch, isPatching } = useUserSettings();

const apiKeyInput = ref('');
const showKey = ref(false);

watch(
  () => userSettings.value?.googleMapsApiKey,
  (val) => {
    apiKeyInput.value = val ?? '';
  },
  { immediate: true },
);

const saveKey = () => {
  const trimmed = apiKeyInput.value.trim();
  patch(
    { googleMapsApiKey: trimmed || null },
    {
      onSuccess: () => {
        addSuccessNotification(
          trimmed
            ? t('settings.general.googleMapsApi.savedNotification')
            : t('settings.general.googleMapsApi.clearedNotification'),
        );
      },
    },
  );
};

const clearKey = () => {
  apiKeyInput.value = '';
  patch(
    { googleMapsApiKey: null },
    {
      onSuccess: () => {
        addSuccessNotification(t('settings.general.googleMapsApi.clearedNotification'));
      },
    },
  );
};
</script>
