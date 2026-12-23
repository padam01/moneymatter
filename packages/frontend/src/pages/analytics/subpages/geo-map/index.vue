<script setup lang="ts">
import { getGeoMap, updateGeoPayeeLocation, updateGeoTransactionLocation } from '@/api/stats';
import InputField from '@/components/fields/input-field.vue';
import { Button } from '@/components/lib/ui/button';
import { Callout } from '@/components/lib/ui/callout';
import { Card } from '@/components/lib/ui/card';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/lib/ui/dialog';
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
  GeoPinPoint,
  GeoTxReviewRow,
} from '@bt/shared/types';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/vue-query';
import {
  CheckIcon,
  GlobeIcon,
  MapPinIcon,
  PencilIcon,
  SearchIcon,
  TriangleAlertIcon,
  XIcon,
} from '@lucide/vue';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';

const { formatBaseCurrency } = useFormatCurrency();
useI18n();
const queryClient = useQueryClient();

const PAGE_SIZE = 25;
const PIN_ZOOM_THRESHOLD = 11;

const period = ref<GeoMapPeriod>('1y');
const periods: GeoMapPeriod[] = ['3m', '6m', '1y', 'all'];
const activeTab = ref<'map' | 'payees' | 'transactions'>('map');
const selectedCluster = ref<GeoCityCluster | null>(null);
const currentZoom = ref(7);

// Review list state (lightweight, paginated)
const searchQuery = ref('');
const sourceFilter = ref<
  'all' | 'auto_city' | 'auto_online' | 'online' | 'payee_saved' | 'tx_gps' | 'unmapped'
>('all');
const page = ref(1);

watch([searchQuery, sourceFilter, activeTab], () => {
  page.value = 1;
});

// Single Location Picker Modal state
type EditTarget =
  | { kind: 'payee'; row: GeoPayeeReviewRow }
  | { kind: 'tx'; row: GeoTxReviewRow }
  | null;

const editTarget = ref<EditTarget>(null);
const modalLat = ref('');
const modalLng = ref('');
const modalPreset = ref('');
const geoSearchQuery = ref('');
const geoSearching = ref(false);
const geoSearchEmpty = ref(false);
const geoResults = ref<Array<{ display_name: string; lat: string; lon: string }>>([]);

const mainMapRef = ref<HTMLElement | null>(null);
let mainMap: L.Map | null = null;
let mainLayer: L.LayerGroup | null = null;

const modalMapRef = ref<HTMLElement | null>(null);
let modalMap: L.Map | null = null;
let modalMarker: L.CircleMarker | null = null;

const { data, isPending, isError, refetch } = useQuery({
  queryKey: ['stats', 'geo-map', period],
  queryFn: () => getGeoMap({ period: period.value }),
  placeholderData: keepPreviousData,
});

const invalidateGeo = () => queryClient.invalidateQueries({ queryKey: ['stats', 'geo-map'] });

const updatePayeeMutation = useMutation({
  mutationFn: updateGeoPayeeLocation,
  onSuccess: () => {
    invalidateGeo();
    editTarget.value = null;
  },
});

const updateTxMutation = useMutation({
  mutationFn: updateGeoTransactionLocation,
  onSuccess: () => {
    invalidateGeo();
    editTarget.value = null;
  },
});

const renderMainMarkers = () => {
  if (!mainMap || !mainLayer || !data.value) return;
  mainLayer.clearLayers();
  const z = mainMap.getZoom();
  currentZoom.value = z;

  if (z >= PIN_ZOOM_THRESHOLD && data.value.pins.length > 0) {
    // Detailed per-transaction / per-store pins
    const seen = new Map<string, number>();
    for (const pin of data.value.pins) {
      const coordKey = `${pin.latitude.toFixed(4)}:${pin.longitude.toFixed(4)}`;
      const idx = seen.get(coordKey) ?? 0;
      seen.set(coordKey, idx + 1);
      // Small deterministic spiral offset if multiple purchases share exact same coords
      const angle = idx * 1.1;
      const offset = idx === 0 ? 0 : 0.0007 * Math.sqrt(idx);
      const lat = pin.latitude + Math.sin(angle) * offset;
      const lng = pin.longitude + Math.cos(angle) * offset;

      const color = pin.source === 'gps' ? '#22c55e' : pin.source === 'payee' ? '#3b82f6' : '#a855f7';
      const marker = L.circleMarker([lat, lng], {
        radius: 7,
        color: '#ffffff',
        fillColor: color,
        fillOpacity: 0.9,
        weight: 1.5,
      });
      marker.bindTooltip(
        `<strong>${pin.payeeName}</strong><br/>${formatBaseCurrency(pin.amount)} · ${pin.date}${pin.note ? `<br/>${pin.note}` : ''}`,
        { direction: 'top' },
      );
      mainLayer.addLayer(marker);
    }
    return;
  }

  // City cluster bubbles
  const clusters = data.value.clusters;
  if (!clusters.length) return;
  const maxSpend = Math.max(1, ...clusters.map((c) => c.totalAmount));

  for (const c of clusters) {
    const radius = Math.max(9, Math.min(28, 9 + Math.sqrt(c.totalAmount / maxSpend) * 19));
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
      mainMap?.setView([c.latitude, c.longitude], 12, { animate: true });
    });
    mainLayer.addLayer(marker);
  }
};

