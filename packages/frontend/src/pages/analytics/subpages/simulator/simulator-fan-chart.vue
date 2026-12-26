<script setup lang="ts">
import { useFormatCurrency } from '@/composable/formatters';
import { maskAmountText } from '@/js/helpers/formatters';
import type { SimulatorMonthPoint } from '@bt/shared/types';
import { area as d3Area, curveMonotoneX, line as d3Line, scaleLinear } from 'd3';
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';

const props = defineProps<{
  series: SimulatorMonthPoint[];
  metric: 'cash' | 'netWorth';
  safetyBuffer: number;
}>();

const { t } = useI18n();
const { formatBaseCurrency } = useFormatCurrency();

const WIDTH = 820;
const HEIGHT = 320;
const MARGIN = { top: 18, right: 20, bottom: 32, left: 72 };
const INNER_W = WIDTH - MARGIN.left - MARGIN.right;
const INNER_H = HEIGHT - MARGIN.top - MARGIN.bottom;

const hoveredIdx = ref<number | null>(null);

const getP10 = (d: SimulatorMonthPoint) => (props.metric === 'cash' ? d.cashP10 : d.netWorthP10);
const getP50 = (d: SimulatorMonthPoint) => (props.metric === 'cash' ? d.cashP50 : d.netWorthP50);
const getP90 = (d: SimulatorMonthPoint) => (props.metric === 'cash' ? d.cashP90 : d.netWorthP90);
const getBaseline = (d: SimulatorMonthPoint) =>
  props.metric === 'cash' ? d.baselineCashP50 : d.baselineNetWorthP50;

const yExtent = computed<[number, number]>(() => {
  if (!props.series.length) return [0, 1];
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const pt of props.series) {
    min = Math.min(min, getP10(pt), getBaseline(pt));
    max = Math.max(max, getP90(pt), getBaseline(pt));
  }
  if (props.metric === 'cash') {
    min = Math.min(min, props.safetyBuffer);
    max = Math.max(max, props.safetyBuffer);
  }
  if (min === max) {
    min -= 1000;
    max += 1000;
  }
  const pad = (max - min) * 0.08;
  return [min - pad, max + pad];
});

const xScale = computed(() =>
  scaleLinear()
    .domain([0, Math.max(1, props.series.length - 1)])
    .range([0, INNER_W]),
);

const yScale = computed(() => scaleLinear().domain(yExtent.value).range([INNER_H, 0]));

const yTicks = computed(() => yScale.value.ticks(5));
const xTicks = computed(() => {
  const n = props.series.length - 1;
  if (n <= 0) return [0];
  const step = Math.max(1, Math.round(n / 6));
  const ticks: number[] = [];
  for (let i = 0; i <= n; i += step) ticks.push(i);
  if (ticks[ticks.length - 1] !== n) ticks.push(n);
  return ticks;
});

const bandPath = computed(() => {
  if (props.series.length < 2) return '';
  const gen = d3Area<SimulatorMonthPoint>()
    .x((_, i) => xScale.value(i))
    .y0((d) => yScale.value(getP10(d)))
    .y1((d) => yScale.value(getP90(d)))
    .curve(curveMonotoneX);
  return gen(props.series) ?? '';
});

const medianPath = computed(() => {
  if (props.series.length < 2) return '';
  const gen = d3Line<SimulatorMonthPoint>()
    .x((_, i) => xScale.value(i))
    .y((d) => yScale.value(getP50(d)))
    .curve(curveMonotoneX);
  return gen(props.series) ?? '';
});

const baselinePath = computed(() => {
  if (props.series.length < 2) return '';
  const gen = d3Line<SimulatorMonthPoint>()
    .x((_, i) => xScale.value(i))
    .y((d) => yScale.value(getBaseline(d)))
    .curve(curveMonotoneX);
  return gen(props.series) ?? '';
});

const bufferY = computed(() => {
  if (props.metric !== 'cash') return null;
  return yScale.value(props.safetyBuffer);
});

const hoveredPoint = computed(() => {
  if (hoveredIdx.value === null) return null;
  return props.series[hoveredIdx.value] ?? null;
});

const formatCompact = (value: number): string => {
  const abs = Math.abs(value);
  let text = String(Math.round(value));
  if (abs >= 1_000_000) text = `${(value / 1_000_000).toFixed(1)}M`;
  else if (abs >= 1_000) text = `${Math.round(value / 1_000)}k`;
  return maskAmountText({ text });
};

const onMouseMove = (event: MouseEvent) => {
  if (!props.series.length) return;
  const svg = event.currentTarget as SVGSVGElement;
  const ctm = svg.getScreenCTM();
  let relX: number;
  if (ctm) {
    const pt = svg.createSVGPoint();
    pt.x = event.clientX;
    pt.y = event.clientY;
    const svgPt = pt.matrixTransform(ctm.inverse());
    relX = svgPt.x - MARGIN.left;
  } else {
    const rect = svg.getBoundingClientRect();
    relX = ((event.clientX - rect.left) / rect.width) * WIDTH - MARGIN.left;
  }
  const idx = Math.round(xScale.value.invert(relX));
  hoveredIdx.value = Math.max(0, Math.min(props.series.length - 1, idx));
};
</script>

