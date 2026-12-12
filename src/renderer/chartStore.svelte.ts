import type { ChartConfig, ResultView, SavedChart } from '../common/chart';
import type { PivotConfig } from '../common/pivot';
import { markDirty } from './projectStore.svelte';

export const charts = $state<SavedChart[]>([]);

function find(database: string | null, name: string): SavedChart | undefined {
  return charts.find((chart) => chart.database === database && chart.name === name);
}

function findOrAdd(database: string | null, name: string): SavedChart {
  const existing = find(database, name);
  if (existing) return existing;
  charts.push({ database, name, view: 'table', config: null });
  return charts[charts.length - 1];
}

export function resultView(database: string | null, name: string): ResultView {
  return find(database, name)?.view ?? 'table';
}

export function savedChartConfig(database: string | null, name: string): ChartConfig | null {
  return find(database, name)?.config ?? null;
}

export function savedPivotConfig(database: string | null, name: string): PivotConfig | null {
  return find(database, name)?.pivot ?? null;
}

export function pivotEnabled(database: string | null, name: string): boolean {
  return find(database, name)?.pivot?.enabled === true;
}

export function setPivotConfig(database: string | null, name: string, pivot: PivotConfig): void {
  findOrAdd(database, name).pivot = pivot;
  markDirty();
}

export function setResultView(database: string | null, name: string, view: ResultView): void {
  findOrAdd(database, name).view = view;
}

export function setChartConfig(database: string | null, name: string, config: ChartConfig): void {
  findOrAdd(database, name).config = config;
  markDirty();
}

export function renameChart(database: string | null, from: string, to: string): void {
  const chart = find(database, from);
  if (chart) chart.name = to;
}

export function deleteChart(database: string | null, name: string): void {
  const index = charts.findIndex((chart) => chart.database === database && chart.name === name);
  if (index !== -1) charts.splice(index, 1);
}

export function deleteDatabaseCharts(database: string): void {
  for (let index = charts.length - 1; index >= 0; index--) {
    if (charts[index].database === database) charts.splice(index, 1);
  }
}

export function renameDatabaseCharts(from: string, to: string): void {
  for (const chart of charts) {
    if (chart.database === from) chart.database = to;
  }
}
