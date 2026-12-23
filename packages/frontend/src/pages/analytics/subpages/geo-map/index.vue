<script setup lang="ts">
import { getGeoMap, updateGeoPayeeLocation, updateGeoTransactionLocation } from '@/api/stats';
import InputField from '@/components/fields/input-field.vue';
import { Button } from '@/components/lib/ui/button';
import { Callout } from '@/components/lib/ui/callout';
import { Card } from '@/components/lib/ui/card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/lib/ui/select';
import { useFormatCurrency } from '@/composable/formatters';
import type {
  GeoCityCluster,
  GeoLocationSource,
  GeoMapPeriod,
  GeoPayeeReviewRow,
  GeoTxReviewRow,
} from '@bt/shared/types';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/vue-query';
import { CheckIcon, GlobeIcon, MapPinIcon, SlidersHorizontalIcon, TriangleAlertIcon, XIcon } from '@lucide/vue';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';

const { formatBaseCurrency } = useFormatCurrency();
useI18n();
const queryClient = useQueryClient();

const period = ref<GeoMapPeriod>('1y');
const periods: GeoMapPeriod[] = ['3m', '6m', '1y', 'all'];
const activeTab = ref<'map' | 'payees' | 'transactions'>('map');
const selectedCluster = ref<GeoCityCluster | null>(null);

// Review state
const searchQuery = ref('');
const sourceFilter = ref<'all' | 'auto_city' | 'auto_online' | 'online' | 'payee_saved' | 'tx_gps' | 'unmapped'>('all');
const showCustomCoords = ref(false);
const draftCoords = ref<Record<string, { lat: string; lng: string }>>({});

const mapContainerRef = ref<HTMLElement | null>(null);
let mapInstance: L.Map | null = null;
let markerLayer: L.LayerGroup | null = null;

const { data, isPending, isError, refetch } = useQuery({
  queryKey: ['stats', 'geo-map', period],
  queryFn: () => getGeoMap({ period: period.value }),
  placeholderData: keepPreviousData,
});

const invalidateGeo = () => queryClient.invalidateQueries({ queryKey: ['stats', 'geo-map'] });

const updatePayeeMutation = useMutation({
  mutationFn: updateGeoPayeeLocation,
  onSuccess: invalidateGeo,
});

const updateTxMutation = useMutation({
  mutationFn: updateGeoTransactionLocation,
  onSuccess: invalidateGeo,
});

const initOrUpdateMap = async () => {
  if (activeTab.value !== 'map' || !data.value) return;
  await nextTick();
  const el = mapContainerRef.value;
  if (!el) return;

  if (!mapInstance) {
    mapInstance = L.map(el, {
      center: [47.2, 17.5],
      zoom: 7,
      zoomControl: true,
    });
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(mapInstance);
    markerLayer = L.layerGroup().addTo(mapInstance);
  }

  markerLayer?.clearLayers();
  const clusters = data.value.clusters;
  if (!clusters.length) return;

  const maxSpend = Math.max(1, ...clusters.map((c) => c.totalAmount));
  const bounds: L.LatLngExpression[] = [];

  for (const c of clusters) {
    bounds.push([c.latitude, c.longitude]);
    const radius = Math.max(8, Math.min(28, 8 + Math.sqrt(c.totalAmount / maxSpend) * 20));
    const color = c.source === 'gps' ? '#22c55e' : c.source === 'payee' ? '#3b82f6' : '#a855f7';

    const marker = L.circleMarker([c.latitude, c.longitude], {
      radius,
      color,
      fillColor: color,
      fillOpacity: 0.55,
      weight: 2,
    });

    marker.bindTooltip(`${c.city}: ${formatBaseCurrency(c.totalAmount)} (${c.txCount} tx)`, {
      direction: 'top',
    });

    marker.on('click', () => {
      selectedCluster.value = c;
    });

    markerLayer?.addLayer(marker);
  }

  if (bounds.length === 1) {
    mapInstance.setView(bounds[0]!, 11);
  } else {
    mapInstance.fitBounds(L.latLngBounds(bounds), { padding: [36, 36], maxZoom: 12 });
  }
};