const initOrUpdateMainMap = async () => {
  if (activeTab.value !== 'map' || !data.value) return;
  await nextTick();
  const el = mainMapRef.value;
  if (!el) return;

  if (!mainMap) {
    mainMap = L.map(el, {
      center: [47.2, 17.5],
      zoom: 7,
      zoomControl: true,
    });
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(mainMap);
    mainLayer = L.layerGroup().addTo(mainMap);
    mainMap.on('zoomend', renderMainMarkers);

    const clusters = data.value.clusters;
    if (clusters.length === 1) {
      mainMap.setView([clusters[0]!.latitude, clusters[0]!.longitude], 12);
    } else if (clusters.length > 1) {
      const bounds = clusters.map((c) => [c.latitude, c.longitude] as L.LatLngExpression);
      mainMap.fitBounds(L.latLngBounds(bounds), { padding: [36, 36], maxZoom: 10 });
    }
  }

  renderMainMarkers();
};

watch([data, activeTab], () => {
  if (activeTab.value !== 'map' && mainMap) {
    mainMap.remove();
    mainMap = null;
    mainLayer = null;
  }
  initOrUpdateMainMap();
}, { immediate: true });

onBeforeUnmount(() => {
  mainMap?.remove();
  mainMap = null;
  modalMap?.remove();
  modalMap = null;
});

const focusCity = (cluster: GeoCityCluster) => {
  selectedCluster.value = cluster;
  mainMap?.setView([cluster.latitude, cluster.longitude], 12, { animate: true });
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

const activeTotalCount = computed(() =>
  activeTab.value === 'payees' ? filteredPayees.value.length : filteredTransactions.value.length,
);

const totalPages = computed(() => Math.max(1, Math.ceil(activeTotalCount.value / PAGE_SIZE)));

const pagedPayees = computed(() => {
  const start = (page.value - 1) * PAGE_SIZE;
  return filteredPayees.value.slice(start, start + PAGE_SIZE);
});

const pagedTransactions = computed(() => {
  const start = (page.value - 1) * PAGE_SIZE;
  return filteredTransactions.value.slice(start, start + PAGE_SIZE);
});

const syncModalPin = (lat: number, lng: number, pan = true) => {
  modalLat.value = lat.toFixed(5);
  modalLng.value = lng.toFixed(5);
  if (!modalMap) return;
  if (modalMarker) {
    modalMarker.setLatLng([lat, lng]);
  } else {
    modalMarker = L.circleMarker([lat, lng], {
      radius: 8,
      color: '#ffffff',
      fillColor: '#3b82f6',
      fillOpacity: 0.9,
      weight: 2,
    }).addTo(modalMap);
  }
  if (pan) modalMap.setView([lat, lng], Math.max(modalMap.getZoom(), 12));
};

const openModal = async (target: EditTarget) => {
  editTarget.value = target;
  geoSearchQuery.value = '';
  geoResults.value = [];
  geoSearchEmpty.value = false;

  const lat = target?.row.latitude ?? 47.2307;
  const lng = target?.row.longitude ?? 16.6218;
  modalLat.value = target?.row.latitude !== null && target?.row.latitude !== undefined ? String(target.row.latitude) : '';
  modalLng.value = target?.row.longitude !== null && target?.row.longitude !== undefined ? String(target.row.longitude) : '';
  modalPreset.value =
    target?.row.cityLabel && target.row.cityLabel !== 'Online' ? target.row.cityLabel : '';

  await nextTick();
  await new Promise((r) => setTimeout(r, 60));
  if (modalMap) {
    modalMap.remove();
    modalMap = null;
    modalMarker = null;
  }
  if (!modalMapRef.value) return;
  modalMap = L.map(modalMapRef.value, { center: [lat, lng], zoom: target?.row.latitude ? 12 : 7 });
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '&copy; OpenStreetMap',
    maxZoom: 19,
  }).addTo(modalMap);

  if (target?.row.latitude !== null && target?.row.longitude !== null && target?.row.latitude !== undefined && target?.row.longitude !== undefined) {
    syncModalPin(target.row.latitude, target.row.longitude, false);
  }

  modalMap.on('click', (e: L.LeafletMouseEvent) => {
    modalPreset.value = '';
    syncModalPin(e.latlng.lat, e.latlng.lng, false);
  });
};

