<script setup lang="ts">
import { getLifeGraph } from '@/api/stats';
import { Button } from '@/components/lib/ui/button';
import { Callout } from '@/components/lib/ui/callout';
import { Card } from '@/components/lib/ui/card';
import { useFormatCurrency } from '@/composable/formatters';
import { useWorkHours } from '@/composable/use-work-hours';
import type { LifeGraphNode, LifeGraphPeriod } from '@bt/shared/types';
import { keepPreviousData, useQuery } from '@tanstack/vue-query';
import { TriangleAlertIcon } from '@lucide/vue';
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';

import LifeForceGraph from './life-force-graph.vue';

useI18n();
const { formatBaseCurrency } = useFormatCurrency();
const { formatWorkHours } = useWorkHours();

const period = ref<LifeGraphPeriod>('1y');
const showPayees = ref(true);
const showProducts = ref(true);
const selectedNode = ref<LifeGraphNode | null>(null);

const periods: LifeGraphPeriod[] = ['3m', '6m', '1y', 'all'];

const { data, isPending, isError, refetch } = useQuery({
  queryKey: ['stats', 'life-graph', period],
  queryFn: () => getLifeGraph({ period: period.value }),
  placeholderData: keepPreviousData,
});

const visibleNodes = computed(() => {
  if (!data.value) return [];
  return data.value.nodes.filter((n) => {
    if (n.kind === 'payee' && !showPayees.value) return false;
    if (n.kind === 'product' && !showProducts.value) return false;
    return true;
  });
});

const visibleNodeIds = computed(() => new Set(visibleNodes.value.map((n) => n.id)));

const visibleLinks = computed(() => {
  if (!data.value) return [];
  return data.value.links.filter(
    (l) => visibleNodeIds.value.has(l.source) && visibleNodeIds.value.has(l.target),
  );
});

const activeProject = computed(() => {
  if (!data.value) return null;
  const projectId =
    selectedNode.value?.kind === 'project'
      ? selectedNode.value.projectId
      : selectedNode.value?.projectId;
  if (!projectId) return data.value.projects[0] ?? null;
  return data.value.projects.find((p) => p.id === projectId) ?? data.value.projects[0] ?? null;
});
</script>

<template>
  <div class="space-y-4">
    <!-- Controls -->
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
          {{ $t(`analytics.lifeGraph.periods.${p}`) }}
        </button>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          :variant="showPayees ? 'default' : 'outline'"
          @click="showPayees = !showPayees"
        >
          {{ $t('analytics.lifeGraph.toggles.payees') }}
        </Button>
        <Button
          size="sm"
          :variant="showProducts ? 'default' : 'outline'"
          @click="showProducts = !showProducts"
        >
          {{ $t('analytics.lifeGraph.toggles.products') }}
        </Button>
      </div>
    </div>

    <div v-if="isPending && !data" class="border-border bg-card h-[520px] animate-pulse rounded-lg border" />

    <Callout v-else-if="isError" variant="warning">
      <div class="flex items-center justify-between gap-3">
        <span class="flex items-center gap-2">
          <TriangleAlertIcon class="size-4" />
          {{ $t('analytics.lifeGraph.loadError') }}
        </span>
        <Button size="sm" variant="outline" @click="refetch()">
          {{ $t('common.actions.retry') }}
        </Button>
      </div>
    </Callout>

    <div v-else-if="data" class="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]">
      <Card class="p-2">
        <LifeForceGraph
          :nodes="visibleNodes"
          :links="visibleLinks"
          :selected-id="selectedNode?.id ?? null"
          @select="selectedNode = $event"
        />
      </Card>

      <!-- Project Inspector + Cluster List -->
      <div class="space-y-4">
        <Card v-if="activeProject" class="space-y-3 p-4">
          <div class="flex items-center gap-2">
            <span class="inline-block size-3 rounded-full" :style="{ backgroundColor: activeProject.color }" />
            <h3 class="text-sm font-semibold">{{ activeProject.name }}</h3>
          </div>

          <div class="grid grid-cols-2 gap-3 text-xs">
            <div>
              <div class="text-muted-foreground">{{ $t('analytics.lifeGraph.inspector.totalSpend') }}</div>
              <div class="text-base font-bold">{{ formatBaseCurrency(activeProject.amount) }}</div>
            </div>
            <div>
              <div class="text-muted-foreground">{{ $t('analytics.lifeGraph.inspector.share') }}</div>
              <div class="text-base font-bold">{{ activeProject.sharePct }}%</div>
            </div>
          </div>

          <div v-if="formatWorkHours(activeProject.amount)" class="text-muted-foreground text-xs">
            {{ $t('analytics.lifeGraph.inspector.workHours') }}:
            <span class="text-foreground font-semibold">{{ formatWorkHours(activeProject.amount) }}</span>
          </div>

          <div v-if="activeProject.topPayees.length" class="space-y-1 text-xs">
            <div class="text-muted-foreground font-semibold uppercase">
              {{ $t('analytics.lifeGraph.inspector.topPayees') }}
            </div>
            <div
              v-for="payee in activeProject.topPayees"
              :key="payee.name"
              class="flex justify-between gap-2"
            >
              <span class="truncate">{{ payee.name }}</span>
              <span class="shrink-0 font-medium">{{ formatBaseCurrency(payee.amount) }}</span>
            </div>
          </div>

          <div v-if="activeProject.topItems.length" class="space-y-1 text-xs">
            <div class="text-muted-foreground font-semibold uppercase">
              {{ $t('analytics.lifeGraph.inspector.topItems') }}
            </div>
            <div
              v-for="item in activeProject.topItems"
              :key="item.name"
              class="flex justify-between gap-2"
            >
              <span class="truncate">{{ item.name }}</span>
              <span class="shrink-0 font-medium">{{ formatBaseCurrency(item.amount) }}</span>
            </div>
          </div>
        </Card>

        <Card class="space-y-1.5 p-3">
          <button
            v-for="proj in data.projects"
            :key="proj.id"
            type="button"
            class="hover:bg-muted/60 flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left text-xs transition-colors"
            :class="activeProject?.id === proj.id ? 'bg-muted' : ''"
            @click="
              selectedNode =
                data.nodes.find((n) => n.id === `project:${proj.id}`) ?? null
            "
          >
            <span class="flex items-center gap-2 truncate font-medium">
              <span class="inline-block size-2.5 shrink-0 rounded-full" :style="{ backgroundColor: proj.color }" />
              <span class="truncate">{{ proj.name }}</span>
            </span>
            <span class="text-muted-foreground shrink-0">
              {{ formatBaseCurrency(proj.amount) }} · {{ proj.sharePct }}%
            </span>
          </button>
        </Card>
      </div>
    </div>
  </div>
</template>