watch([data, activeTab], initOrUpdateMap, { immediate: true });

onBeforeUnmount(() => {
  mapInstance?.remove();
  mapInstance = null;
});

const focusCity = (cluster: GeoCityCluster) => {
  selectedCluster.value = cluster;
  mapInstance?.setView([cluster.latitude, cluster.longitude], 11, { animate: true });
};

const filteredPayees = computed(() => {
  const list = data.value?.payees ?? [];
  const q = searchQuery.value.trim().toLowerCase();
  return list.filter((row) => {
    if (sourceFilter.value !== 'all' && row.source !== sourceFilter.value) return false;
    if (
      q &&
      !row.payeeName.toLowerCase().includes(q) &&
      !(row.cityLabel ?? '').toLowerCase().includes(q) &&
      !row.sampleNote.toLowerCase().includes(q)
    ) {
      return false;
    }
    return true;
  });
});

const filteredTransactions = computed(() => {
  const list = data.value?.transactions ?? [];
  const q = searchQuery.value.trim().toLowerCase();
  return list.filter((row) => {
    if (sourceFilter.value !== 'all' && row.source !== sourceFilter.value) return false;
    if (
      q &&
      !row.payeeName.toLowerCase().includes(q) &&
      !(row.cityLabel ?? '').toLowerCase().includes(q) &&
      !row.note.toLowerCase().includes(q)
    ) {
      return false;
    }
    return true;
  });
});

const getDraft = (key: string, lat: number | null, lng: number | null) => {
  if (!draftCoords.value[key]) {
    draftCoords.value[key] = {
      lat: lat !== null ? String(lat) : '',
      lng: lng !== null ? String(lng) : '',
    };
  }
  return draftCoords.value[key]!;
};

const applyPresetToPayee = (row: GeoPayeeReviewRow, presetName: unknown) => {
  if (typeof presetName !== 'string') return;
  const preset = data.value?.presets.find((p) => p.name === presetName);
  if (!preset) return;
  draftCoords.value[row.payeeId] = { lat: String(preset.latitude), lng: String(preset.longitude) };
  updatePayeeMutation.mutate({
    payeeId: row.payeeId,
    latitude: preset.latitude,
    longitude: preset.longitude,
    isOnline: false,
  });
};

