<script lang="ts" setup>
import {
  ChartTooltip,
  ChartTooltipDivider,
  ChartTooltipHeader,
  ChartTooltipHero,
  ChartTooltipRow,
} from '@/components/common/charts/chart-tooltip';
import type { ReceiptInflationMonthlyPoint } from '@bt/shared/types';
import * as d3 from 'd3';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';

const props = defineProps<{
  points: ReceiptInflationMonthlyPoint[];
}>();

interface TooltipState {
  x: number;
  y: number;
  flipY: boolean;
  point: ReceiptInflationMonthlyPoint;
}

const containerRef = ref<HTMLDivElement | null>(null);
const svgRef = ref<SVGSVGElement | null>(null);
const containerWidth = ref(0);
const tooltip = ref<TooltipState | null>(null);

const lineColor = computed(() => {
  const latest = props.points.at(-1)?.index ?? 100;
  if (latest > 100.5) return '#f43f5e';
  if (latest < 99.5) return '#10b981';
  return '#8b5cf6';
});

const formatMonthLabel = (month: string): string => {
  const parsed = new Date(`${month}-01T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return month;
  return new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short' }).format(parsed);
};

const renderChart = () => {
  const svgEl = svgRef.value;
  if (!svgEl || containerWidth.value <= 0 || !props.points.length) return;

  const svg = d3.select(svgEl);
  svg.selectAll('*').remove();

  const width = containerWidth.value;
  const height = 220;
  const margin = { top: 18, right: 20, bottom: 32, left: 48 };
  const innerWidth = Math.max(width - margin.left - margin.right, 120);
  const innerHeight = height - margin.top - margin.bottom;

  svg.attr('viewBox', `0 0 ${width} ${height}`).attr('width', width).attr('height', height);

  const defs = svg.append('defs');
  const g = svg.append('g').attr('transform', `translate(${margin.left},${margin.top})`);

  const dates = props.points.map((p) => new Date(`${p.month}-01T00:00:00`));
  const xExtent = d3.extent(dates) as [Date, Date];
  const minDate = xExtent[0];
  const maxDate = xExtent[1];
  const xScale = d3.scaleTime().domain([minDate, maxDate]).range([0, innerWidth]);

  const values = props.points.map((p) => p.index);
  const rawMin = Math.min(100, ...(values.length ? values : [100]));
  const rawMax = Math.max(100, ...(values.length ? values : [100]));
  const pad = Math.max(2, (rawMax - rawMin) * 0.25);
  const yScale = d3
    .scaleLinear()
    .domain([Math.floor(rawMin - pad), Math.ceil(rawMax + pad)])
    .nice(4)
    .range([innerHeight, 0]);

  // Gridlines
  g.append('g')
    .attr('class', 'text-border')
    .call(
      d3
        .axisLeft(yScale)
        .ticks(4)
        .tickSize(-innerWidth)
        .tickFormat(() => ''),
    )
    .call((sel) => sel.select('.domain').remove())
    .selectAll('line')
    .attr('stroke', 'currentColor')
    .attr('stroke-opacity', 0.35)
    .attr('stroke-dasharray', '3,3');

  // Base = 100 reference line
  const baseY = yScale(100);
  g.append('line')
    .attr('x1', 0)
    .attr('x2', innerWidth)
    .attr('y1', baseY)
    .attr('y2', baseY)
    .attr('stroke', '#94a3b8')
    .attr('stroke-opacity', 0.7)
    .attr('stroke-width', 1.25)
    .attr('stroke-dasharray', '5,4');

  // Y axis
  g.append('g')
    .attr('class', 'text-muted-foreground text-[11px] tabular-nums')
    .call(d3.axisLeft(yScale).ticks(4).tickSize(0).tickPadding(8))
    .call((sel) => sel.select('.domain').remove());

  // X axis
  const xTicks = Math.min(props.points.length, Math.max(2, Math.floor(innerWidth / 90)));
  g.append('g')
    .attr('class', 'text-muted-foreground text-[11px]')
    .attr('transform', `translate(0,${innerHeight})`)
    .call(
      d3
        .axisBottom(xScale)
        .ticks(xTicks)
        .tickSize(0)
        .tickPadding(10)
        .tickFormat((d) =>
          new Intl.DateTimeFormat(undefined, { month: 'short', year: '2-digit' }).format(d as Date),
        ),
    )
    .call((sel) => sel.select('.domain').attr('stroke', 'currentColor').attr('stroke-opacity', 0.25));

  // Gradient area
  const gradId = 'inflation-index-grad';
  const grad = defs.append('linearGradient').attr('id', gradId).attr('x1', '0').attr('y1', '0').attr('x2', '0').attr('y2', '1');
  grad.append('stop').attr('offset', '0%').attr('stop-color', lineColor.value).attr('stop-opacity', 0.2);
  grad.append('stop').attr('offset', '100%').attr('stop-color', lineColor.value).attr('stop-opacity', 0.01);

  const areaGen = d3
    .area<ReceiptInflationMonthlyPoint>()
    .x((d) => xScale(new Date(`${d.month}-01T00:00:00`)))
    .y0(innerHeight)
    .y1((d) => yScale(d.index))
    .curve(d3.curveMonotoneX);

  const lineGen = d3
    .line<ReceiptInflationMonthlyPoint>()
    .x((d) => xScale(new Date(`${d.month}-01T00:00:00`)))
    .y((d) => yScale(d.index))
    .curve(d3.curveMonotoneX);

  g.append('path').datum(props.points).attr('fill', `url(#${gradId})`).attr('d', areaGen);

  g.append('path')
    .datum(props.points)
    .attr('fill', 'none')
    .attr('stroke', lineColor.value)
    .attr('stroke-width', 2.5)
    .attr('stroke-linecap', 'round')
    .attr('d', lineGen);

  const crosshair = g
    .append('line')
    .attr('class', 'text-muted-foreground/50')
    .attr('y1', 0)
    .attr('y2', innerHeight)
    .attr('stroke', 'currentColor')
    .attr('stroke-width', 1)
    .attr('stroke-dasharray', '4,3')
    .attr('pointer-events', 'none')
    .attr('opacity', 0);

  g.selectAll(null)
    .data(props.points)
    .enter()
    .append('circle')
    .attr('cx', (d) => xScale(new Date(`${d.month}-01T00:00:00`)))
    .attr('cy', (d) => yScale(d.index))
    .attr('r', 4)
    .attr('fill', lineColor.value)
    .attr('stroke', 'var(--card, #fff)')
    .attr('stroke-width', 2);

  g.append('rect')
    .attr('width', innerWidth)
    .attr('height', innerHeight)
    .attr('fill', 'transparent')
    .style('pointer-events', 'all')
    .on('pointermove', (event: PointerEvent) => {
      const rect = containerRef.value?.getBoundingClientRect();
      if (!rect) return;
      const [pointerX] = d3.pointer(event, g.node());
      let nearest = props.points[0]!;
      let bestDist = Infinity;
      let bestX = 0;
      for (const pt of props.points) {
        const px = xScale(new Date(`${pt.month}-01T00:00:00`));
        const dist = Math.abs(pointerX - px);
        if (dist < bestDist) {
          bestDist = dist;
          nearest = pt;
          bestX = px;
        }
      }
      crosshair.attr('x1', bestX).attr('x2', bestX).attr('opacity', 1);
      const tooltipWidth = 210;
      const rawX = event.clientX - rect.left + 12;
      const clampedX =
        rawX + tooltipWidth > rect.width ? Math.max(event.clientX - rect.left - tooltipWidth - 12, 8) : Math.max(rawX, 8);
      const relY = event.clientY - rect.top;
      const flipY = relY > rect.height * 0.55;
      tooltip.value = {
        x: clampedX,
        y: flipY ? Math.max(relY - 10, 8) : Math.max(relY + 10, 8),
        flipY,
        point: nearest,
      };
    })
    .on('pointerleave', () => {
      crosshair.attr('opacity', 0);
      tooltip.value = null;
    });
};

let resizeObserver: ResizeObserver | null = null;

onMounted(() => {
  if (!containerRef.value) return;
  containerWidth.value = containerRef.value.clientWidth;
  resizeObserver = new ResizeObserver((entries) => {
    const nextWidth = entries[0]?.contentRect.width ?? 0;
    if (nextWidth > 0 && nextWidth !== containerWidth.value) {
      containerWidth.value = nextWidth;
    }
  });
  resizeObserver.observe(containerRef.value);
  renderChart();
});

onBeforeUnmount(() => {
  resizeObserver?.disconnect();
});

watch([() => props.points, containerWidth, lineColor], renderChart, { deep: true });
</script>

<template>
  <div ref="containerRef" class="relative w-full">
    <svg ref="svgRef" class="block w-full overflow-visible" />

    <ChartTooltip
      v-if="tooltip"
      class="pointer-events-none absolute z-30"
      :style="{
        left: `${tooltip.x}px`,
        top: `${tooltip.y}px`,
        transform: tooltip.flipY ? 'translateY(-100%)' : undefined,
      }"
    >
      <ChartTooltipHeader>{{ formatMonthLabel(tooltip.point.month) }}</ChartTooltipHeader>
      <ChartTooltipHero>{{ tooltip.point.index.toFixed(1) }}</ChartTooltipHero>
      <ChartTooltipDivider />
      <ChartTooltipRow
        :label="$t('analytics.receiptItems.inflation.vsStart')"
        :value="`${tooltip.point.changeFromBasePercent > 0 ? '+' : ''}${tooltip.point.changeFromBasePercent}%`"
      />
      <ChartTooltipRow
        :label="$t('analytics.receiptItems.inflation.trackedLabel')"
        :value="String(tooltip.point.trackedProductCount)"
      />
    </ChartTooltip>
  </div>
</template>
