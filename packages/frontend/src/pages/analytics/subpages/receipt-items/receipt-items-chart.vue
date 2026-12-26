<script lang="ts" setup>
import {
  ChartTooltip,
  ChartTooltipDivider,
  ChartTooltipHeader,
  ChartTooltipHero,
  ChartTooltipRow,
} from '@/components/common/charts/chart-tooltip';
import { formatProductUnit } from '@/components/receipt-items/format-unit';
import { areAmountsHidden, maskAmountText } from '@/js/helpers/formatters';
import { cn } from '@/lib/utils';
import BrandLogo from '@/components/common/brand-logo.vue';
import { toEntityLogoDisplayProps } from '@/components/common/logo-selection';
import type { PayeeLookupItem, ReceiptAnalyticsMetric, ReceiptAnalyticsPoint, ReceiptAnalyticsSeries } from '@bt/shared/types';
import * as d3 from 'd3';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';

const { t } = useI18n();

const props = defineProps<{
  series: ReceiptAnalyticsSeries[];
  payees: PayeeLookupItem[];
  metric: ReceiptAnalyticsMetric;
  currencyCode: string;
  unitLabel: string | null;
}>();

const emit = defineEmits<{
  selectPoint: [point: ReceiptAnalyticsPoint];
}>();

interface TooltipState {
  x: number;
  y: number;
  flipY: boolean;
  seriesLabel: string;
  color: string;
  point: ReceiptAnalyticsPoint;
}

const COLORS = d3.schemeTableau10;

const containerRef = ref<HTMLDivElement | null>(null);
const svgRef = ref<SVGSVGElement | null>(null);
const containerWidth = ref(0);
const hiddenKeys = ref<Set<string>>(new Set());
const tooltip = ref<TooltipState | null>(null);

const colorForIndex = ({ index }: { index: number }): string => COLORS[index % COLORS.length] ?? '#3b82f6';

// Keep comparisons readable when a category has many brands or stores. Rank
// by spend, or by sample count for unit-price comparisons, and avoid implying
// that unrelated products in a synthetic "Other" series are comparable.
const displayedSeries = computed(() => {
  const ranked = [...props.series].sort((a, b) => {
    const score = (series: ReceiptAnalyticsSeries) =>
      props.metric === 'unitPrice'
        ? series.points.reduce((sum, point) => sum + point.itemCount, 0)
        : series.points.reduce((sum, point) => sum + point.value, 0);
    return score(b) - score(a);
  });
  return ranked.slice(0, 6);
});

const payeeById = computed(() => new Map<string, PayeeLookupItem>(props.payees.map((payee) => [payee.id, payee])));
const logoForSeries = (key: string) => payeeById.value.get(key.split('::')[0] ?? key);

const visibleSeries = computed(() =>
  displayedSeries.value
    .map((entry, index) => ({ ...entry, color: colorForIndex({ index }) }))
    .filter((entry) => !hiddenKeys.value.has(entry.key)),
);

const toggleSeries = ({ key }: { key: string }) => {
  const next = new Set(hiddenKeys.value);
  if (next.has(key)) {
    next.delete(key);
  } else {
    next.add(key);
  }
  hiddenKeys.value = next;
};

const formatValue = ({ value }: { value: number }): string => {
  const formatted = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value);
  const localizedUnit = formatProductUnit(props.unitLabel, t);
  if (props.metric === 'unitPrice') {
    if (areAmountsHidden.value) return maskAmountText({ text: '' });
    return localizedUnit
      ? `${formatted} ${props.currencyCode}/${localizedUnit}`
      : `${formatted} ${props.currencyCode}`;
  }
  if (props.metric === 'totalSpent') {
    return maskAmountText({ text: `${formatted} ${props.currencyCode}` });
  }
  return localizedUnit ? `${formatted} ${localizedUnit}` : formatted;
};

const formatCompactAxis = ({ value }: { value: number }): string => {
  if (areAmountsHidden.value && props.metric !== 'quantity') return '••';
  return new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(value);
};

