<script lang="ts">
  import ReportErrorButton from './ReportErrorButton.svelte';
  import { onDestroy, type Snippet } from 'svelte';
  import * as echarts from 'echarts/core';
  import { BarChart, LineChart, PieChart, ScatterChart } from 'echarts/charts';
  import { GridComponent, LegendComponent, TooltipComponent } from 'echarts/components';
  import { CanvasRenderer, SVGRenderer } from 'echarts/renderers';
  import { CHART_MAX_POINTS, chartColumns, fitChart, isNumericColumn, toChartValue, type ChartConfig, type ChartType, type ChartValue } from '../common/chart';
  import type { QueryResult, QueryRow, StatsColumn } from '../common/types';
  import { buildChart, type ChartTheme } from './chartOption';
  import { savedChartConfig, setChartConfig } from './chartStore.svelte';
  import { canFetchChartRows, fetchChartRows } from './databaseStore.svelte';
  import { reportError } from './errorReporting';
  import { sourceOf, track } from './tracking';

  echarts.use([BarChart, LineChart, PieChart, ScatterChart, GridComponent, LegendComponent, TooltipComponent, CanvasRenderer, SVGRenderer]);

  let {
    result,
    database,
    rows,
    complete,
    onmessage,
    pivot = null,
    pivotSettings,
  }: {
    result: QueryResult;
    database: string | null;
    rows: QueryRow[];
    complete: boolean;
    onmessage: (message: string) => void;
    pivot?: PivotChartData | null;
    pivotSettings?: Snippet;
  } = $props();

  type PivotChartData = {
    columns: StatsColumn[];
    rows: ChartValue[][] | null;
    config: ChartConfig;
    notes: string[];
    loading: boolean;
    errorMessage: string | null;
  };

  const TYPES: { type: ChartType; label: string; icon: string }[] = [
    { type: 'bar', label: 'Bar', icon: 'ph-chart-bar' },
    { type: 'line', label: 'Line', icon: 'ph-chart-line' },
    { type: 'area', label: 'Area', icon: 'ph-chart-line-up' },
    { type: 'scatter', label: 'Scatter', icon: 'ph-chart-scatter' },
    { type: 'pie', label: 'Pie', icon: 'ph-chart-pie-slice' },
  ];

  const resultColumns = $derived<StatsColumn[]>(result.columns.map((column) => ({ name: column.name, tpe: column.tpe })));
  const columns = $derived(pivot?.columns ?? resultColumns);
  const numericColumns = $derived(columns.filter((column) => isNumericColumn(column.tpe)).map((column) => column.name));
  const config = $derived(pivot?.config ?? fitChart(savedChartConfig(database, result.name), resultColumns));
  const neededKey = $derived(config.y.length === 0 ? '' : chartColumns(config).join('\u0000'));
  const isPie = $derived(config.type === 'pie');
  const seriesCount = $derived(config.splitBy !== null ? 2 : config.y.length);

  function update(patch: Partial<ChartConfig>): void {
    if (pivot !== null) {
      const { type, stacked, logScale } = { ...config, ...patch };
      setChartConfig(database, result.name, { ...fitChart(savedChartConfig(database, result.name), resultColumns), type, stacked, logScale });
      track('chart_change', { source: sourceOf(database), type, series: config.y.length, split: config.splitBy !== null, pivot: true });
      return;
    }
    const next = fitChart({ ...config, ...patch }, columns);
    setChartConfig(database, result.name, next);
    track('chart_change', { source: sourceOf(database), type: next.type, series: next.y.length, split: next.splitBy !== null });
  }

  type ChartData = { key: string; rows: ChartValue[][]; truncated: boolean };

  let data = $state.raw<ChartData | null>(null);
  let loading = $state(false);
  let errorMessage = $state<string | null>(null);

  $effect(() => {
    const key = neededKey;
    const base = result;
    errorMessage = null;
    loading = false;
    if (key === '' || pivot !== null) {
      data = null;
      return;
    }
    const names = key.split('\u0000');
    const specs = names.map((name) => columns.find((column) => column.name === name)!);

    if (complete || !canFetchChartRows(database, base)) {
      const indexes = names.map((name) => base.columns.findIndex((column) => column.name === name));
      const loaded = rows.slice(0, CHART_MAX_POINTS).map((row) => indexes.map((index, column) => toChartValue(row.values[index], specs[column].tpe)));
      data = { key, rows: loaded, truncated: !complete || rows.length > CHART_MAX_POINTS };
      return;
    }

    const controller = new AbortController();
    loading = true;
    fetchChartRows(database, base, specs, CHART_MAX_POINTS, controller.signal)
      .then((fetched) => {
        if (!controller.signal.aborted) data = { key, ...fetched };
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        reportError('Failed to load the chart rows', error);
        errorMessage = error instanceof Error ? error.message : String(error);
      })
      .finally(() => {
        if (!controller.signal.aborted) loading = false;
      });
    return () => controller.abort();
  });

  let root: HTMLDivElement;
  let container: HTMLDivElement;
  let width = $state(0);
  let height = $state(0);
  let chart = $state.raw<echarts.ECharts | null>(null);
  let theme = $state.raw<ChartTheme | null>(null);

  function toRgba(color: string): string {
    const context = document.createElement('canvas').getContext('2d')!;
    context.canvas.width = 1;
    context.canvas.height = 1;
    context.fillStyle = color;
    context.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
    return `rgba(${r}, ${g}, ${b}, ${(a / 255).toFixed(3)})`;
  }

  function readTheme(): ChartTheme {
    const style = getComputedStyle(root);
    return {
      text: toRgba(style.color),
      muted: toRgba(`color-mix(in oklch, ${style.color} 60%, transparent)`),
      grid: toRgba(`color-mix(in oklch, ${style.color} 12%, transparent)`),
      background: toRgba(style.backgroundColor),
    };
  }

  $effect(() => {
    if (width === 0 || height === 0) return;
    if (chart === null) {
      theme = readTheme();
      chart = echarts.init(container, null, { renderer: 'canvas' });
    } else {
      chart.resize();
    }
  });

  const chartRows = $derived(pivot !== null ? pivot.rows : data !== null && data.key === neededKey ? data.rows : null);
  const built = $derived(chartRows !== null && theme !== null ? buildChart(config, columns, chartRows, theme) : null);
  const shownError = $derived(pivot !== null ? pivot.errorMessage : errorMessage);
  const shownLoading = $derived(pivot !== null ? pivot.loading : loading);

  $effect(() => {
    if (chart === null) return;
    if (built === null || built.option === null) chart.clear();
    else chart.setOption(built.option, { notMerge: true });
  });

  onDestroy(() => chart?.dispose());

  const notes = $derived.by(() => {
    const list: string[] = [...(pivot?.notes ?? [])];
    if (pivot === null && data?.truncated) {
      const shown = data.rows.length.toLocaleString();
      list.push(complete ? `Showing the first ${shown} rows.` : `Showing the first ${shown} of ${result.count.toLocaleString()} rows. Aggregate in the query to chart all of them.`);
    }
    return [...list, ...(built?.notes ?? [])];
  });

  const emptyMessage = $derived(
    numericColumns.length === 0
      ? 'This result has no number columns to chart. Charts need at least one number column.'
      : config.y.length === 0
        ? `Pick a number column for the ${isPie ? 'value' : 'Y axis'}.`
        : (built?.blocked ?? null),
  );

  function fileName(extension: string): string {
    return `${result.name.replace(/[\\/:*?"<>|]/g, '_')}.${extension}`;
  }

  function download(url: string, name: string): void {
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
  }

  function pngUrl(): string {
    return chart!.getDataURL({ type: 'png', pixelRatio: 2, backgroundColor: theme!.background });
  }

  async function copyImage(): Promise<void> {
    try {
      const blob = await (await fetch(pngUrl())).blob();
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      track('chart_export', { source: sourceOf(database), format: 'clipboard' });
      onmessage('Copied the chart');
    } catch (error) {
      reportError('Failed to copy the chart', error);
      onmessage("Couldn't copy the chart");
    }
  }

  function savePng(): void {
    track('chart_export', { source: sourceOf(database), format: 'png' });
    download(pngUrl(), fileName('png'));
  }

  function saveSvg(): void {
    const element = document.createElement('div');
    const svgChart = echarts.init(element, null, { renderer: 'svg', width: chart!.getWidth(), height: chart!.getHeight() });
    try {
      svgChart.setOption({ ...built!.option!, animation: false, backgroundColor: theme!.background });
      const url = URL.createObjectURL(new Blob([svgChart.renderToSVGString()], { type: 'image/svg+xml' }));
      download(url, fileName('svg'));
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      track('chart_export', { source: sourceOf(database), format: 'svg' });
    } finally {
      svgChart.dispose();
    }
  }

  const availableY = $derived(numericColumns.filter((name) => !config.y.includes(name) && name !== config.x && name !== config.splitBy));
  const canAddY = $derived(!isPie && config.splitBy === null && availableY.length > 0);