const savePayeeRow = (row: GeoPayeeReviewRow) => {
  const d = getDraft(row.payeeId, row.latitude, row.longitude);
  const lat = Number(d.lat);
  const lng = Number(d.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
  updatePayeeMutation.mutate({ payeeId: row.payeeId, latitude: lat, longitude: lng, isOnline: false });
};

const markOnlineRow = (row: GeoPayeeReviewRow) => {
  draftCoords.value[row.payeeId] = { lat: '', lng: '' };
  updatePayeeMutation.mutate({ payeeId: row.payeeId, latitude: null, longitude: null, isOnline: true });
};

const clearPayeeRow = (row: GeoPayeeReviewRow) => {
  draftCoords.value[row.payeeId] = { lat: '', lng: '' };
  updatePayeeMutation.mutate({ payeeId: row.payeeId, latitude: null, longitude: null, isOnline: false });
};

const applyPresetToTx = (row: GeoTxReviewRow, presetName: unknown) => {
  if (typeof presetName !== 'string') return;
  const preset = data.value?.presets.find((p) => p.name === presetName);
  if (!preset) return;
  draftCoords.value[row.txId] = { lat: String(preset.latitude), lng: String(preset.longitude) };
  updateTxMutation.mutate({
    txId: row.txId,
    latitude: preset.latitude,
    longitude: preset.longitude,
  });
};

const saveTxRow = (row: GeoTxReviewRow) => {
  const d = getDraft(row.txId, row.latitude, row.longitude);
  const lat = Number(d.lat);
  const lng = Number(d.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
  updateTxMutation.mutate({ txId: row.txId, latitude: lat, longitude: lng });
};

const clearTxRow = (row: GeoTxReviewRow) => {
  draftCoords.value[row.txId] = { lat: '', lng: '' };
  updateTxMutation.mutate({ txId: row.txId, latitude: null, longitude: null });
};

const sourceBadgeClass = (src: GeoLocationSource) => {
  if (src === 'payee_saved') return 'bg-blue-500/15 text-blue-400';
  if (src === 'auto_city') return 'bg-purple-500/15 text-purple-400';
  if (src === 'online') return 'bg-cyan-500/15 text-cyan-400';
  if (src === 'auto_online') return 'bg-teal-500/15 text-teal-400';
  if (src === 'tx_gps') return 'bg-emerald-500/15 text-emerald-400';
  return 'bg-muted text-muted-foreground';
};
</script>

<template>
  <div class="space-y-5">
    <!-- Top bar: Period + View Tabs -->
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="bg-muted inline-flex rounded-md p-0.5 text-xs">
        <button
          v-for="p in periods"
          :key="p"
          type="button"
          class="rounded px-3 py-1 font-medium transition-colors"
          :class="period === p ? 'bg-background text-foreground shadow-xs' : 'text-muted-foreground'"
          @click="period = p"
        >
          {{ $t(`analytics.geoMap.periods.${p}`) }}
        </button>
      </div>

      <div class="bg-muted inline-flex flex-wrap rounded-md p-0.5 text-xs">
        <button
          type="button"
          class="rounded px-3 py-1 font-medium transition-colors"
          :class="activeTab === 'map' ? 'bg-background text-foreground shadow-xs' : 'text-muted-foreground'"
          @click="activeTab = 'map'"
        >
          {{ $t('analytics.geoMap.tabs.map') }}
        </button>
        <button
          type="button"
          class="rounded px-3 py-1 font-medium transition-colors"
          :class="activeTab === 'payees' ? 'bg-background text-foreground shadow-xs' : 'text-muted-foreground'"
          @click="activeTab = 'payees'"
        >
          {{ $t('analytics.geoMap.tabs.payees', { count: data?.payees.length ?? 0 }) }}
        </button>
        <button
          type="button"
          class="rounded px-3 py-1 font-medium transition-colors"
          :class="activeTab === 'transactions' ? 'bg-background text-foreground shadow-xs' : 'text-muted-foreground'"
          @click="activeTab = 'transactions'"
        >
          {{ $t('analytics.geoMap.tabs.transactions', { count: data?.transactions.length ?? 0 }) }}
        </button>
      </div>
    </div>

    <div v-if="isPending && !data" class="border-border bg-card h-[480px] animate-pulse rounded-lg border" />

    <Callout v-else-if="isError" variant="warning">
      <div class="flex items-center justify-between gap-3">
        <span class="flex items-center gap-2">
          <TriangleAlertIcon class="size-4" />
          {{ $t('analytics.geoMap.loadError') }}
        </span>
        <Button size="sm" variant="outline" @click="refetch()">
          {{ $t('common.actions.retry') }}
        </Button>
      </div>
    </Callout>

    <template v-if="data">
      <!-- KPI Strip -->
      <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Card class="p-4">
          <div class="text-muted-foreground text-xs">{{ $t('analytics.geoMap.kpi.coverage') }}</div>
          <div class="mt-1 text-xl font-bold">{{ formatBaseCurrency(data.mappedAmount) }}</div>
          <div class="text-muted-foreground mt-0.5 text-xs">
            {{ $t('analytics.geoMap.kpi.txCoverage', { mapped: data.mappedTxCount, total: data.totalTxCount }) }}
          </div>
        </Card>

        <Card class="p-4">
          <div class="text-muted-foreground text-xs">{{ $t('analytics.geoMap.kpi.online') }}</div>
          <div class="mt-1 text-xl font-bold text-cyan-400">{{ formatBaseCurrency(data.onlineAmount) }}</div>
          <div class="text-muted-foreground mt-0.5 text-xs">
            {{ $t('analytics.geoMap.kpi.onlineCount', { count: data.onlineTxCount }) }}
          </div>
        </Card>

        <Card class="p-4">
          <div class="text-muted-foreground text-xs">{{ $t('analytics.geoMap.kpi.cities') }}</div>
          <div class="mt-1 text-xl font-bold">{{ data.clusters.length }}</div>
        </Card>

        <Card class="p-4">
          <div class="text-muted-foreground text-xs">{{ $t('analytics.geoMap.kpi.topCity') }}</div>
          <div class="mt-1 text-xl font-bold">{{ data.clusters[0]?.city ?? '—' }}</div>
          <div v-if="data.clusters[0]" class="text-muted-foreground mt-0.5 text-xs">
            {{ formatBaseCurrency(data.clusters[0].totalAmount) }} · {{ data.clusters[0].txCount }} tx
          </div>
        </Card>
      </div>

      <!-- TAB 1: Map & Cities -->
      <div v-if="activeTab === 'map'" class="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <Card class="overflow-hidden p-2">
          <div ref="mapContainerRef" class="geo-dark-map h-[500px] w-full rounded-md" />
        </Card>

        <div class="space-y-4">
          <Card v-if="selectedCluster" class="space-y-2 p-4 text-xs">
            <div class="flex items-center justify-between">
              <div class="flex items-center gap-1.5 text-sm font-semibold">
                <MapPinIcon class="text-primary size-4" />
                {{ selectedCluster.city }}
              </div>
              <span class="font-bold">{{ formatBaseCurrency(selectedCluster.totalAmount) }}</span>
            </div>
            <div class="divide-border divide-y">
              <div
                v-for="p in selectedCluster.topPayees"
                :key="p.name"
                class="flex justify-between py-1.5"
              >
                <span class="truncate">{{ p.name }} ({{ p.count }})</span>
                <span class="font-medium">{{ formatBaseCurrency(p.amount) }}</span>
              </div>
            </div>
          </Card>

          <Card class="space-y-1.5 p-3">
            <div class="text-muted-foreground px-1 text-xs font-semibold uppercase">
              {{ $t('analytics.geoMap.citiesTitle') }}
            </div>
            <div class="max-h-96 space-y-1 overflow-y-auto">
              <button
                v-for="c in data.clusters"
                :key="c.key"
                type="button"
                class="hover:bg-muted/60 flex w-full cursor-pointer items-center justify-between rounded-md px-2.5 py-2 text-left text-xs transition-colors"
                :class="selectedCluster?.key === c.key ? 'bg-muted' : ''"
                @click="focusCity(c)"
              >
                <span class="font-medium">{{ c.city }}</span>
                <span class="text-muted-foreground">
                  {{ formatBaseCurrency(c.totalAmount) }} · {{ c.txCount }} tx
                </span>
              </button>
            </div>
          </Card>
        </div>
      </div>

      <!-- TAB 2 & 3: Review Payees / Review Transactions -->
      <Card v-else class="space-y-4 p-4">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div class="flex flex-wrap items-center gap-2">
            <InputField
              v-model="searchQuery"
              type="text"
              size="sm"
              class="w-64"
              :placeholder="$t('analytics.geoMap.review.searchPlaceholder')"
            />
            <Button
              size="sm"
              :variant="showCustomCoords ? 'default' : 'outline'"
              @click="showCustomCoords = !showCustomCoords"
            >
              <SlidersHorizontalIcon class="mr-1.5 size-3.5" />
              {{ $t('analytics.geoMap.review.customCoords') }}
            </Button>
          </div>

          <div class="bg-muted inline-flex flex-wrap rounded-md p-0.5 text-xs">
            <button
              v-for="f in (['all', 'auto_city', 'auto_online', 'online', 'payee_saved', 'tx_gps', 'unmapped'] as const)"
              :key="f"
              type="button"
              class="rounded px-2.5 py-1 font-medium transition-colors"
              :class="sourceFilter === f ? 'bg-background text-foreground shadow-xs' : 'text-muted-foreground'"
              @click="sourceFilter = f"
            >
              {{
                f === 'tx_gps'
                  ? $t('analytics.geoMap.review.sources.tx_gps')
                  : $t(`analytics.geoMap.review.filters.${f}`)
              }}
            </button>
          </div>
        </div>

        <!-- PAYEE REVIEW LIST -->
        <template v-if="activeTab === 'payees'">
          <p v-if="!filteredPayees.length" class="text-muted-foreground py-6 text-center text-xs">
            {{ $t('analytics.geoMap.review.empty') }}
          </p>

          <div v-else class="divide-border divide-y text-xs">
            <div
              v-for="row in filteredPayees"
              :key="row.payeeId"
              class="flex flex-col gap-2 py-3 lg:flex-row lg:items-center lg:justify-between"
            >
              <div class="min-w-0 space-y-0.5">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="font-semibold">{{ row.payeeName }}</span>
                  <span
                    class="rounded px-1.5 py-0.5 text-[10px] font-medium"
                    :class="sourceBadgeClass(row.source)"
                  >
                    {{ $t(`analytics.geoMap.review.sources.${row.source}`) }}
                    <span v-if="row.cityLabel && row.cityLabel !== 'Online'"> · {{ row.cityLabel }}</span>
                  </span>
                  <span class="text-muted-foreground">
                    {{ formatBaseCurrency(row.totalAmount) }} · {{ row.txCount }} tx
                  </span>
                </div>
                <div v-if="row.sampleNote" class="text-muted-foreground truncate text-[11px]">
                  {{ row.sampleNote }}
                </div>
              </div>

              <div class="flex flex-wrap items-center gap-2">
                <Select
                  :model-value="row.cityLabel && row.cityLabel !== 'Online' ? row.cityLabel : ''"
                  @update:model-value="applyPresetToPayee(row, $event)"
                >
                  <SelectTrigger class="h-8 w-44 text-xs">
                    <SelectValue :placeholder="$t('analytics.geoMap.review.pickCity')" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem v-for="preset in data.presets" :key="preset.name" :value="preset.name">
                      {{ preset.name }}
                    </SelectItem>
                  </SelectContent>
                </Select>

                <template v-if="showCustomCoords">
                  <InputField
                    v-model="getDraft(row.payeeId, row.latitude, row.longitude).lat"
                    type="text"
                    size="sm"
                    placeholder="Lat"
                    class="w-24"
                  />
                  <InputField
                    v-model="getDraft(row.payeeId, row.latitude, row.longitude).lng"
                    type="text"
                    size="sm"
                    placeholder="Lng"
                    class="w-24"
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    :disabled="updatePayeeMutation.isPending.value"
                    @click="savePayeeRow(row)"
                  >
                    <CheckIcon class="mr-1 size-3" />
                    {{ $t('analytics.geoMap.review.save') }}
                  </Button>
                </template>

                <Button
                  v-else-if="row.source === 'auto_city' && row.latitude !== null"
                  size="sm"
                  variant="outline"
                  :disabled="updatePayeeMutation.isPending.value"
                  @click="savePayeeRow(row)"
                >
                  <CheckIcon class="mr-1 size-3" />
                  {{ $t('analytics.geoMap.review.confirm') }}
                </Button>

                <Button
                  size="sm"
                  :variant="row.source === 'online' ? 'default' : 'outline'"
                  :disabled="updatePayeeMutation.isPending.value"
                  @click="markOnlineRow(row)"
                >
                  <GlobeIcon class="mr-1 size-3" />
                  {{ $t('analytics.geoMap.review.markOnline') }}
                </Button>

                <Button
                  v-if="row.source === 'payee_saved' || row.source === 'online'"
                  size="icon-sm"
                  variant="ghost"
                  :title="$t('analytics.geoMap.review.clear')"
                  @click="clearPayeeRow(row)"
                >
                  <XIcon class="size-3.5" />
                </Button>
              </div>
            </div>
          </div>
        </template>

        <!-- PER-TRANSACTION REVIEW LIST (for multi-branch stores like Burger King, Lidl, Spar) -->
        <template v-else>
          <p v-if="!filteredTransactions.length" class="text-muted-foreground py-6 text-center text-xs">
            {{ $t('analytics.geoMap.review.empty') }}
          </p>

          <div v-else class="divide-border divide-y text-xs">
            <div
              v-for="tx in filteredTransactions"
              :key="tx.txId"
              class="flex flex-col gap-2 py-3 lg:flex-row lg:items-center lg:justify-between"
            >
              <div class="min-w-0 space-y-0.5">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="font-semibold">{{ tx.payeeName }}</span>
                  <span
                    class="rounded px-1.5 py-0.5 text-[10px] font-medium"
                    :class="sourceBadgeClass(tx.source)"
                  >
                    {{ $t(`analytics.geoMap.review.sources.${tx.source}`) }}
                    <span v-if="tx.cityLabel && tx.cityLabel !== 'Online'"> · {{ tx.cityLabel }}</span>
                  </span>
                  <span class="text-muted-foreground">{{ tx.date }}</span>
                  <span class="font-medium">{{ formatBaseCurrency(tx.amount) }}</span>
                </div>
                <div v-if="tx.note" class="text-muted-foreground truncate text-[11px]">
                  {{ tx.note }}
                </div>
              </div>

              <div class="flex flex-wrap items-center gap-2">
                <Select
                  :model-value="tx.cityLabel && tx.cityLabel !== 'Online' ? tx.cityLabel : ''"
                  @update:model-value="applyPresetToTx(tx, $event)"
                >
                  <SelectTrigger class="h-8 w-44 text-xs">
                    <SelectValue :placeholder="$t('analytics.geoMap.review.pickCity')" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem v-for="preset in data.presets" :key="preset.name" :value="preset.name">
                      {{ preset.name }}
                    </SelectItem>
                  </SelectContent>
                </Select>

                <template v-if="showCustomCoords">
                  <InputField
                    v-model="getDraft(tx.txId, tx.latitude, tx.longitude).lat"
                    type="text"
                    size="sm"
                    placeholder="Lat"
                    class="w-24"
                  />
                  <InputField
                    v-model="getDraft(tx.txId, tx.latitude, tx.longitude).lng"
                    type="text"
                    size="sm"
                    placeholder="Lng"
                    class="w-24"
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    :disabled="updateTxMutation.isPending.value"
                    @click="saveTxRow(tx)"
                  >
                    <CheckIcon class="mr-1 size-3" />
                    {{ $t('analytics.geoMap.review.save') }}
                  </Button>
                </template>

                <Button
                  v-if="tx.source === 'tx_gps'"
                  size="icon-sm"
                  variant="ghost"
                  :title="$t('analytics.geoMap.review.clear')"
                  @click="clearTxRow(tx)"
                >
                  <XIcon class="size-3.5" />
                </Button>
              </div>
            </div>
          </div>
        </template>
      </Card>
    </template>
  </div>
</template>

<style scoped>
.geo-dark-map :deep(.leaflet-tile-pane) {
  filter: invert(100%) hue-rotate(180deg) brightness(92%) contrast(88%);
}
</style>