const formatPointDate = ({ date }: { date: string }): string => {
  const parsed = new Date(`${date}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return date;
  return new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric' }).format(parsed);
};

const formatAxisDate = ({ date }: { date: Date }): string =>
  new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(date);

const renderChart = () => {
  const svgEl = svgRef.value;
  if (!svgEl || containerWidth.value <= 0) return;

  const svg = d3.select(svgEl);
  svg.selectAll('*').remove();

  const renderedSeries =
    props.metric === 'unitPrice'
      ? visibleSeries.value
      : visibleSeries.value.map((s) => {
          const byDate = new Map<string, ReceiptAnalyticsPoint>();
          for (const pt of s.points) {
            const existing = byDate.get(pt.date);
            if (!existing) {
              byDate.set(pt.date, { ...pt });
            } else {
              const sum = existing.value + pt.value;
              byDate.set(pt.date, {
                date: pt.date,
                value: props.metric === 'quantity' ? Number(sum.toFixed(4)) : Number(sum.toFixed(2)),
                itemCount: existing.itemCount + pt.itemCount,
                storeName: existing.storeName === pt.storeName ? existing.storeName : undefined,
                brand: existing.brand === pt.brand ? existing.brand : undefined,
              });
            }
          }
          return { ...s, points: [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)) };
        });

  const allPoints = renderedSeries.flatMap((s) => s.points);
  if (!allPoints.length) return;

  const width = containerWidth.value;
  const height = 340;
  const margin = { top: 18, right: 18, bottom: 34, left: 58 };
  const innerWidth = Math.max(width - margin.left - margin.right, 120);
  const innerHeight = height - margin.top - margin.bottom;

  svg.attr('viewBox', `0 0 ${width} ${height}`).attr('width', width).attr('height', height);

  const defs = svg.append('defs');
  const g = svg.append('g').attr('transform', `translate(${margin.left},${margin.top})`);

  const maxY = d3.max(allPoints, (d) => d.value) ?? 0;
  const yScale = d3
    .scaleLinear()
    .domain([0, maxY === 0 ? 1 : maxY * 1.14])
    .nice()
    .range([innerHeight, 0]);

  // Subtle horizontal gridlines
  g.append('g')
    .attr('class', 'text-border')
    .call(
      d3
        .axisLeft(yScale)
        .ticks(5)
        .tickSize(-innerWidth)
        .tickFormat(() => ''),
    )
    .call((sel) => sel.select('.domain').remove())
    .selectAll('line')
    .attr('stroke', 'currentColor')
    .attr('stroke-opacity', 0.35)
    .attr('stroke-dasharray', '3,3');

  // Clean Y axis with compact tabular formatting
  g.append('g')
    .attr('class', 'text-muted-foreground text-[11px] tabular-nums')
    .call(
      d3
        .axisLeft(yScale)
        .ticks(5)
        .tickSize(0)
        .tickPadding(8)
        .tickFormat((d) => formatCompactAxis({ value: Number(d) })),
    )
    .call((sel) => sel.select('.domain').remove());

  // Crosshair line (visible on hover)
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

  const showTooltip = ({
    event,
    seriesLabel,
    color,
    point,
    crosshairX,
  }: {
    event: MouseEvent;
    seriesLabel: string;
    color: string;
    point: ReceiptAnalyticsPoint;
    crosshairX?: number;
  }) => {
    const rect = containerRef.value?.getBoundingClientRect();
    if (!rect) return;
    if (crosshairX !== undefined) {
      crosshair.attr('x1', crosshairX).attr('x2', crosshairX).attr('opacity', 1);
    }
    const tooltipWidth = 240;
    const rawX = event.clientX - rect.left + 14;
    const clampedX =
      rawX + tooltipWidth > rect.width ? Math.max(event.clientX - rect.left - tooltipWidth - 14, 8) : Math.max(rawX, 8);
    const relY = event.clientY - rect.top;
    const flipY = relY > rect.height * 0.52;
    tooltip.value = {
      x: clampedX,
      y: flipY ? Math.max(relY - 12, 8) : Math.max(relY + 12, 8),
      flipY,
      seriesLabel,
      color,
      point,
    };
  };

  const hideTooltip = () => {
    crosshair.attr('opacity', 0);
    tooltip.value = null;
  };

  if (props.metric === 'unitPrice') {
    const parsedDates = allPoints.map((d) => new Date(`${d.date}T00:00:00`));
    const extent = d3.extent(parsedDates) as [Date, Date];
    const singleDate = extent[0].getTime() === extent[1].getTime();
    const minDate = singleDate ? new Date(extent[0].getTime() - 86_400_000) : extent[0];
    const maxDate = singleDate ? new Date(extent[1].getTime() + 86_400_000) : extent[1];

    const xScale = d3.scaleTime().domain([minDate, maxDate]).range([0, innerWidth]);

    const spanDays = Math.max(1, Math.round((maxDate.getTime() - minDate.getTime()) / 86_400_000));
    const xAxis = d3
      .axisBottom(xScale)
      .tickSize(0)
      .tickPadding(10)
      .tickFormat((d) => formatAxisDate({ date: d as Date }));
    if (spanDays <= 14) {
      xAxis.ticks(d3.timeDay.every(Math.max(1, Math.ceil(spanDays / 6))));
    } else {
      xAxis.ticks(Math.min(6, Math.max(2, Math.floor(innerWidth / 95))));
    }

    g.append('g')
      .attr('class', 'text-muted-foreground text-[11px]')
      .attr('transform', `translate(0,${innerHeight})`)
      .call(xAxis)
      .call((sel) => sel.select('.domain').attr('stroke', 'currentColor').attr('stroke-opacity', 0.25));

    const lineGen = d3
      .line<ReceiptAnalyticsPoint>()
      .x((d) => xScale(new Date(`${d.date}T00:00:00`)))
      .y((d) => yScale(d.value))
      .curve(d3.curveMonotoneX);

    const areaGen = d3
      .area<ReceiptAnalyticsPoint>()
      .x((d) => xScale(new Date(`${d.date}T00:00:00`)))
      .y0(innerHeight)
      .y1((d) => yScale(d.value))
      .curve(d3.curveMonotoneX);

    const showArea = visibleSeries.value.length <= 2;

    // Let users find points by moving across the plot area, even when markers
    // are small or multiple receipts overlap on the same day. Placed behind
    // marks so direct hovering/clicking on circles still works.
    const findNearestUnitPoint = (event: MouseEvent | PointerEvent) => {
      const [pointerX, pointerY] = d3.pointer(event, g.node());
      let nearest: {
        series: (typeof visibleSeries.value)[number];
        point: ReceiptAnalyticsPoint;
        x: number;
        score: number;
      } | null = null;
      for (const series of visibleSeries.value) {
        for (const point of series.points) {
          const x = xScale(new Date(`${point.date}T00:00:00`));
          const y = yScale(point.value);
          const score = (pointerX - x) ** 2 + (pointerY - y) ** 2;
          if (!nearest || score < nearest.score) nearest = { series, point, x, score };
        }
      }
      return nearest;
    };

    g.append('rect')
      .attr('width', innerWidth)
      .attr('height', innerHeight)
      .attr('fill', 'transparent')
      .style('pointer-events', 'all')
      .on('pointermove', (event: PointerEvent) => {
        const nearest = findNearestUnitPoint(event);
        if (nearest) {
          showTooltip({
            event,
            seriesLabel: nearest.series.label,
            color: nearest.series.color,
            point: nearest.point,
            crosshairX: nearest.x,
          });
        }
      })
      .on('click', (event: MouseEvent) => {
        const nearest = findNearestUnitPoint(event);
        if (nearest?.point.transactionId) {
          emit('selectPoint', nearest.point);
        }
      })
      .on('pointerleave', hideTooltip);

    for (const [seriesIdx, s] of visibleSeries.value.entries()) {
      if (showArea && s.points.length > 1) {
        const gradId = `receipt-area-grad-${seriesIdx}`;
        const grad = defs
          .append('linearGradient')
          .attr('id', gradId)
          .attr('x1', '0')
          .attr('y1', '0')
          .attr('x2', '0')
          .attr('y2', '1');
        grad.append('stop').attr('offset', '0%').attr('stop-color', s.color).attr('stop-opacity', 0.18);
        grad.append('stop').attr('offset', '100%').attr('stop-color', s.color).attr('stop-opacity', 0.01);

        g.append('path').datum(s.points).attr('fill', `url(#${gradId})`).attr('d', areaGen);
      }

      if (s.points.length > 1) {
        g.append('path')
          .datum(s.points)
          .attr('fill', 'none')
          .attr('stroke', s.color)
          .attr('stroke-width', 2.25)
          .attr('stroke-linecap', 'round')
          .attr('stroke-linejoin', 'round')
          .attr('d', lineGen);
      }

      g.selectAll(null)
        .data(s.points)
        .enter()
        .append('circle')
        .attr('cx', (d) => xScale(new Date(`${d.date}T00:00:00`)))
        .attr('cy', (d) => yScale(d.value))
        .attr('r', 4.5)
        .attr('fill', s.color)
        .attr('stroke', 'var(--card, #fff)')
        .attr('stroke-width', 2)
        .style('cursor', 'pointer')
        .style('transition', 'r 120ms ease, stroke-width 120ms ease')
        .on('mouseenter', function (event: MouseEvent, point: ReceiptAnalyticsPoint) {
          d3.select(this).attr('r', 6.5).attr('stroke-width', 2.5);
          showTooltip({
            event,
            seriesLabel: s.label,
            color: s.color,
            point,
            crosshairX: xScale(new Date(`${point.date}T00:00:00`)),
          });
        })
        .on('mousemove', (event: MouseEvent, point: ReceiptAnalyticsPoint) =>
          showTooltip({
            event,
            seriesLabel: s.label,
            color: s.color,
            point,
            crosshairX: xScale(new Date(`${point.date}T00:00:00`)),
          }),
        )
        .on('mouseleave', function () {
          d3.select(this).attr('r', 4.5).attr('stroke-width', 2);
          hideTooltip();
        })
        .on('click', (_event: MouseEvent, point: ReceiptAnalyticsPoint) => {
          if (point.transactionId) {
            emit('selectPoint', point);
          }
        });
    }
  } else {
    // Grouped bar chart for totalSpent / quantity
    const uniqueDates = [...new Set(allPoints.map((d) => d.date))].sort((a, b) => a.localeCompare(b));
    const x0 = d3.scaleBand().domain(uniqueDates).range([0, innerWidth]).padding(0.24);
    const x1 = d3
      .scaleBand()
      .domain(renderedSeries.map((s) => s.key))
      .range([0, x0.bandwidth()])
      .padding(0.1);

    const step = Math.max(1, Math.ceil(uniqueDates.length / Math.max(2, Math.floor(innerWidth / 85))));
    g.append('g')
      .attr('class', 'text-muted-foreground text-[11px]')
      .attr('transform', `translate(0,${innerHeight})`)
      .call(
        d3
          .axisBottom(x0)
          .tickValues(uniqueDates.filter((_, i) => i % step === 0))
          .tickSize(0)
          .tickPadding(10)
          .tickFormat((d) => formatAxisDate({ date: new Date(`${d}T00:00:00`) })),
      )
      .call((sel) => sel.select('.domain').attr('stroke', 'currentColor').attr('stroke-opacity', 0.25));

    const findNearestBarPoint = (event: MouseEvent | PointerEvent) => {
      const [pointerX, pointerY] = d3.pointer(event, g.node());
      let nearest: {
        series: (typeof renderedSeries)[number];
        point: ReceiptAnalyticsPoint;
        x: number;
        score: number;
      } | null = null;
      for (const series of renderedSeries) {
        for (const point of series.points) {
          const x = (x0(point.date) ?? 0) + (x1(series.key) ?? 0) + x1.bandwidth() / 2;
          const y = yScale(point.value);
          const score = (pointerX - x) ** 2 + (pointerY - y) ** 2 * 0.35;
          if (!nearest || score < nearest.score) nearest = { series, point, x, score };
        }
      }
      return nearest;
    };

    g.append('rect')
      .attr('width', innerWidth)
      .attr('height', innerHeight)
      .attr('fill', 'transparent')
      .style('pointer-events', 'all')
      .on('pointermove', (event: PointerEvent) => {
        const nearest = findNearestBarPoint(event);
        if (nearest) {
          showTooltip({
            event,
            seriesLabel: nearest.series.label,
            color: nearest.series.color,
            point: nearest.point,
            crosshairX: nearest.x,
          });
        }
      })
      .on('click', (event: MouseEvent) => {
        const nearest = findNearestBarPoint(event);
        if (nearest?.point.transactionId) {
          emit('selectPoint', nearest.point);
        }
      })
      .on('pointerleave', hideTooltip);

    for (const s of renderedSeries) {
      g.selectAll(null)
        .data(s.points)
        .enter()
        .append('rect')
        .attr('x', (d) => (x0(d.date) ?? 0) + (x1(s.key) ?? 0))
        .attr('y', (d) => yScale(d.value))
        .attr('width', Math.max(x1.bandwidth(), 4))
        .attr('height', (d) => Math.max(innerHeight - yScale(d.value), 2))
        .attr('rx', 4)
        .attr('fill', s.color)
        .attr('opacity', 0.88)
        .style('cursor', 'pointer')
        .style('transition', 'opacity 120ms ease')
        .on('mouseenter', function (event: MouseEvent, point: ReceiptAnalyticsPoint) {
          d3.select(this).attr('opacity', 1);
          showTooltip({
            event,
            seriesLabel: s.label,
            color: s.color,
            point,
            crosshairX: (x0(point.date) ?? 0) + (x1(s.key) ?? 0) + Math.max(x1.bandwidth(), 4) / 2,
          });
        })
        .on('mousemove', (event: MouseEvent, point: ReceiptAnalyticsPoint) =>
          showTooltip({
            event,
            seriesLabel: s.label,
            color: s.color,
            point,
            crosshairX: (x0(point.date) ?? 0) + (x1(s.key) ?? 0) + Math.max(x1.bandwidth(), 4) / 2,
          }),
        )
        .on('mouseleave', function () {
          d3.select(this).attr('opacity', 0.88);
          hideTooltip();
        })
        .on('click', (_event: MouseEvent, point: ReceiptAnalyticsPoint) => {
          if (point.transactionId) {
            emit('selectPoint', point);
          }
        });
    }
  }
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

