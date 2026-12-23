<script setup lang="ts">
import { useFormatCurrency } from '@/composable/formatters';
import type { LifeGraphLink, LifeGraphNode } from '@bt/shared/types';
import {
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type Simulation,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from 'd3';
import { Maximize2Icon, Minimize2Icon, RotateCcwIcon, ZoomInIcon, ZoomOutIcon } from '@lucide/vue';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';

interface SimNode extends SimulationNodeDatum, LifeGraphNode {
  x?: number;
  y?: number;
  fx?: number | null;
  fy?: number | null;
}

interface SimLink extends SimulationLinkDatum<SimNode> {
  weight: number;
}

const props = defineProps<{
  nodes: LifeGraphNode[];
  links: LifeGraphLink[];
  selectedId: string | null;
}>();

const emit = defineEmits<{
  select: [node: LifeGraphNode | null];
}>();

const { formatBaseCurrency } = useFormatCurrency();

const WIDTH = 860;
const HEIGHT = 520;

const simNodes = ref<SimNode[]>([]);
const simLinks = ref<SimLink[]>([]);
const hoveredNode = ref<SimNode | null>(null);
const draggingId = ref<string | null>(null);

// Pan / zoom state
const zoom = ref(1);
const panX = ref(0);
const panY = ref(0);
let isPanning = false;
let panStartX = 0;
let panStartY = 0;

let simulation: Simulation<SimNode, SimLink> | null = null;

const nodeRadius = (node: LifeGraphNode): number => {
  if (node.kind === 'root') return 26;
  if (node.kind === 'project') return Math.max(16, Math.min(34, 12 + Math.sqrt(node.sharePct) * 3.2));
  if (node.kind === 'payee') return 11;
  return 8;
};

const rebuildSimulation = () => {
  if (simulation) {
    simulation.stop();
    simulation = null;
  }

  const nodesCopy: SimNode[] = props.nodes.map((n) => ({
    ...n,
    x: n.kind === 'root' ? WIDTH / 2 : WIDTH / 2 + (Math.random() - 0.5) * 260,
    y: n.kind === 'root' ? HEIGHT / 2 : HEIGHT / 2 + (Math.random() - 0.5) * 220,
    fx: n.kind === 'root' ? WIDTH / 2 : null,
    fy: n.kind === 'root' ? HEIGHT / 2 : null,
  }));

  const nodeMap = new Map(nodesCopy.map((n) => [n.id, n]));
  const linksCopy: SimLink[] = props.links
    .filter((l) => nodeMap.has(l.source) && nodeMap.has(l.target))
    .map((l) => ({
      source: nodeMap.get(l.source)!,
      target: nodeMap.get(l.target)!,
      weight: l.weight,
    }));

  simNodes.value = nodesCopy;
  simLinks.value = linksCopy;

  let fittedOnce = false;
  simulation = forceSimulation<SimNode>(nodesCopy)
    .force(
      'link',
      forceLink<SimNode, SimLink>(linksCopy)
        .id((d) => d.id)
        .distance((l) => {
          const src = l.source as SimNode;
          const tgt = l.target as SimNode;
          if (src.kind === 'root' || tgt.kind === 'root') return 135;
          if (tgt.kind === 'payee') return 82;
          return 68;
        })
        .strength(0.75),
    )
    .force('charge', forceManyBody<SimNode>().strength((d) => (d.kind === 'project' ? -360 : -150)))
    .force('center', forceCenter(WIDTH / 2, HEIGHT / 2))
    .force('x', forceX<SimNode>(WIDTH / 2).strength(0.06))
    .force('y', forceY<SimNode>(HEIGHT / 2).strength(0.08))
    .force(
      'collide',
      forceCollide<SimNode>((d) => nodeRadius(d) + 16),
    )
    .on('tick', () => {
      simNodes.value = [...nodesCopy];
      if (!fittedOnce && simulation && simulation.alpha() < 0.25) {
        fittedOnce = true;
        fitToGraph();
      }
    })
    .on('end', () => {
      fitToGraph();
    });
};

watch(() => [props.nodes, props.links], rebuildSimulation, { immediate: true });

const isExpanded = ref(false);

const onKeyDown = (e: KeyboardEvent) => {
  if (e.key === 'Escape' && isExpanded.value) {
    isExpanded.value = false;
  }
};
onMounted(() => window.addEventListener('keydown', onKeyDown));
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeyDown);
  simulation?.stop();
});

const resetView = () => {
  fitToGraph();
};

