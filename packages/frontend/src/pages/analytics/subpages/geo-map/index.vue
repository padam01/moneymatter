<script setup lang="ts">
import { geocodeGeoMap, getGeoMap, updateGeoPayeeLocation, updateGeoTransactionLocation } from '@/api/stats';
import { VUE_QUERY_GLOBAL_PREFIXES } from '@/common/const';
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
import { useNotificationCenter } from '@/components/notification-center';
import { notifyMutationError } from '@/composable/data-queries/use-invalidating-mutation';
import { useFormatCurrency } from '@/composable/formatters';
import { areAmountsHidden } from '@/js/helpers/formatters';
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
  ArrowLeftIcon,
  CheckIcon,
  ExternalLinkIcon,
  GlobeIcon,
  MapPinIcon,
  Maximize2Icon,
  Minimize2Icon,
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
const { t } = useI18n();
const { addErrorNotification } = useNotificationCenter();
const queryClient = useQueryClient();

const PAGE_SIZE = 25;
const PIN_ZOOM_THRESHOLD = 11;

const period = ref<GeoMapPeriod>('1y');
const periods: GeoMapPeriod[] = ['3m', '6m', '1y', 'all'];
const activeTab = ref<'map' | 'payees' | 'transactions'>('map');
const selectedCluster = ref<GeoCityCluster | null>(null);
const currentZoom = ref(7);
const isMapFullscreen = ref(false);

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
const geoProvider = ref<'google' | 'osm' | null>(null);
const geoGoogleError = ref<string | null>(null);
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

const invalidateGeo = () => {
  queryClient.invalidateQueries({ queryKey: ['stats', 'geo-map'] });
  queryClient.invalidateQueries({ queryKey: [VUE_QUERY_GLOBAL_PREFIXES.transactionChange] });
};

const updatePayeeMutation = useMutation({
  mutationFn: updateGeoPayeeLocation,
  onSuccess: () => {
    invalidateGeo();
    closeModal();
  },
  onError: (error) => notifyMutationError({ error, fallbackKey: 'errors.api.unexpectedError' }),
});

const updateTxMutation = useMutation({
  mutationFn: updateGeoTransactionLocation,
  onSuccess: () => {
    invalidateGeo();
    closeModal();
  },
  onError: (error) => notifyMutationError({ error, fallbackKey: 'errors.api.unexpectedError' }),
});

