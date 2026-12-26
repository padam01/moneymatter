<template>
  <SettingRow
    setting-id="google-maps-api"
    :label="$t('settings.general.googleMapsApi.label')"
    :description="$t('settings.general.googleMapsApi.description')"
  >
    <div class="flex w-full max-w-md items-center gap-2">
      <div class="relative flex-1">
        <InputField
          v-model="apiKeyInput"
          :type="showKey ? 'text' : 'password'"
          :placeholder="$t('settings.general.googleMapsApi.placeholder')"
          :disabled="isPatching || !userSettings"
          size="sm"
        >
          <template #iconTrailing>
            <button
              type="button"
              class="text-muted-foreground hover:text-foreground cursor-pointer"
              @click="showKey = !showKey"
            >
              <EyeOffIcon v-if="showKey" class="size-4" />
              <EyeIcon v-else class="size-4" />
            </button>
          </template>
        </InputField>
      </div>
      <span
        v-if="userSettings?.hasGoogleMapsApiKey"
        class="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-xs font-medium text-emerald-600 dark:text-emerald-400"
        :title="$t('settings.general.googleMapsApi.configured')"
      >
        <CheckIcon class="size-3" />
      </span>
      <Button size="sm" :disabled="isPatching || !userSettings || !apiKeyInput.trim()" @click="saveKey">
        {{ $t('settings.general.googleMapsApi.save') }}
      </Button>
      <Button
        v-if="userSettings?.hasGoogleMapsApiKey"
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
import InputField from '@/components/fields/input-field.vue';
import { Button } from '@/components/lib/ui/button';
import { useNotificationCenter } from '@/components/notification-center';
import { useUserSettings } from '@/composable/data-queries/user-settings';
import { extractApiErrorMessage } from '@/js/errors';
import SettingRow from '@/pages/settings/components/setting-row.vue';
import { CheckIcon, EyeIcon, EyeOffIcon } from '@lucide/vue';
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';

const { t } = useI18n();
const { addSuccessNotification, addErrorNotification } = useNotificationCenter();
const { data: userSettings, patch, isPatching } = useUserSettings();

const apiKeyInput = ref('');
const showKey = ref(false);

const saveKey = () => {
  const trimmed = apiKeyInput.value.trim();
  if (!trimmed) return;
  patch(
    { googleMapsApiKey: trimmed },
    {
      onSuccess: () => {
        apiKeyInput.value = '';
        addSuccessNotification(t('settings.general.googleMapsApi.savedNotification'));
      },
      onError: (err) => {
        addErrorNotification(extractApiErrorMessage(err) ?? t('errors.api.unexpectedError'));
      },
    },
  );
};

const clearKey = () => {
  patch(
    { googleMapsApiKey: null },
    {
      onSuccess: () => {
        apiKeyInput.value = '';
        addSuccessNotification(t('settings.general.googleMapsApi.clearedNotification'));
      },
      onError: (err) => {
        addErrorNotification(extractApiErrorMessage(err) ?? t('errors.api.unexpectedError'));
      },
    },
  );
};
</script>