const fitToGraph = () => {
  if (!simNodes.value.length) {
    zoom.value = 1;
    panX.value = 0;
    panY.value = 0;
    return;
  }
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const n of simNodes.value) {
    const x = n.x ?? WIDTH / 2;
    const y = n.y ?? HEIGHT / 2;
    minX = Math.min(minX, x - 65);
    maxX = Math.max(maxX, x + 65);
    minY = Math.min(minY, y - 40);
    maxY = Math.max(maxY, y + 40);
  }
  const bw = Math.max(100, maxX - minX);
  const bh = Math.max(100, maxY - minY);
  const nextZoom = Math.max(0.45, Math.min(1.25, Math.min(WIDTH / bw, HEIGHT / bh) * 0.92));
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  zoom.value = nextZoom;
  panX.value = WIDTH / 2 - cx * nextZoom;
  panY.value = HEIGHT / 2 - cy * nextZoom;
};

const stepZoom = (factor: number) => {
  const next = Math.max(0.4, Math.min(3.5, zoom.value * factor));
  const cx = WIDTH / 2;
  const cy = HEIGHT / 2;
  panX.value = cx - ((cx - panX.value) / zoom.value) * next;
  panY.value = cy - ((cy - panY.value) / zoom.value) * next;
  zoom.value = next;
};

const connectedSet = computed<Set<string> | null>(() => {
  const activeId = hoveredNode.value?.id ?? props.selectedId;
  if (!activeId) return null;
  const set = new Set<string>([activeId]);
  for (const l of simLinks.value) {
    const s = (l.source as SimNode).id;
    const t = (l.target as SimNode).id;
    if (s === activeId) set.add(t);
    if (t === activeId) set.add(s);
  }
  return set;
});

const toSvgCoords = (event: MouseEvent, svg: SVGSVGElement) => {
  const rect = svg.getBoundingClientRect();
  const vx = ((event.clientX - rect.left) / rect.width) * WIDTH;
  const vy = ((event.clientY - rect.top) / rect.height) * HEIGHT;
  return {
    x: (vx - panX.value) / zoom.value,
    y: (vy - panY.value) / zoom.value,
  };
};

const onNodeMouseDown = (event: MouseEvent, node: SimNode) => {
  event.stopPropagation();
  draggingId.value = node.id;
  if (simulation) simulation.alphaTarget(0.25).restart();
  node.fx = node.x ?? WIDTH / 2;
  node.fy = node.y ?? HEIGHT / 2;
};

const onSvgMouseDown = (event: MouseEvent) => {
  isPanning = true;
  panStartX = event.clientX;
  panStartY = event.clientY;
};

const onSvgMouseMove = (event: MouseEvent) => {
  const svg = event.currentTarget as SVGSVGElement;
  if (draggingId.value) {
    const node = simNodes.value.find((n) => n.id === draggingId.value);
    if (node) {
      const pt = toSvgCoords(event, svg);
      node.fx = pt.x;
      node.fy = pt.y;
    }
    return;
  }
  if (isPanning) {
    const rect = svg.getBoundingClientRect();
    panX.value += ((event.clientX - panStartX) / rect.width) * WIDTH;
    panY.value += ((event.clientY - panStartY) / rect.height) * HEIGHT;
    panStartX = event.clientX;
    panStartY = event.clientY;
  }
};

const onSvgMouseUp = () => {
  if (draggingId.value) {
    const node = simNodes.value.find((n) => n.id === draggingId.value);
    if (node && node.kind !== 'root') {
      node.fx = null;
      node.fy = null;
    }
    draggingId.value = null;
    if (simulation) simulation.alphaTarget(0);
  }
  isPanning = false;
};

const onWheel = (event: WheelEvent) => {
  event.preventDefault();
  const factor = event.deltaY < 0 ? 1.12 : 0.89;
  const next = Math.max(0.4, Math.min(3.5, zoom.value * factor));
  const svg = event.currentTarget as SVGSVGElement;
  const rect = svg.getBoundingClientRect();
  const vx = ((event.clientX - rect.left) / rect.width) * WIDTH;
  const vy = ((event.clientY - rect.top) / rect.height) * HEIGHT;
  panX.value = vx - ((vx - panX.value) / zoom.value) * next;
  panY.value = vy - ((vy - panY.value) / zoom.value) * next;
  zoom.value = next;
};
</script>