const closeModal = () => {
  editTarget.value = null;
  if (modalMap) {
    modalMap.remove();
    modalMap = null;
    modalMarker = null;
  }
};

const onModalPresetChange = (name: unknown) => {
  if (typeof name !== 'string') return;
  modalPreset.value = name;
  const preset = data.value?.presets.find((p) => p.name === name);
  if (preset) syncModalPin(preset.latitude, preset.longitude, true);
};

const searchOpenStreetMap = async () => {
  const q = geoSearchQuery.value.trim();
  if (!q) return;
  geoSearching.value = true;
  geoSearchEmpty.value = false;
  try {
    const res = await fetch(
      `https://nominatim.openstreetmap.org/search?format=json&limit=5&q=${encodeURIComponent(q)}`,
    );
    const items = (await res.json()) as Array<{ display_name: string; lat: string; lon: string }>;
    geoResults.value = items;
    geoSearchEmpty.value = items.length === 0;
  } catch {
    geoResults.value = [];
    geoSearchEmpty.value = true;
  } finally {
    geoSearching.value = false;
  }
};

const pickGeoResult = (item: { display_name: string; lat: string; lon: string }) => {
  const lat = Number(item.lat);
  const lng = Number(item.lon);
  if (Number.isFinite(lat) && Number.isFinite(lng)) {
    modalPreset.value = '';
    syncModalPin(lat, lng, true);
  }
};

const saveModal = () => {
  if (!editTarget.value) return;
  const lat = Number(modalLat.value);
  const lng = Number(modalLng.value);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;

  if (editTarget.value.kind === 'payee') {
    updatePayeeMutation.mutate({
      payeeId: editTarget.value.row.payeeId,
      latitude: lat,
      longitude: lng,
      isOnline: false,
    });
  } else {
    updateTxMutation.mutate({
      txId: editTarget.value.row.txId,
      latitude: lat,
      longitude: lng,
    });
  }
};

const markOnlineFromModal = () => {
  if (editTarget.value?.kind !== 'payee') return;
  updatePayeeMutation.mutate({
    payeeId: editTarget.value.row.payeeId,
    latitude: null,
    longitude: null,
    isOnline: true,
  });
};

const clearFromModal = () => {
  if (!editTarget.value) return;
  if (editTarget.value.kind === 'payee') {
    updatePayeeMutation.mutate({
      payeeId: editTarget.value.row.payeeId,
      latitude: null,
      longitude: null,
      isOnline: false,
    });
  } else {
    updateTxMutation.mutate({
      txId: editTarget.value.row.txId,
      latitude: null,
      longitude: null,
    });
  }
};

const sourceBadgeClass = (src: GeoLocationSource) => {
  if (src === 'payee_saved') return 'bg-blue-500/15 text-blue-400';
  if (src === 'auto_city') return 'bg-purple-500/15 text-purple-400';
  if (src === 'online') return 'bg-cyan-500/15 text-cyan-400';
  if (src === 'auto_online') return 'bg-teal-500/15 text-teal-400';
  if (src === 'tx_gps') return 'bg-emerald-500/15 text-emerald-400';
  return 'bg-muted text-muted-foreground';
};

