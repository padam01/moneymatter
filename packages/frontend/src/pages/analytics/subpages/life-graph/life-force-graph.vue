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

const WIDTH = 920;
const HEIGHT = 560;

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
    minX = Math.min(minX, x - 70);
    maxX = Math.max(maxX, x + 70);
    minY = Math.min(minY, y - 48);
    maxY = Math.max(maxY, y + 48);
  }
  const bw = Math.max(120, maxX - minX);
  const bh = Math.max(120, maxY - minY);
  const nextZoom = Math.max(0.45, Math.min(1.2, Math.min(WIDTH / bw, HEIGHT / bh) * 0.9));
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  zoom.value = nextZoom;
  panX.value = WIDTH / 2 - cx * nextZoom;
  panY.value = HEIGHT / 2 - cy * nextZoom;
};

const resetView = () => {
  fitToGraph();
};

const stepZoom = (factor: number) => {
  const next = Math.max(0.4, Math.min(3.5, zoom.value * factor));
  const cx = WIDTH / 2;
  const cy = HEIGHT / 2;
  panX.value = cx - ((cx - panX.value) / zoom.value) * next;
  panY.value = cy - ((cy - panY.value) / zoom.value) * next;
  zoom.value = next;
};

const nodeRadius = (node: LifeGraphNode): number => {
  if (node.kind === 'root') return 26;
  if (node.kind === 'project') return Math.max(18, Math.min(36, 14 + Math.sqrt(node.sharePct) * 3.1));
  if (node.kind === 'payee') return 9;
  return 6.5;
};