<template>
  <div class="relative w-full">
    <div class="mb-2 flex flex-wrap items-center gap-4 text-xs">
      <span class="flex items-center gap-1.5">
        <span class="bg-primary/25 border-primary/50 inline-block h-2.5 w-4 rounded-sm border" />
        {{ $t('analytics.simulator.chart.band') }}
      </span>
      <span class="flex items-center gap-1.5">
        <span class="bg-primary inline-block h-0.5 w-4" />
        {{ $t('analytics.simulator.chart.median') }}
      </span>
      <span class="flex items-center gap-1.5">
        <span class="border-muted-foreground inline-block h-0 w-4 border-t-2 border-dashed" />
        {{ $t('analytics.simulator.chart.baseline') }}
      </span>
      <span v-if="metric === 'cash'" class="flex items-center gap-1.5">
        <span class="border-app-expense-color inline-block h-0 w-4 border-t border-dotted" />
        {{ $t('analytics.simulator.chart.buffer') }}
      </span>
    </div>

    <svg
      :viewBox="`0 0 ${WIDTH} ${HEIGHT}`"
      class="h-72 w-full select-none"
      @mousemove="onMouseMove"
      @mouseleave="hoveredIdx = null"
    >
      <g :transform="`translate(${MARGIN.left},${MARGIN.top})`">
        <!-- Horizontal grid lines + Y labels -->
        <g v-for="tick in yTicks" :key="tick">
          <line
            :x1="0"
            :x2="INNER_W"
            :y1="yScale(tick)"
            :y2="yScale(tick)"
            class="stroke-border/60"
            stroke-width="1"
          />
          <text
            :x="-8"
            :y="yScale(tick) + 4"
            text-anchor="end"
            class="fill-muted-foreground text-[11px]"
          >
            {{ formatCompact(tick) }}
          </text>
        </g>

        <!-- X labels -->
        <g v-for="idx in xTicks" :key="idx">
          <text
            :x="xScale(idx)"
            :y="INNER_H + 20"
            text-anchor="middle"
            class="fill-muted-foreground text-[11px]"
          >
            {{ series[idx]?.monthLabel ?? '' }}
          </text>
        </g>

        <!-- Safety buffer line -->
        <line
          v-if="bufferY !== null"
          :x1="0"
          :x2="INNER_W"
          :y1="bufferY"
          :y2="bufferY"
          class="stroke-app-expense-color/80"
          stroke-width="1.5"
          stroke-dasharray="3 3"
        />

        <!-- p10-p90 Confidence Band -->
        <path :d="bandPath" class="fill-primary/20" />

        <!-- Baseline median -->
        <path
          :d="baselinePath"
          fill="none"
          class="stroke-muted-foreground/75"
          stroke-width="2"
          stroke-dasharray="5 4"
        />

        <!-- Scenario median -->
        <path :d="medianPath" fill="none" class="stroke-primary" stroke-width="2.5" />

        <!-- Hover indicator -->
        <g v-if="hoveredIdx !== null && hoveredPoint">
          <line
            :x1="xScale(hoveredIdx)"
            :x2="xScale(hoveredIdx)"
            :y1="0"
            :y2="INNER_H"
            class="stroke-foreground/35"
            stroke-width="1"
          />
          <circle
            :cx="xScale(hoveredIdx)"
            :cy="yScale(getP50(hoveredPoint))"
            r="4.5"
            class="fill-primary stroke-background"
            stroke-width="2"
          />
          <circle
            :cx="xScale(hoveredIdx)"
            :cy="yScale(getBaseline(hoveredPoint))"
            r="3.5"
            class="fill-muted-foreground stroke-background"
            stroke-width="1.5"
          />
        </g>
      </g>
    </svg>

    <div
      v-if="hoveredPoint"
      class="border-border bg-popover/95 text-popover-foreground pointer-events-none absolute top-9 right-3 rounded-md border px-3 py-2 text-xs shadow-md backdrop-blur-sm"
    >
      <div class="mb-1 font-semibold">{{ hoveredPoint.monthLabel }}</div>
      <div class="grid grid-cols-2 gap-x-4 gap-y-0.5">
        <span class="text-muted-foreground">p90:</span>
        <span class="text-right font-medium">{{ formatBaseCurrency(getP90(hoveredPoint)) }}</span>
        <span class="text-muted-foreground">p50:</span>
        <span class="text-primary text-right font-semibold">{{ formatBaseCurrency(getP50(hoveredPoint)) }}</span>
        <span class="text-muted-foreground">p10:</span>
        <span class="text-right font-medium">{{ formatBaseCurrency(getP10(hoveredPoint)) }}</span>
        <span class="text-muted-foreground">{{ $t('analytics.simulator.chart.baseline') }}:</span>
        <span class="text-right">{{ formatBaseCurrency(getBaseline(hoveredPoint)) }}</span>
        <span class="text-muted-foreground">{{ $t('analytics.simulator.kpi.breachRisk') }}:</span>
        <span class="text-right">{{ hoveredPoint.breachProbabilityPct }}%</span>
      </div>
    </div>
  </div>
</template>