<template>
  <div
    :class="
      isExpanded
        ? 'bg-background/95 fixed inset-0 z-50 flex flex-col p-4 backdrop-blur-sm'
        : 'relative overflow-hidden rounded-lg'
    "
  >
    <div class="absolute top-3 right-3 z-10 flex items-center gap-1">
      <button
        type="button"
        class="border-border bg-card/90 text-foreground hover:bg-muted rounded-md border p-1.5 shadow-xs backdrop-blur-xs"
        title="Zoom in"
        @click.stop="stepZoom(1.2)"
      >
        <ZoomInIcon class="size-4" />
      </button>
      <button
        type="button"
        class="border-border bg-card/90 text-foreground hover:bg-muted rounded-md border p-1.5 shadow-xs backdrop-blur-xs"
        title="Zoom out"
        @click.stop="stepZoom(0.83)"
      >
        <ZoomOutIcon class="size-4" />
      </button>
      <button
        type="button"
        class="border-border bg-card/90 text-foreground hover:bg-muted rounded-md border p-1.5 shadow-xs backdrop-blur-xs"
        title="Reset view"
        @click.stop="resetView"
      >
        <RotateCcwIcon class="size-4" />
      </button>
      <button
        type="button"
        class="border-border bg-card/90 text-foreground hover:bg-muted rounded-md border p-1.5 shadow-xs backdrop-blur-xs"
        :title="isExpanded ? 'Exit fullscreen' : 'Fullscreen'"
        @click.stop="isExpanded = !isExpanded"
      >
        <Minimize2Icon v-if="isExpanded" class="size-4" />
        <Maximize2Icon v-else class="size-4" />
      </button>
    </div>

    <svg
      :viewBox="`0 0 ${WIDTH} ${HEIGHT}`"
      :class="[
        'bg-background/40 w-full cursor-grab select-none active:cursor-grabbing',
        isExpanded ? 'border-border h-full flex-1 rounded-lg border' : 'h-[520px]',
      ]"
      @mousedown="onSvgMouseDown"
      @mousemove="onSvgMouseMove"
      @mouseup="onSvgMouseUp"
      @mouseleave="onSvgMouseUp"
      @wheel="onWheel"
      @click="emit('select', null)"
    >
      <g :transform="`translate(${panX},${panY}) scale(${zoom})`">
        <!-- Links -->
        <line
          v-for="(link, idx) in simLinks"
          :key="idx"
          :x1="(link.source as SimNode).x ?? WIDTH / 2"
          :y1="(link.source as SimNode).y ?? HEIGHT / 2"
          :x2="(link.target as SimNode).x ?? WIDTH / 2"
          :y2="(link.target as SimNode).y ?? HEIGHT / 2"
          :stroke="(link.target as SimNode).color || '#64748b'"
          :stroke-opacity="
            !connectedSet ||
            (connectedSet.has((link.source as SimNode).id) && connectedSet.has((link.target as SimNode).id))
              ? 0.45
              : 0.08
          "
          :stroke-width="Math.max(1, Math.min(5, Math.sqrt(link.weight) / 140))"
        />

        <!-- Nodes -->
        <g
          v-for="node in simNodes"
          :key="node.id"
          :transform="`translate(${node.x ?? WIDTH / 2},${node.y ?? HEIGHT / 2})`"
          class="cursor-pointer transition-opacity duration-150"
          :style="{ opacity: !connectedSet || connectedSet.has(node.id) ? 1 : 0.2 }"
          @mousedown="onNodeMouseDown($event, node)"
          @mouseenter="hoveredNode = node"
          @mouseleave="hoveredNode = null"
          @click.stop="emit('select', node)"
        >
          <circle
            :r="nodeRadius(node)"
            :fill="node.kind === 'root' ? '#0f172a' : node.color"
            :fill-opacity="node.kind === 'project' ? 0.9 : 0.78"
            :stroke="selectedId === node.id ? '#ffffff' : node.color"
            :stroke-width="selectedId === node.id ? 3 : 1.5"
          />
          <text
            :y="nodeRadius(node) + 12"
            text-anchor="middle"
            class="fill-foreground pointer-events-none text-[10px] font-medium"
          >
            {{ node.label.length > 20 ? `${node.label.slice(0, 19)}…` : node.label }}
          </text>
          <text
            v-if="node.kind === 'project'"
            y="4"
            text-anchor="middle"
            class="pointer-events-none fill-white text-[10px] font-bold"
          >
            {{ Math.round(node.sharePct) }}%
          </text>
        </g>
      </g>
    </svg>

    <div
      v-if="hoveredNode"
      class="border-border bg-popover/95 text-popover-foreground pointer-events-none absolute top-3 left-3 rounded-md border px-3 py-2 text-xs shadow-md backdrop-blur-sm"
    >
      <div class="font-semibold">{{ hoveredNode.label }}</div>
      <div class="text-muted-foreground mt-0.5">
        {{ formatBaseCurrency(hoveredNode.amount) }} ({{ hoveredNode.sharePct }}%)
      </div>
    </div>

    <div
      v-if="isExpanded && !hoveredNode"
      class="border-border bg-popover/85 text-muted-foreground pointer-events-none absolute bottom-6 left-6 rounded-md border px-3 py-1.5 text-xs backdrop-blur-sm"
    >
      Drag nodes · Scroll to zoom · Esc to exit fullscreen
    </div>
  </div>
</template>