const rebuildSimulation = () => {
  if (simulation) {
    simulation.stop();
    simulation = null;
  }

  // Place project hubs on an even radial ring around center for clean sector separation
  const projectIds = props.nodes.filter((n) => n.kind === 'project').map((n) => n.id);
  const projectAngle = new Map<string, number>();
  projectIds.forEach((id, idx) => {
    projectAngle.set(id, (idx / Math.max(1, projectIds.length)) * Math.PI * 2 - Math.PI / 2);
  });

  const nodesCopy: SimNode[] = props.nodes.map((n, idx) => {
    if (n.kind === 'root') {
      return { ...n, x: WIDTH / 2, y: HEIGHT / 2, fx: WIDTH / 2, fy: HEIGHT / 2 };
    }
    if (n.kind === 'project') {
      const a = projectAngle.get(n.id) ?? 0;
      return {
        ...n,
        x: WIDTH / 2 + Math.cos(a) * 185,
        y: HEIGHT / 2 + Math.sin(a) * 165,
        fx: null,
        fy: null,
      };
    }
    const parentProjId = n.projectId ? `project:${n.projectId}` : '';
    const baseAngle = projectAngle.get(parentProjId) ?? (idx * 0.7);
    const jitter = ((idx % 5) - 2) * 0.28;
    return {
      ...n,
      x: WIDTH / 2 + Math.cos(baseAngle + jitter) * 285,
      y: HEIGHT / 2 + Math.sin(baseAngle + jitter) * 245,
      fx: null,
      fy: null,
    };
  });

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
          if (src.kind === 'root' || tgt.kind === 'root') return 175;
          if (tgt.kind === 'payee') return 88;
          return 70;
        })
        .strength(0.8),
    )
    .force('charge', forceManyBody<SimNode>().strength((d) => (d.kind === 'project' ? -460 : -110)))
    .force('center', forceCenter(WIDTH / 2, HEIGHT / 2))
    .force('x', forceX<SimNode>(WIDTH / 2).strength(0.04))
    .force('y', forceY<SimNode>(HEIGHT / 2).strength(0.05))
    .force(
      'collide',
      forceCollide<SimNode>((d) => nodeRadius(d) + (d.kind === 'project' ? 24 : 11)),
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

const shouldShowLabel = (node: SimNode): boolean => {
  if (node.kind === 'root' || node.kind === 'project') return true;
  if (zoom.value >= 1.3) return true;
  if (connectedSet.value && connectedSet.value.has(node.id)) return true;
  return false;
};

const linkPath = (link: SimLink): string => {
  const s = link.source as SimNode;
  const t = link.target as SimNode;
  const x1 = s.x ?? WIDTH / 2;
  const y1 = s.y ?? HEIGHT / 2;
  const x2 = t.x ?? WIDTH / 2;
  const y2 = t.y ?? HEIGHT / 2;
  const mx = (x1 + x2) / 2;
  const my = (y1 + y2) / 2;
  const dx = x2 - x1;
  const dy = y2 - y1;
  // Subtle curve perpendicular to segment
  const cx = mx - dy * 0.08;
  const cy = my + dx * 0.08;
  return `M ${x1} ${y1} Q ${cx} ${cy} ${x2} ${y2}`;
};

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
        isExpanded ? 'border-border h-full flex-1 rounded-lg border' : 'h-[560px]',
      ]"
      @mousedown="onSvgMouseDown"
      @mousemove="onSvgMouseMove"
      @mouseup="onSvgMouseUp"
      @mouseleave="onSvgMouseUp"
      @wheel="onWheel"
      @click="emit('select', null)"
    >
      <defs>
        <pattern id="life-grid-dots" width="24" height="24" patternUnits="userSpaceOnUse">
          <circle cx="1" cy="1" r="0.9" class="fill-muted-foreground/20" />
        </pattern>
      </defs>

      <rect width="100%" height="100%" fill="url(#life-grid-dots)" />

      <g :transform="`translate(${panX},${panY}) scale(${zoom})`">
        <!-- Curved Links -->
        <path
          v-for="(link, idx) in simLinks"
          :key="idx"
          :d="linkPath(link)"
          fill="none"
          :stroke="(link.target as SimNode).color || '#64748b'"
          :stroke-opacity="
            !connectedSet ||
            (connectedSet.has((link.source as SimNode).id) && connectedSet.has((link.target as SimNode).id))
              ? 0.42
              : 0.06
          "
          :stroke-width="Math.max(1, Math.min(4.5, Math.sqrt(link.weight) / 160))"
          stroke-linecap="round"
        />

        <!-- Nodes -->
        <g
          v-for="node in simNodes"
          :key="node.id"
          :transform="`translate(${node.x ?? WIDTH / 2},${node.y ?? HEIGHT / 2})`"
          class="cursor-pointer transition-opacity duration-150"
          :style="{ opacity: !connectedSet || connectedSet.has(node.id) ? 1 : 0.16 }"
          @mousedown="onNodeMouseDown($event, node)"
          @mouseenter="hoveredNode = node"
          @mouseleave="hoveredNode = null"
          @click.stop="emit('select', node)"
        >
          <!-- Outer soft halo on project hubs -->
          <circle
            v-if="node.kind === 'project'"
            :r="nodeRadius(node) + 5"
            :fill="node.color"
            fill-opacity="0.16"
          />

          <circle
            :r="nodeRadius(node)"
            :fill="node.kind === 'root' ? '#0f172a' : node.color"
            :fill-opacity="node.kind === 'project' ? 0.92 : 0.85"
            :stroke="selectedId === node.id ? '#ffffff' : node.kind === 'root' ? '#94a3b8' : node.color"
            :stroke-width="selectedId === node.id ? 3 : 1.5"
          />

          <text
            v-if="node.kind === 'project'"
            y="4"
            text-anchor="middle"
            class="pointer-events-none fill-white text-[10px] font-bold"
          >
            {{ Math.round(node.sharePct) }}%
          </text>

          <!-- Progressive Label Pill -->
          <g v-if="shouldShowLabel(node)" :transform="`translate(0, ${nodeRadius(node) + 12})`">
            <rect
              :x="-Math.min(72, Math.max(24, node.label.length * 3.1 + 8))"
              y="-9"
              :width="Math.min(144, Math.max(48, node.label.length * 6.2 + 16))"
              height="15"
              rx="4"
              class="fill-background/85 stroke-border/40"
              stroke-width="0.6"
            />
            <text
              y="1.5"
              text-anchor="middle"
              class="fill-foreground pointer-events-none text-[10px] font-medium"
            >
              {{ node.label.length > 21 ? `${node.label.slice(0, 20)}…` : node.label }}
            </text>
          </g>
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
      v-else
      class="border-border bg-popover/80 text-muted-foreground pointer-events-none absolute bottom-3 left-3 rounded-md border px-2.5 py-1 text-[11px] backdrop-blur-xs"
    >
      Click a cluster or zoom in to reveal item labels
    </div>
  </div>
</template>