const editTitleName = computed(() => {
  if (!editTarget.value) return '';
  return editTarget.value.row.payeeName;
});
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

      <!-- TAB 1: Zoom-aware Map & City Explorer -->
      <div v-if="activeTab === 'map'" class="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <Card class="relative overflow-hidden p-2">
          <div ref="mainMapRef" class="geo-dark-map h-[520px] w-full rounded-md" />
          <div
            class="border-border bg-popover/90 text-muted-foreground pointer-events-none absolute bottom-4 left-4 z-[400] rounded-md border px-2.5 py-1 text-[11px] shadow-xs backdrop-blur-xs"
          >
            {{
              currentZoom >= PIN_ZOOM_THRESHOLD
                ? $t('analytics.geoMap.zoomHintPins')
                : $t('analytics.geoMap.zoomHintClusters')
            }}
          </div>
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

      <!-- TAB 2 & 3: Fast Paginated Location Manager -->
      <Card v-else class="space-y-4 p-4">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <InputField
            v-model="searchQuery"
            type="text"
            size="sm"
            class="w-full sm:w-64"
            :placeholder="$t('analytics.geoMap.review.searchPlaceholder')"
          />

          <div class="bg-muted inline-flex flex-wrap rounded-md p-0.5 text-xs">
            <button
              v-for="f in (['all', 'unmapped', 'auto_city', 'auto_online', 'online', 'payee_saved', 'tx_gps'] as const)"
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

        <!-- PAYEES TABLE -->
        <template v-if="activeTab === 'payees'">
          <p v-if="!pagedPayees.length" class="text-muted-foreground py-6 text-center text-xs">
            {{ $t('analytics.geoMap.review.empty') }}
          </p>

          <div v-else class="divide-border divide-y text-xs">
            <div
              v-for="row in pagedPayees"
              :key="row.payeeId"
              class="flex flex-wrap items-center justify-between gap-3 py-2.5"
            >
              <div class="min-w-0 flex-1 space-y-0.5">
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

              <div class="flex items-center gap-1.5">
                <Button
                  v-if="row.source === 'auto_city' && row.latitude !== null"
                  size="sm"
                  variant="outline"
                  :disabled="updatePayeeMutation.isPending.value"
                  @click="
                    updatePayeeMutation.mutate({
                      payeeId: row.payeeId,
                      latitude: row.latitude,
                      longitude: row.longitude,
                      isOnline: false,
                    })
                  "
                >
                  <CheckIcon class="mr-1 size-3" />
                  {{ $t('analytics.geoMap.review.confirm') }}
                </Button>

                <Button
                  size="sm"
                  :variant="row.source === 'online' ? 'default' : 'outline'"
                  :disabled="updatePayeeMutation.isPending.value"
                  @click="
                    updatePayeeMutation.mutate({
                      payeeId: row.payeeId,
                      latitude: null,
                      longitude: null,
                      isOnline: true,
                    })
                  "
                >
                  <GlobeIcon class="mr-1 size-3" />
                  {{ $t('analytics.geoMap.review.markOnline') }}
                </Button>

                <Button size="sm" variant="outline" @click="openModal({ kind: 'payee', row })">
                  <PencilIcon class="mr-1 size-3" />
                  {{ $t('analytics.geoMap.review.edit') }}
                </Button>
              </div>
            </div>
          </div>
        </template>

        <!-- TRANSACTIONS TABLE -->
        <template v-else>
          <p v-if="!pagedTransactions.length" class="text-muted-foreground py-6 text-center text-xs">
            {{ $t('analytics.geoMap.review.empty') }}
          </p>

          <div v-else class="divide-border divide-y text-xs">
            <div
              v-for="tx in pagedTransactions"
              :key="tx.txId"
              class="flex flex-wrap items-center justify-between gap-3 py-2.5"
            >
              <div class="min-w-0 flex-1 space-y-0.5">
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

              <Button size="sm" variant="outline" @click="openModal({ kind: 'tx', row: tx })">
                <PencilIcon class="mr-1 size-3" />
                {{ $t('analytics.geoMap.review.edit') }}
              </Button>
            </div>
          </div>
        </template>

        <!-- Pagination Bar -->
        <div v-if="activeTotalCount > PAGE_SIZE" class="flex items-center justify-between pt-2 text-xs">
          <span class="text-muted-foreground">
            {{
              $t('analytics.geoMap.review.showingRange', {
                from: (page - 1) * PAGE_SIZE + 1,
                to: Math.min(page * PAGE_SIZE, activeTotalCount),
                total: activeTotalCount,
              })
            }}
          </span>
          <div class="flex items-center gap-2">
            <Button size="sm" variant="outline" :disabled="page <= 1" @click="page -= 1">
              {{ $t('analytics.geoMap.review.prev') }}
            </Button>
            <span>{{ page }} / {{ totalPages }}</span>
            <Button size="sm" variant="outline" :disabled="page >= totalPages" @click="page += 1">
              {{ $t('analytics.geoMap.review.next') }}
            </Button>
          </div>
        </div>
      </Card>
    </template>

    <!-- Single Location Picker Modal (supports Preset Cities, OSM Search for ANY city, & Click-on-Map) -->
    <Dialog :open="Boolean(editTarget)" @update:open="(val) => !val && closeModal()">
      <DialogContent class="max-w-xl">
        <DialogHeader>
          <DialogTitle>{{ $t('analytics.geoMap.review.modal.title', { name: editTitleName }) }}</DialogTitle>
        </DialogHeader>

        <div class="space-y-3 text-xs">
          <!-- Search ANY city / address via Nominatim -->
          <div class="flex items-end gap-2">
            <InputField
              v-model="geoSearchQuery"
              type="text"
              size="sm"
              class="flex-1"
              :label="$t('analytics.geoMap.review.modal.searchCity')"
              :placeholder="$t('analytics.geoMap.review.modal.searchPlaceholder')"
              @keyup.enter="searchOpenStreetMap"
            />
            <Button size="sm" variant="outline" :disabled="geoSearching" @click="searchOpenStreetMap">
              <SearchIcon class="mr-1 size-3.5" />
              {{ geoSearching ? $t('analytics.geoMap.review.modal.searching') : $t('analytics.geoMap.review.modal.searchBtn') }}
            </Button>
          </div>

          <div v-if="geoResults.length" class="border-border bg-muted/40 max-h-32 divide-y overflow-y-auto rounded-md border">
            <button
              v-for="(item, idx) in geoResults"
              :key="idx"
              type="button"
              class="hover:bg-muted block w-full cursor-pointer px-3 py-1.5 text-left"
              @click="pickGeoResult(item)"
            >
              {{ item.display_name }}
            </button>
          </div>
          <p v-else-if="geoSearchEmpty" class="text-muted-foreground">
            {{ $t('analytics.geoMap.review.modal.noResults') }}
          </p>

          <!-- Quick Preset Select (MoneyMatter UI) -->
          <div class="grid grid-cols-1 gap-2 sm:grid-cols-3 sm:items-end">
            <div>
              <div class="text-muted-foreground mb-1 font-medium">
                {{ $t('analytics.geoMap.review.modal.presetLabel') }}
              </div>
              <Select :model-value="modalPreset" @update:model-value="onModalPresetChange">
                <SelectTrigger class="h-8 w-full text-xs">
                  <SelectValue :placeholder="$t('analytics.geoMap.review.pickCity')" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem v-for="preset in data?.presets ?? []" :key="preset.name" :value="preset.name">
                    {{ preset.name }}
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
            <InputField v-model="modalLat" type="text" size="sm" label="Lat" />
            <InputField v-model="modalLng" type="text" size="sm" label="Lng" />
          </div>

          <!-- Interactive Mini-Map -->
          <div class="space-y-1">
            <div ref="modalMapRef" class="geo-dark-map border-border h-64 w-full rounded-md border" />
            <div class="text-muted-foreground text-[11px]">
              {{ $t('analytics.geoMap.review.modal.clickMapHint') }}
            </div>
          </div>

          <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div class="flex items-center gap-2">
              <Button
                v-if="editTarget?.kind === 'payee'"
                size="sm"
                variant="outline"
                @click="markOnlineFromModal"
              >
                <GlobeIcon class="mr-1 size-3.5" />
                {{ $t('analytics.geoMap.review.markOnline') }}
              </Button>
              <Button size="sm" variant="ghost" @click="clearFromModal">
                <XIcon class="mr-1 size-3.5" />
                {{ $t('analytics.geoMap.review.clear') }}
              </Button>
            </div>

            <div class="flex items-center gap-2">
              <Button size="sm" variant="outline" @click="closeModal">
                {{ $t('analytics.geoMap.review.modal.cancel') }}
              </Button>
              <Button
                size="sm"
                :disabled="!modalLat || !modalLng || updatePayeeMutation.isPending.value || updateTxMutation.isPending.value"
                @click="saveModal"
              >
                <CheckIcon class="mr-1 size-3.5" />
                {{ $t('analytics.geoMap.review.save') }}
              </Button>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  </div>
</template>

<style scoped>
.geo-dark-map :deep(.leaflet-tile-pane) {
  filter: invert(100%) hue-rotate(180deg) brightness(92%) contrast(88%);
}
</style>