const escapeHtml = (str: string): string =>
  str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const renderMainMarkers = () => {
  if (!mainMap || !mainLayer || !data.value) return;
  mainLayer.clearLayers();
  const z = mainMap.getZoom();
  currentZoom.value = z;

  if (z >= PIN_ZOOM_THRESHOLD && data.value.pins.length > 0) {
    // Group purchases at the same location by Payee so 1 store = 1 pin
    const grouped = new Map<
      string,
      {
        payeeName: string;
        latitude: number;
        longitude: number;
        source: GeoPinPoint['source'];
        totalAmount: number;
        items: GeoPinPoint[];
      }
    >();

    for (const pin of data.value.pins) {
      const key = `${pin.payeeName}:${pin.latitude.toFixed(4)}:${pin.longitude.toFixed(4)}`;
      let entry = grouped.get(key);
      if (!entry) {
        entry = {
          payeeName: pin.payeeName,
          latitude: pin.latitude,
          longitude: pin.longitude,
          source: pin.source,
          totalAmount: 0,
          items: [],
        };
        grouped.set(key, entry);
      }
      entry.totalAmount += pin.amount;
      entry.items.push(pin);
    }

    const seen = new Map<string, number>();
    const maxPinAmount = Math.max(1, ...Array.from(grouped.values()).map((g) => g.totalAmount));

    for (const g of grouped.values()) {
      const coordKey = `${g.latitude.toFixed(4)}:${g.longitude.toFixed(4)}`;
      const idx = seen.get(coordKey) ?? 0;
      seen.set(coordKey, idx + 1);
      // Offset only when different payees share the exact same coordinates
      const angle = idx * 1.1;
      const offset = idx === 0 ? 0 : 0.0007 * Math.sqrt(idx);
      const lat = g.latitude + Math.sin(angle) * offset;
      const lng = g.longitude + Math.cos(angle) * offset;

      const color = g.source === 'gps' ? '#22c55e' : g.source === 'payee' ? '#3b82f6' : '#a855f7';
      const radius = Math.max(7, Math.min(15, 7 + Math.sqrt(g.totalAmount / maxPinAmount) * 8));
      const marker = L.circleMarker([lat, lng], {
        radius,
        color: '#ffffff',
        fillColor: color,
        fillOpacity: 0.9,
        weight: 1.5,
      });

      const recentLines = g.items
        .slice(0, 4)
        .map((it) => `${escapeHtml(it.date)}: ${escapeHtml(formatBaseCurrency(it.amount))}`)
        .join('<br/>');
      const moreLine =
        g.items.length > 4
          ? `<br/>${escapeHtml(t('analytics.geoMap.tooltip.more', { count: g.items.length - 4 }))}`
          : '';
      const txCountLabel = escapeHtml(t('analytics.geoMap.tooltip.txCount', { count: g.items.length }));

      marker.bindTooltip(
        `<strong>${escapeHtml(g.payeeName)}</strong> (${txCountLabel})<br/><strong>${escapeHtml(formatBaseCurrency(g.totalAmount))}</strong><br/>${recentLines}${moreLine}`,
        { direction: 'top' },
      );
      mainLayer.addLayer(marker);
    }
    return;
  }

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
    const clusterTxLabel = escapeHtml(t('analytics.geoMap.tooltip.txCount', { count: c.txCount }));
    marker.bindTooltip(`${escapeHtml(c.city)}: ${escapeHtml(formatBaseCurrency(c.totalAmount))} (${clusterTxLabel})`, {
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

watch(areAmountsHidden, () => {
  renderMainMarkers();
});

watch(period, () => {
  selectedCluster.value = null;
});

watch(data, (nextData) => {
  if (!selectedCluster.value) return;
  selectedCluster.value =
    nextData?.clusters.find((c) => c.key === selectedCluster.value?.key) ?? null;
});

watch([activeTab, period], () => {
  autoLocateCancelled.value = true;
  autoLocateProposals.value = [];
  autoLocateStatus.value = null;
});

watch(isMapFullscreen, async () => {
  await nextTick();
  setTimeout(() => mainMap?.invalidateSize(), 80);
});

onBeforeUnmount(() => {
  autoLocateCancelled.value = true;
  mainMap?.remove();
  mainMap = null;
  modalMap?.remove();
  modalMap = null;
});

const focusCity = (cluster: GeoCityCluster) => {
  selectedCluster.value = cluster;
  mainMap?.setView([cluster.latitude, cluster.longitude], 12, { animate: true });
};

const resetCityView = () => {
  selectedCluster.value = null;
  if (!mainMap || !data.value?.clusters.length) return;
  const bounds = data.value.clusters.map((c) => [c.latitude, c.longitude] as L.LatLngExpression);
  mainMap.fitBounds(L.latLngBounds(bounds), { padding: [36, 36], maxZoom: 10 });
};

const cityTransactions = computed(() => {
  if (!selectedCluster.value || !data.value) return [];
  return data.value.transactions
    .filter((tx) => tx.cityLabel === selectedCluster.value?.city)
    .slice(0, 40);
});

const unmappedPayeesCount = computed(
  () => (data.value?.payees ?? []).filter((p) => p.source === 'unmapped').length,
);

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

watch(totalPages, (tp) => {
  if (page.value > tp) page.value = tp;
});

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

const openModal = async (
  target: EditTarget,
  presetOverride?: { lat: number; lng: number; query?: string; skipAutoSearch?: boolean },
) => {
  editTarget.value = target;
  geoResults.value = [];
  geoSearchEmpty.value = false;
  geoProvider.value = null;
  geoGoogleError.value = null;

  const smartQuery =
    presetOverride?.query ??
    (target
      ? buildSmartOsmQueries(
          target.row.payeeName,
          target.row.cityLabel ?? null,
          target.kind === 'payee' ? target.row.sampleNote : target.row.note,
        )[0] ?? ''
      : '');
  geoSearchQuery.value = smartQuery;

  const initialLat = presetOverride?.lat ?? target?.row.latitude;
  const initialLng = presetOverride?.lng ?? target?.row.longitude;
  const lat = initialLat ?? 47.2307;
  const lng = initialLng ?? 16.6218;
  modalLat.value = initialLat !== null && initialLat !== undefined ? String(initialLat) : '';
  modalLng.value = initialLng !== null && initialLng !== undefined ? String(initialLng) : '';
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
  modalMap = L.map(modalMapRef.value, {
    center: [lat, lng],
    zoom: presetOverride ? 15 : initialLat ? 12 : 7,
  });
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '&copy; OpenStreetMap',
    maxZoom: 19,
  }).addTo(modalMap);

  if (initialLat !== null && initialLng !== null && initialLat !== undefined && initialLng !== undefined) {
    syncModalPin(initialLat, initialLng, false);
  }

  modalMap.on('click', (e: L.LeafletMouseEvent) => {
    modalPreset.value = '';
    syncModalPin(e.latlng.lat, e.latlng.lng, false);
  });

  if (
    !presetOverride?.skipAutoSearch &&
    target &&
    target.row.source !== 'tx_gps' &&
    target.row.source !== 'online' &&
    smartQuery
  ) {
    void searchOpenStreetMap(smartQuery);
  }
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

let geoSearchSeq = 0;

const searchOpenStreetMap = async (queryOverride?: unknown) => {
  const q = (typeof queryOverride === 'string' ? queryOverride : geoSearchQuery.value).trim();
  if (!q) return;
  const seq = ++geoSearchSeq;
  geoSearching.value = true;
  geoSearchEmpty.value = false;
  try {
    const res = await geocodeGeoMap({ q });
    if (seq !== geoSearchSeq) return;
    geoResults.value = res.results;
    geoProvider.value = res.provider;
    geoGoogleError.value = res.googleError;
    geoSearchEmpty.value = res.results.length === 0;
  } catch {
    if (seq !== geoSearchSeq) return;
    geoResults.value = [];
    geoSearchEmpty.value = true;
  } finally {
    if (seq === geoSearchSeq) geoSearching.value = false;
  }
};

const haversineKm = (lat1: number, lng1: number, lat2: number, lng2: number) => {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

const cleanNoteForGeo = (note: string) =>
  note
    .replace(/^\d{4}\.\d{2}\.\d{2}\s+\d+\s+/, '')
    .replace(/\s*[-–]?(APPLE|GOOGLE|GARMIN)\b.*$/i, '')
    .replace(/\s+\d+[.,]\d+\s*(EUR|USD|HUF)\b.*$/i, '')
    .trim();

const buildSmartOsmQueries = (payeeName: string, cityLabel: string | null, note: string) => {
  const queries: string[] = [];
  const cleanNote = cleanNoteForGeo(note);
  const city = cityLabel && cityLabel !== 'Online' ? cityLabel : '';

  if (cleanNote && /\b(u\.|utca|út|tér|krt\.|körút|köz|fasor|sétány|str\.|gasse|platz)\b/i.test(cleanNote)) {
    queries.push(city && !cleanNote.toLowerCase().includes(city.toLowerCase()) ? `${city} ${cleanNote}` : cleanNote);
  }
  if (city) {
    queries.push(`${payeeName} ${city}`);
  } else if (cleanNote && cleanNote.length >= 4 && !/^\d+$/.test(cleanNote)) {
    queries.push(`${payeeName} ${cleanNote}`);
  }
  queries.push(payeeName);
  return Array.from(new Set(queries.map((q) => q.trim()).filter(Boolean)));
};

interface AutoLocateProposal {
  id: string;
  target: Exclude<EditTarget, null>;
  payeeName: string;
  subtitle: string;
  query: string;
  displayName: string;
  provider: 'google' | 'osm';
  lat: number;
  lng: number;
}

const autoLocating = ref(false);
const autoLocateCancelled = ref(false);
const autoLocateProposals = ref<AutoLocateProposal[]>([]);
const autoLocateSavingAll = ref(false);
const autoLocateStatus = ref<{ done: number; total: number; found: number; skipped: number } | null>(null);

const autoLocateCandidates = computed(() => {
  if (activeTab.value === 'payees') {
    return filteredPayees.value.filter((p) => p.source === 'auto_city' || p.source === 'unmapped');
  }
  if (activeTab.value === 'transactions') {
    return filteredTransactions.value.filter((tx) => tx.source === 'auto_city' || tx.source === 'unmapped');
  }
  return [];
});

const runBatchAutoLocate = async () => {
  const candidates = autoLocateCandidates.value;
  if (!candidates.length || autoLocating.value) return;

  autoLocating.value = true;
  autoLocateCancelled.value = false;
  autoLocateProposals.value = [];
  autoLocateStatus.value = { done: 0, total: candidates.length, found: 0, skipped: 0 };

  const presets = data.value?.presets ?? [];

  for (const item of candidates) {
    if (autoLocateCancelled.value) break;

    const isPayee = 'payeeId' in item;
    const note = isPayee ? item.sampleNote : item.note;
    const cityLabel = item.cityLabel && item.cityLabel !== 'Online' ? item.cityLabel : null;
    const cityPreset = cityLabel ? presets.find((p) => p.name === cityLabel) : null;
    const queries = buildSmartOsmQueries(item.payeeName, cityLabel, note);

    let matched: { lat: number; lng: number; displayName: string; query: string; provider: 'google' | 'osm' } | null = null;
    for (const q of queries) {
      if (autoLocateCancelled.value) break;
      try {
        const res = await geocodeGeoMap({ q });
        if (res.googleError) geoGoogleError.value = res.googleError;
        for (const r of res.results) {
          const lat = Number(r.lat);
          const lng = Number(r.lon);
          if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
          if (cityPreset && haversineKm(lat, lng, cityPreset.latitude, cityPreset.longitude) > 25) {
            continue;
          }
          matched = { lat, lng, displayName: r.display_name, query: q, provider: res.provider };
          break;
        }
      } catch {
        // ignore transient network errors
      }
      if (matched) break;
      await new Promise((r) => setTimeout(r, 400));
    }

    if (matched) {
      autoLocateProposals.value.push({
        id: isPayee ? `payee:${item.payeeId}` : `tx:${item.txId}`,
        target: isPayee ? { kind: 'payee', row: item } : { kind: 'tx', row: item },
        payeeName: item.payeeName,
        subtitle: note,
        query: matched.query,
        displayName: matched.displayName,
        provider: matched.provider,
        lat: matched.lat,
        lng: matched.lng,
      });
      autoLocateStatus.value.found += 1;
    } else {
      autoLocateStatus.value.skipped += 1;
    }

    autoLocateStatus.value.done += 1;
    await new Promise((r) => setTimeout(r, 400));
  }

  autoLocating.value = false;
};

const saveProposal = async (proposal: AutoLocateProposal, invalidate = true) => {
  try {
    if (proposal.target.kind === 'payee') {
      await updateGeoPayeeLocation({
        payeeId: proposal.target.row.payeeId,
        latitude: proposal.lat,
        longitude: proposal.lng,
        isOnline: false,
      });
    } else {
      await updateGeoTransactionLocation({
        txId: proposal.target.row.txId,
        latitude: proposal.lat,
        longitude: proposal.lng,
      });
    }
    autoLocateProposals.value = autoLocateProposals.value.filter((p) => p.id !== proposal.id);
    if (invalidate) invalidateGeo();
  } catch (error) {
    notifyMutationError({ error, fallbackKey: 'errors.api.unexpectedError' });
    throw error;
  }
};

const saveAllProposals = async () => {
  if (!autoLocateProposals.value.length || autoLocateSavingAll.value) return;
  autoLocateSavingAll.value = true;
  let anySaved = false;
  try {
    for (const p of [...autoLocateProposals.value]) {
      await saveProposal(p, false);
      anySaved = true;
    }
  } catch {
    // Error notification already shown by saveProposal
  } finally {
    if (anySaved) invalidateGeo();
    autoLocateSavingAll.value = false;
  }
};

const dismissProposal = (id: string) => {
  autoLocateProposals.value = autoLocateProposals.value.filter((p) => p.id !== id);
};

const inspectProposalOnMap = async (proposal: AutoLocateProposal) => {
  await openModal(proposal.target, {
    lat: proposal.lat,
    lng: proposal.lng,
    query: proposal.query,
    skipAutoSearch: true,
  });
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
  const latStr = String(modalLat.value).trim();
  const lngStr = String(modalLng.value).trim();
  if (!latStr || !lngStr) return;
  const lat = Number(latStr);
  const lng = Number(lngStr);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    addErrorNotification(t('analytics.geoMap.review.modal.invalidCoords'));
    return;
  }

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

const editTitleName = computed(() => editTarget.value?.row.payeeName ?? '');

interface KnownPayeeLocation {
  key: string;
  latitude: number;
  longitude: number;
  cityLabel: string;
  count: number;
  isGps: boolean;
}

const payeeKnownLocations = computed<KnownPayeeLocation[]>(() => {
  if (!editTarget.value || !data.value) return [];
  const targetPayee = editTarget.value.row.payeeName;
  const currentTxId = editTarget.value.kind === 'tx' ? editTarget.value.row.txId : null;
  const map = new Map<string, KnownPayeeLocation>();

  for (const tx of data.value.transactions) {
    if (tx.payeeName !== targetPayee) continue;
    if (tx.txId === currentTxId) continue;
    if (tx.latitude === null || tx.longitude === null) continue;
    if (tx.source === 'online' || tx.source === 'auto_online') continue;

    const key = `${tx.latitude.toFixed(4)}:${tx.longitude.toFixed(4)}`;
    const existing = map.get(key);
    const isGps = tx.source === 'tx_gps';
    if (existing) {
      existing.count += 1;
      if (isGps) existing.isGps = true;
    } else {
      map.set(key, {
        key,
        latitude: tx.latitude,
        longitude: tx.longitude,
        cityLabel:
          tx.cityLabel && tx.cityLabel !== 'Online'
            ? tx.cityLabel
            : `${tx.latitude.toFixed(4)}, ${tx.longitude.toFixed(4)}`,
        count: 1,
        isGps,
      });
    }
  }

  return Array.from(map.values()).sort((a, b) => {
    if (a.isGps !== b.isGps) return a.isGps ? -1 : 1;
    return b.count - a.count;
  });
});

const isKnownLocationSelected = (loc: KnownPayeeLocation) => {
  const lat = Number(modalLat.value);
  const lng = Number(modalLng.value);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  return lat.toFixed(4) === loc.latitude.toFixed(4) && lng.toFixed(4) === loc.longitude.toFixed(4);
};

const pickKnownLocation = (loc: KnownPayeeLocation) => {
  modalPreset.value = '';
  syncModalPin(loc.latitude, loc.longitude, false);
  modalMap?.setView([loc.latitude, loc.longitude], 15, { animate: true });
};
</script>

<template>
  <div class="space-y-4">
    <!-- Compact Single-Row Header: Period + Inline Stats + Mode Switch -->
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="flex flex-wrap items-center gap-3">
        <div class="bg-muted inline-flex rounded-md p-0.5 text-xs">
          <button
            v-for="p in periods"
            :key="p"
            type="button"
            class="rounded px-2.5 py-1 font-medium transition-colors"
            :class="period === p ? 'bg-background text-foreground shadow-xs' : 'text-muted-foreground'"
            @click="period = p"
          >
            {{ $t(`analytics.geoMap.periods.${p}`) }}
          </button>
        </div>

        <div v-if="data" class="text-muted-foreground flex flex-wrap items-center gap-3 text-xs">
          <span>
            <strong class="text-foreground">{{ formatBaseCurrency(data.mappedAmount) }}</strong>
            ({{ data.mappedTxCount }}/{{ data.totalTxCount }})
          </span>
          <span>·</span>
          <span>
            {{ $t('analytics.geoMap.kpi.online') }}:
            <strong class="text-cyan-400">{{ formatBaseCurrency(data.onlineAmount) }}</strong>
            ({{ data.onlineTxCount }})
          </span>
          <span>·</span>
          <span>
            <strong class="text-foreground">{{ data.clusters.length }}</strong>
            {{ $t('analytics.geoMap.kpi.cities').toLowerCase() }}
          </span>
        </div>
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

    <div v-if="isPending && !data" class="border-border bg-card h-[560px] animate-pulse rounded-lg border" />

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
      <!-- TAB 1: Map-First Hero + City/Transaction Inspector Drawer -->
      <div
        v-if="activeTab === 'map'"
        class="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_23rem]"
      >
        <Card
          :class="
            isMapFullscreen
              ? 'bg-background fixed inset-0 z-50 flex flex-col p-3'
              : 'relative overflow-hidden p-1.5'
          "
        >
          <div
            ref="mainMapRef"
            :class="[
              'geo-dark-map w-full rounded-md',
              isMapFullscreen ? 'h-full flex-1' : 'h-[calc(100dvh-15rem)] min-h-[520px]',
            ]"
          />

          <button
            type="button"
            class="border-border bg-card/90 text-foreground hover:bg-muted absolute top-4 right-4 z-[400] rounded-md border p-1.5 shadow-xs backdrop-blur-xs"
            @click="isMapFullscreen = !isMapFullscreen"
          >
            <Minimize2Icon v-if="isMapFullscreen" class="size-4" />
            <Maximize2Icon v-else class="size-4" />
          </button>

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

        <!-- Right Inspector Drawer -->
        <div class="flex flex-col gap-3">
          <button
            v-if="unmappedPayeesCount > 0"
            type="button"
            class="border-border bg-card hover:bg-muted/60 flex items-center justify-between rounded-lg border px-3.5 py-2.5 text-left text-xs transition-colors"
            @click="
              activeTab = 'payees';
              sourceFilter = 'unmapped';
            "
          >
            <span class="text-muted-foreground">
              {{ $t('analytics.geoMap.inspector.unmappedBanner', { count: unmappedPayeesCount }) }}
            </span>
          </button>

          <!-- City Detail Inspector when a city is selected -->
          <Card v-if="selectedCluster" class="flex flex-1 flex-col gap-3 p-3.5 text-xs">
            <div class="flex items-center justify-between border-b pb-2">
              <div class="flex items-center gap-1.5 font-semibold">
                <MapPinIcon class="text-primary size-4" />
                <span class="text-sm">{{ selectedCluster.city }}</span>
              </div>
              <Button size="sm" variant="ghost" @click="resetCityView">
                <ArrowLeftIcon class="mr-1 size-3.5" />
                {{ $t('analytics.geoMap.inspector.allCities') }}
              </Button>
            </div>

            <div class="flex items-baseline justify-between">
              <span class="text-base font-bold">{{ formatBaseCurrency(selectedCluster.totalAmount) }}</span>
              <span class="text-muted-foreground">{{ selectedCluster.txCount }} tx</span>
            </div>

            <div class="space-y-1">
              <div
                v-for="p in selectedCluster.topPayees"
                :key="p.name"
                class="flex justify-between text-[11px]"
              >
                <span class="truncate">{{ p.name }} ({{ p.count }})</span>
                <span class="font-medium">{{ formatBaseCurrency(p.amount) }}</span>
              </div>
            </div>

            <div class="border-border border-t pt-2">
              <div class="text-muted-foreground mb-1.5 text-[11px] font-semibold uppercase">
                {{ $t('analytics.geoMap.inspector.cityTxTitle', { city: selectedCluster.city }) }}
              </div>
              <div class="divide-border max-h-72 divide-y overflow-y-auto">
                <div
                  v-for="tx in cityTransactions"
                  :key="tx.txId"
                  class="flex items-center justify-between gap-2 py-1.5"
                >
                  <div class="min-w-0">
                    <div class="truncate font-medium">{{ tx.payeeName }}</div>
                    <div class="text-muted-foreground truncate text-[10px]">
                      {{ tx.date }}<span v-if="tx.note"> · {{ tx.note }}</span>
                    </div>
                  </div>
                  <div class="flex shrink-0 items-center gap-1">
                    <span class="font-semibold">{{ formatBaseCurrency(tx.amount) }}</span>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      @click="openModal({ kind: 'tx', row: tx })"
                    >
                      <PencilIcon class="size-3" />
                    </Button>
                  </div>
                </div>
              </div>
            </div>
          </Card>

          <!-- All Cities List -->
          <Card v-else class="flex-1 space-y-2 p-3">
            <div class="text-muted-foreground px-1 text-xs font-semibold uppercase">
              {{ $t('analytics.geoMap.citiesTitle') }}
            </div>
            <div class="max-h-[460px] space-y-1 overflow-y-auto">
              <button
                v-for="c in data.clusters"
                :key="c.key"
                type="button"
                class="hover:bg-muted/60 flex w-full cursor-pointer items-center justify-between rounded-md px-2.5 py-2 text-left text-xs transition-colors"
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
          <div class="flex flex-wrap items-center gap-2">
            <InputField
              v-model="searchQuery"
              type="text"
              size="sm"
              class="w-full sm:w-64"
              :placeholder="$t('analytics.geoMap.review.searchPlaceholder')"
            />
            <Button
              v-if="autoLocateCandidates.length > 0 && !autoLocating"
              size="sm"
              variant="outline"
              @click="runBatchAutoLocate"
            >
              <SearchIcon class="mr-1 size-3.5" />
              {{ $t('analytics.geoMap.review.autoLocate', { count: autoLocateCandidates.length }) }}
            </Button>
            <Button
              v-else-if="autoLocating"
              size="sm"
              variant="destructive"
              @click="autoLocateCancelled = true"
            >
              <XIcon class="mr-1 size-3.5" />
              {{
                $t('analytics.geoMap.review.autoLocateStop', {
                  done: autoLocateStatus?.done ?? 0,
                  total: autoLocateStatus?.total ?? 0,
                })
              }}
            </Button>
          </div>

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

        <div
          v-if="geoGoogleError"
          class="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-300"
        >
          Google Maps API: {{ geoGoogleError }}
        </div>

        <div
          v-if="autoLocateStatus"
          class="bg-muted/50 text-muted-foreground rounded-md px-3 py-2 text-xs"
        >
          {{
            autoLocating
              ? $t('analytics.geoMap.review.autoLocateProgress', autoLocateStatus)
              : $t('analytics.geoMap.review.autoLocateDone', autoLocateStatus)
          }}
        </div>

        <!-- Review Queue for Auto-Locate Proposals -->
        <div
          v-if="autoLocateProposals.length"
          class="border-primary/30 bg-primary/5 space-y-2 rounded-lg border p-3 text-xs"
        >
          <div class="flex flex-wrap items-center justify-between gap-2">
            <span class="font-semibold">
              {{ $t('analytics.geoMap.review.proposalsTitle', { count: autoLocateProposals.length }) }}
            </span>
            <div class="flex items-center gap-2">
              <Button
                size="sm"
                :disabled="autoLocateSavingAll || autoLocating"
                @click="saveAllProposals"
              >
                <CheckIcon class="mr-1 size-3.5" />
                {{ $t('analytics.geoMap.review.saveAllProposals') }}
              </Button>
              <Button
                size="sm"
                variant="outline"
                :disabled="autoLocateSavingAll"
                @click="autoLocateProposals = []"
              >
                <XIcon class="mr-1 size-3.5" />
                {{ $t('analytics.geoMap.review.dismissAllProposals') }}
              </Button>
            </div>
          </div>

          <div class="divide-border max-h-80 divide-y overflow-y-auto">
            <div
              v-for="p in autoLocateProposals"
              :key="p.id"
              class="flex flex-wrap items-center justify-between gap-2 py-2"
            >
              <div class="min-w-0 flex-1 space-y-0.5">
                <div class="flex flex-wrap items-center gap-2">
                  <span class="font-semibold">{{ p.payeeName }}</span>
                  <span
                    class="rounded px-1.5 py-0.5 text-[10px] font-medium"
                    :class="p.provider === 'google' ? 'bg-blue-500/15 text-blue-400' : 'bg-muted text-muted-foreground'"
                  >
                    {{ p.provider === 'google' ? 'Google' : 'OSM' }}
                  </span>
                  <span class="bg-muted text-muted-foreground rounded px-1.5 py-0.5 text-[10px]">
                    {{ p.query }}
                  </span>
                </div>
                <div class="text-emerald-400">
                  {{ p.displayName }} · {{ p.lat.toFixed(5) }}, {{ p.lng.toFixed(5) }}
                </div>
                <div v-if="p.subtitle" class="text-muted-foreground truncate text-[11px]">
                  {{ p.subtitle }}
                </div>
              </div>

              <div class="flex shrink-0 items-center gap-1.5">
                <Button size="sm" variant="outline" @click="inspectProposalOnMap(p)">
                  <MapPinIcon class="mr-1 size-3.5" />
                  {{ $t('analytics.geoMap.review.reviewOnMap') }}
                </Button>
                <Button size="sm" @click="saveProposal(p)">
                  <CheckIcon class="mr-1 size-3.5" />
                  {{ $t('analytics.geoMap.review.save') }}
                </Button>
                <Button size="icon-sm" variant="ghost" @click="dismissProposal(p.id)">
                  <XIcon class="size-3.5" />
                </Button>
              </div>
            </div>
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

    <!-- Single Location Picker Modal (Preset Cities, OSM Search for ANY city, & Click-on-Map) -->
    <Dialog :open="Boolean(editTarget)" @update:open="(val) => !val && closeModal()">
      <DialogContent class="w-[95vw] sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>{{ $t('analytics.geoMap.review.modal.title', { name: editTitleName }) }}</DialogTitle>
        </DialogHeader>

        <div class="space-y-3 text-xs">
          <div v-if="payeeKnownLocations.length" class="space-y-1.5">
            <div class="text-muted-foreground font-medium">
              {{ $t('analytics.geoMap.review.modal.savedLocationsLabel', { name: editTitleName }) }}
            </div>
            <div class="flex flex-wrap gap-1.5">
              <button
                v-for="loc in payeeKnownLocations"
                :key="loc.key"
                type="button"
                class="border-border inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1 text-left text-[11px] transition-colors"
                :class="
                  isKnownLocationSelected(loc)
                    ? 'border-primary bg-primary/15 text-primary font-medium'
                    : 'bg-muted/40 hover:bg-muted text-foreground'
                "
                @click="pickKnownLocation(loc)"
              >
                <MapPinIcon class="size-3 shrink-0" :class="loc.isGps ? 'text-emerald-400' : 'text-blue-400'" />
                <span>{{ loc.cityLabel }}</span>
                <span class="text-muted-foreground">({{ loc.count }} tx)</span>
                <span class="text-muted-foreground text-[10px]">
                  {{ loc.latitude.toFixed(4) }}, {{ loc.longitude.toFixed(4) }}
                </span>
              </button>
            </div>
          </div>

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
            <a
              v-if="geoSearchQuery.trim()"
              :href="`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(geoSearchQuery.trim())}`"
              target="_blank"
              rel="noopener noreferrer"
              class="border-border hover:bg-muted inline-flex h-8 items-center gap-1 rounded-md border px-2.5 text-xs font-medium transition-colors"
            >
              <ExternalLinkIcon class="size-3.5" />
              {{ $t('analytics.geoMap.review.modal.openGoogleMaps') }}
            </a>
          </div>

          <div
            v-if="geoGoogleError"
            class="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-300"
          >
            Google Maps API: {{ geoGoogleError }}
          </div>
          <div v-if="geoResults.length" class="border-border bg-muted/40 max-h-32 divide-y overflow-y-auto rounded-md border">
            <div v-if="geoProvider" class="text-muted-foreground px-3 py-1 text-[10px] uppercase">
              {{ geoProvider === 'google' ? 'Google Maps' : 'OpenStreetMap' }}
            </div>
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

          <div class="space-y-1">
            <div ref="modalMapRef" class="geo-dark-map border-border h-[400px] w-full rounded-md border sm:h-[460px]" />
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
                :disabled="!String(modalLat).trim() || !String(modalLng).trim() || updatePayeeMutation.isPending.value || updateTxMutation.isPending.value"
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
.dark .geo-dark-map :deep(.leaflet-tile-pane) {
  filter: invert(100%) hue-rotate(180deg) brightness(92%) contrast(88%);
}
</style>