</script>

<div bind:this={root} class="flex min-h-0 flex-1 bg-(--tab-surface)" data-testid="chart-view">
  <div class="relative flex min-w-0 flex-1 flex-col">
    <div bind:this={container} bind:clientWidth={width} bind:clientHeight={height} class="min-h-0 flex-1" data-testid="chart-canvas" data-series={built?.summary ?? ''}></div>
    {#if emptyMessage !== null}
      <div class="absolute inset-0 flex items-center justify-center p-6 text-center text-xs opacity-60" data-testid="chart-empty">{emptyMessage}</div>
    {:else if shownError !== null}
      <div class="absolute inset-0 flex items-center justify-center gap-2 p-6 text-center text-xs text-error" data-testid="chart-error">
        <i class="ph ph-warning-circle text-base"></i>{shownError}
        <ReportErrorButton source="Chart" error={shownError} class="btn btn-ghost btn-xs h-5 min-h-5 px-1.5 text-[0.6875rem] font-normal" />
      </div>
    {:else if shownLoading && built === null}
      <div class="absolute inset-0 flex items-center justify-center"><span class="loading loading-spinner loading-sm opacity-60"></span></div>
    {/if}
    {#if notes.length > 0 && emptyMessage === null}
      <div class="flex shrink-0 flex-col gap-0.5 px-3 pb-2 text-xs opacity-60" data-testid="chart-notes">
        {#each notes as note (note)}
          <div class="flex items-start gap-1.5" data-testid="chart-note"><i class="ph ph-info mt-px shrink-0 text-sm"></i>{note}</div>
        {/each}
      </div>
    {/if}
  </div>

  <div class="flex w-56 shrink-0 flex-col gap-3 overflow-y-auto border-l border-(--grid-line) p-3 text-xs" data-testid="chart-settings">
    <div class="flex flex-col gap-1">
      <span class="opacity-60">Type</span>
      <div class="flex flex-wrap gap-0.5">
        {#each TYPES as option (option.type)}
          <div class="tooltip tooltip-bottom" data-tip={option.label}>
            <button
              class="btn btn-ghost btn-xs btn-square {config.type === option.type ? 'btn-active' : 'opacity-60'}"
              onclick={() => update({ type: option.type })}
              data-testid="chart-type-{option.type}"
            >
              <i class="ph {option.icon} text-base"></i>
            </button>
          </div>
        {/each}
      </div>
    </div>

    {#if pivot !== null}
      {@render pivotSettings?.()}
    {:else}
      <label class="flex flex-col gap-1">
        <span class="opacity-60">{isPie ? 'Label' : 'X axis'}</span>
        <select
          class="select select-xs w-full"
          value={config.x ?? ''}
          onchange={(event) => update({ x: event.currentTarget.value === '' ? null : event.currentTarget.value })}
          data-testid="chart-x"
        >
          <option value="">Row number</option>
          {#each columns as column (column.name)}
            <option value={column.name}>{column.name}</option>
          {/each}
        </select>
      </label>

      <div class="flex flex-col gap-1">
        <span class="opacity-60">{isPie ? 'Value' : 'Y axis'}</span>
        {#each config.y as name (name)}
          <div class="flex items-center gap-1 rounded bg-base-content/5 py-0.5 pr-0.5 pl-2" data-testid="chart-y">
            <span class="min-w-0 flex-1 truncate" title={name}>{name}</span>
            {#if config.y.length > 1}
              <button class="btn btn-ghost btn-xs btn-square h-5 min-h-5 w-5" onclick={() => update({ y: config.y.filter((other) => other !== name) })} data-testid="chart-y-remove">
                <i class="ph ph-x text-xs"></i>
              </button>
            {/if}
          </div>
        {/each}
        {#if config.y.length === 0 && numericColumns.length > 0}
          <select class="select select-xs w-full" value="" onchange={(event) => update({ y: [event.currentTarget.value] })} data-testid="chart-y-pick">
            <option value="" disabled>Pick a column</option>
            {#each numericColumns as name (name)}
              <option value={name}>{name}</option>
            {/each}
          </select>
        {:else if canAddY}
          <select
            class="select select-xs select-ghost w-full opacity-70"
            value=""
            onchange={(event) => {
              update({ y: [...config.y, event.currentTarget.value] });
              event.currentTarget.value = '';
            }}
            data-testid="chart-y-add"
          >
            <option value="" disabled>Add a series</option>
            {#each availableY as name (name)}
              <option value={name}>{name}</option>
            {/each}
          </select>
        {/if}
      </div>
    {/if}

    {#if !isPie}
      {#if pivot === null}
        <label class="flex flex-col gap-1">
          <span class="opacity-60">Split by</span>
          <select
            class="select select-xs w-full"
            value={config.splitBy ?? ''}
            onchange={(event) => update({ splitBy: event.currentTarget.value === '' ? null : event.currentTarget.value })}
            data-testid="chart-split"
          >
            <option value="">None</option>
            {#each columns.filter((column) => column.name !== config.x && !config.y.includes(column.name)) as column (column.name)}
              <option value={column.name}>{column.name}</option>
            {/each}
          </select>
          {#if config.splitBy !== null}
            <span class="opacity-50">One series for each {config.splitBy} value.</span>
          {/if}
        </label>
      {/if}

      <div class="flex flex-col gap-1.5">
        {#if config.type !== 'scatter' && seriesCount > 1}
          <label class="flex cursor-pointer items-center gap-2">
            <input type="checkbox" class="checkbox checkbox-xs" checked={config.stacked} onchange={(event) => update({ stacked: event.currentTarget.checked })} data-testid="chart-stacked" />
            Stacked
          </label>
        {/if}
        <label class="flex cursor-pointer items-center gap-2">
          <input type="checkbox" class="checkbox checkbox-xs" checked={config.logScale} onchange={(event) => update({ logScale: event.currentTarget.checked })} data-testid="chart-log" />
          Log scale
        </label>
      </div>
    {/if}

    <div class="mt-auto flex flex-col gap-1 border-t border-(--grid-line) pt-3">
      <span class="opacity-60">Export</span>
      <div class="flex flex-wrap gap-0.5">
        <button class="btn btn-ghost btn-xs" disabled={built?.option == null} onclick={() => void copyImage()} data-testid="chart-copy">
          <i class="ph ph-copy text-sm"></i>Copy
        </button>
        <button class="btn btn-ghost btn-xs" disabled={built?.option == null} onclick={savePng} data-testid="chart-save-png">
          <i class="ph ph-file-png text-sm"></i>PNG
        </button>
        <button class="btn btn-ghost btn-xs" disabled={built?.option == null} onclick={saveSvg} data-testid="chart-save-svg">
          <i class="ph ph-file-svg text-sm"></i>SVG
        </button>
      </div>
    </div>
  </div>
</div>
