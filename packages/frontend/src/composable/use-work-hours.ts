import { areAmountsHidden } from '@/js/helpers/formatters';
import { useLocalStorage } from '@vueuse/core';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

export interface WorkHoursSettings {
  enabled: boolean;
  mode: 'hourly' | 'monthly';
  hourlyRate: number;
  monthlyIncome: number;
  monthlyHours: number;
  hoursPerWorkday: number;
  minThreshold: number;
  showInTransactionList: boolean;
}

const DEFAULT_SETTINGS: WorkHoursSettings = {
  enabled: false,
  mode: 'hourly',
  hourlyRate: 3500,
  monthlyIncome: 560000,
  monthlyHours: 160,
  hoursPerWorkday: 8,
  minThreshold: 0,
  showInTransactionList: true,
};

const settingsRef = useLocalStorage<WorkHoursSettings>('mm_work_hours_settings_v1', { ...DEFAULT_SETTINGS }, {
  mergeDefaults: true,
});

export const useWorkHours = () => {
  const { t } = useI18n();

  const effectiveHourlyRate = computed(() => {
    if (settingsRef.value.mode === 'monthly') {
      const hours = Number(settingsRef.value.monthlyHours);
      const income = Number(settingsRef.value.monthlyIncome);
      if (!Number.isFinite(hours) || hours <= 0 || !Number.isFinite(income) || income <= 0) return 0;
      return income / hours;
    }
    const rate = Number(settingsRef.value.hourlyRate);
    return Number.isFinite(rate) && rate > 0 ? rate : 0;
  });

  const computeWorkHours = (amount: number): number | null => {
    const rate = effectiveHourlyRate.value;
    if (rate <= 0) return null;
    const abs = Math.abs(amount);
    if (!Number.isFinite(abs) || abs === 0) return null;
    return abs / rate;
  };

  const formatWorkHours = (
    amount: number,
    options: { ignoreEnabled?: boolean; ignoreThreshold?: boolean; includeDays?: boolean } = {},
  ): string | null => {
    if (areAmountsHidden.value) return null;
    if (!options.ignoreEnabled && !settingsRef.value.enabled) return null;
    const abs = Math.abs(amount);
    if (!options.ignoreThreshold && abs < (Number(settingsRef.value.minThreshold) || 0)) return null;
    const hours = computeWorkHours(abs);
    if (hours === null) return null;

    if (hours < 1) {
      return `${Math.max(1, Math.round(hours * 60))}${t('common.workHours.minuteShort')}`;
    }

    const hoursPerDay = Math.max(1, Number(settingsRef.value.hoursPerWorkday) || 8);
    if (options.includeDays && hours >= hoursPerDay) {
      const days = hours / hoursPerDay;
      return `${hours.toFixed(1)}${t('common.workHours.hourShort')} (${days.toFixed(1)}${t('common.workHours.dayShort')})`;
    }

    return `${hours >= 100 ? Math.round(hours) : hours.toFixed(1)}${t('common.workHours.hourShort')}`;
  };

  return {
    settings: settingsRef,
    effectiveHourlyRate,
    computeWorkHours,
    formatWorkHours,
  };
};