watch(
  () => props.series,
  () => {
    hiddenKeys.value = new Set();
  },
);

watch([() => props.series, () => props.metric, visibleSeries, containerWidth, areAmountsHidden], renderChart, {
  deep: true,
});
</script>

<template>
  <div class="grid gap-4">
    <!-- Interactive legend -->
    <div v-if="series.length" class="grid gap-2">
      <p v-if="series.length > displayedSeries.length" class="text-muted-foreground text-xs">
        {{ $t('analytics.receiptItems.chart.topSeries', { shown: displayedSeries.length, total: series.length }) }}
      </p>
      <div class="flex flex-wrap items-center gap-2">
      <button
        v-for="(entry, index) in displayedSeries"
        :key="entry.key"
        type="button"
        :class="
          cn(
            'border-border/70 bg-muted/40 hover:bg-muted inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-all',
            hiddenKeys.has(entry.key) ? 'line-through opacity-40' : 'opacity-100',
          )
        "
        @click="toggleSeries({ key: entry.key })"
      >
        <BrandLogo
          v-if="logoForSeries(entry.key)"
          v-bind="toEntityLogoDisplayProps(logoForSeries(entry.key)!)"
          :name="entry.label"
          class="size-4 rounded-full"
        />
        <span
          v-else
          class="size-2.5 shrink-0 rounded-full"
          :style="{ backgroundColor: colorForIndex({ index }) }"
        />
        <span>{{ entry.label }}</span>
        <span class="text-muted-foreground tabular-nums">({{ entry.points.length }})</span>
      </button>
      </div>
    </div>

    <!-- Chart canvas + native MoneyMatter tooltip -->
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
        <ChartTooltipHeader>{{ formatPointDate({ date: tooltip.point.date }) }}</ChartTooltipHeader>
        <ChartTooltipHero>{{ formatValue({ value: tooltip.point.value }) }}</ChartTooltipHero>
        <ChartTooltipDivider />
        <ChartTooltipRow :color="tooltip.color" :label="tooltip.seriesLabel" />
        <ChartTooltipRow
          v-if="tooltip.point.rawName"
          :label="tooltip.point.rawName"
          :value="tooltip.point.brand ?? undefined"
        />
        <ChartTooltipRow
          v-if="tooltip.point.quantity"
          :label="$t('analytics.receiptItems.metrics.quantity')"
          :value="`${tooltip.point.quantity} ${formatProductUnit(tooltip.point.unit, t)}`.trim()"
        />
        <div v-if="tooltip.point.transactionId" class="text-muted-foreground mt-1.5 text-[10px]">
          {{ $t('analytics.receiptItems.chart.clickToOpenTransaction') }}
        </div>
      </ChartTooltip>
    </div>
  </div>
</template>
