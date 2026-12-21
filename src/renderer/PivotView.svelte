<script lang="ts">
  import ReportErrorButton from './ReportErrorButton.svelte';
  import { fitChart, type ChartConfig, type ChartValue } from '../common/chart';
  import {
    PIVOT_MAX_COLUMNS,
    PIVOT_MAX_GROUPS,
    aggregateRows,
    buildPivotChart,
    buildPivotQuery,
    buildPivotTable,
    fieldLabel,
    fitPivot,
    formatPivotValue,
    pivotCellMeasures,
    pivotCsvRows,
    pivotGridColumns,
    rowId,
    valueLabel,
    valueOf,
    type PivotConfig,
    type PivotField,
    type PivotGroups,
  } from '../common/pivot';
  import { combineStats, valueStats } from '../common/columnStats';
  import type { ColumnStats, CopySelection, Filter, QueryResult, QueryRow, StatsColumn } from '../common/types';
  import { ClipboardBuilder, selectColumns } from '../database/clipboard';
  import ChartView from './ChartView.svelte';
  import PivotSettings from './PivotSettings.svelte';
  import { savedChartConfig, savedPivotConfig, setPivotConfig } from './chartStore.svelte';
  import { canFetchChartRows, fetchPivotGroups } from './databaseStore.svelte';
  import { reportError } from './errorReporting';
  import { sourceOf, track } from './tracking';

  let {
    result,
    database,
    rows,
    complete,
    view,
    onmessage,
    ondrill,
    selectionStats = $bindable(null),
  }: {
    result: QueryResult;
    database: string | null;
    rows: QueryRow[];
    complete: boolean;
    view: 'table' | 'chart';
    onmessage: (message: string) => void;
    ondrill: (filters: Filter[]) => void;
    selectionStats?: ColumnStats | null;
  } = $props();

  const columns = $derived<StatsColumn[]>(result.columns.map((column) => ({ name: column.name, tpe: column.tpe })));
  const config = $derived(fitPivot(savedPivotConfig(database, result.name), columns));
  const query = $derived(buildPivotQuery(config, columns, PIVOT_MAX_GROUPS));
  const queryKey = $derived(JSON.stringify(query));

  function update(patch: Partial<PivotConfig>): void {
    const next = fitPivot({ ...config, ...patch }, columns);
    setPivotConfig(database, result.name, next);
    track('pivot_change', { source: sourceOf(database), rows: next.rows.length, column: next.column !== null, value: next.value.aggregate });
  }

  type Loaded = { key: string; groups: PivotGroups };

  let data = $state.raw<Loaded | null>(null);
  let loading = $state(false);
  let errorMessage = $state<string | null>(null);

  $effect(() => {
    const key = queryKey;
    const base = result;
    const current = query;
    errorMessage = null;
    loading = false;

    if (complete || !canFetchChartRows(database, base)) {
      const names = base.columns.map((column) => column.name);
      data = { key, groups: aggregateRows(rows.map((row) => row.values), names, current) };
      return;
    }

    const controller = new AbortController();
    loading = true;
    fetchPivotGroups(database, base, current, controller.signal)
      .then((groups) => {
        if (!controller.signal.aborted) data = { key, groups };
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        reportError('Failed to load the pivot', error);
        errorMessage = error instanceof Error ? error.message : String(error);
      })
      .finally(() => {
        if (!controller.signal.aborted) loading = false;
      });
    return () => controller.abort();
  });

  const groups = $derived(data !== null && data.key === queryKey ? data.groups : null);
  const table = $derived(groups === null ? null : buildPivotTable(config, query, groups.rows));
  const typeOf = (name: string): StatsColumn['tpe'] | undefined => columns.find((column) => column.name === name)?.tpe;

  const notes = $derived.by(() => {
    const list: string[] = [];
    if (groups?.truncated) list.push(`Showing the first ${PIVOT_MAX_GROUPS.toLocaleString()} groups.`);
    if (table !== null && table.hiddenColumns > 0 && config.column !== null) {
      list.push(`${config.column.column} has ${(table.columnKeys.length + table.hiddenColumns).toLocaleString()} values. Showing the first ${PIVOT_MAX_COLUMNS}.`);
    }
    return list;
  });

  const chartBase = $derived.by((): Pick<ChartConfig, 'type' | 'stacked' | 'logScale'> => {
    const saved = savedChartConfig(database, result.name);
    if (saved !== null) {
      const { type, stacked, logScale } = fitChart(saved, columns);
      return { type, stacked, logScale };
    }
    const first = config.rows[0] ?? config.column;
    return { type: first !== null && first !== undefined && typeOf(first.column) === 'timestamp' ? 'line' : 'bar', stacked: false, logScale: false };
  });

  const chart = $derived.by(() => {
    if (view !== 'chart') return null;
    const built = buildPivotChart(config, query, groups?.rows ?? [], chartBase);
    return { ...built, rows: groups === null ? null : built.rows, notes, loading, errorMessage };
  });

  const NUMBER_FORMAT = new Intl.NumberFormat(undefined, { maximumFractionDigits: 4 });

  function formatNumber(value: number | null): string {
    return value === null ? '' : NUMBER_FORMAT.format(value);
  }

  function formatKey(value: ChartValue, field: PivotField): string {
    return formatPivotValue(value, typeOf(field.column), field.bucket);
  }

  function drillFilter(field: PivotField, value: ChartValue): Filter | null {
    const tpe = typeOf(field.column);
    if (field.bucket !== null || tpe === 'timestamp') return null;
    if (value === null) return { name: field.column, op: 'is_null', value: null };
    return { name: field.column, op: 'eq', value: String(value) };
  }

  function drill(rowKey: ChartValue[], columnKey: ChartValue | undefined): void {
    const pairs: [PivotField, ChartValue][] = config.rows.map((field, index) => [field, rowKey[index]]);
    if (config.column !== null && columnKey !== undefined) pairs.push([config.column, columnKey]);
    const filters = pairs.map(([field, value]) => drillFilter(field, value));
    const skipped = pairs.filter((_, index) => filters[index] === null).map(([field]) => fieldLabel(field));
    const kept = filters.filter((filter): filter is Filter => filter !== null);
    if (kept.length === 0) {
      onmessage(`Can't filter by ${skipped.join(', ')}`);
      return;
    }
    track('pivot_drill', { source: sourceOf(database), filters: kept.length, skipped: skipped.length });
    ondrill(kept);
    if (skipped.length > 0) onmessage(`Not filtered by ${skipped.join(', ')}`);
  }

  const gridColumns = $derived(table === null || view !== 'table' ? [] : pivotGridColumns(config, table, (key) => formatKey(key, config.column!)));

  export function csvRows(): string[][] | null {
    return table === null ? null : pivotCsvRows(config, query, table, pivotGridColumns(config, table, (key) => formatKey(key, config.column!)), formatKey);
  }

  const hasRows = $derived(config.rows.length > 0);

  type Range = { start: number; end: number };
  type Selection = { rows: Range | null; cols: Range | null };
  type Anchor = { kind: 'rows'; row: number } | { kind: 'cols'; col: number } | { kind: 'cells'; row: number; col: number };

  let root = $state<HTMLDivElement>();
  let selection = $state<Selection | null>(null);
  let anchor: Anchor | null = null;

  const keyCount = $derived(config.rows.length);
  const configKey = $derived(JSON.stringify(config));

  $effect(() => {
    void configKey;
    selection = null;
    anchor = null;
  });

  function toRange(a: number, b: number): Range {
    return { start: Math.min(a, b), end: Math.max(a, b) };
  }

  function inRange(range: Range | null, value: number): boolean {
    return range === null || (range.start <= value && value <= range.end);
  }

  function isCellSelected(row: number, col: number): boolean {
    return selection !== null && inRange(selection.rows, row) && inRange(selection.cols, col);
  }

  function isRowHeaderSelected(row: number): boolean {
    return selection !== null && selection.cols === null && inRange(selection.rows, row);
  }

  function isColHeaderSelected(col: number): boolean {
    return selection !== null && selection.rows === null && inRange(selection.cols, col);
  }

  function begin(event: MouseEvent, next: Anchor | null, range: Selection): void {
    if (event.button !== 0) return;
    event.preventDefault();
    root?.focus({ preventScroll: true });
    anchor = next;
    selection = range;
  }

  function extend(row: number | null, col: number | null): void {
    if (anchor?.kind === 'rows' && row !== null) selection = { rows: toRange(anchor.row, row), cols: null };
    else if (anchor?.kind === 'cols' && col !== null) selection = { rows: null, cols: toRange(anchor.col, col) };
    else if (anchor?.kind === 'cells' && row !== null && col !== null) selection = { rows: toRange(anchor.row, row), cols: toRange(anchor.col, col) };
  }

  $effect(() => {
    if (selection === null || table === null) {
      selectionStats = null;
      return;
    }
    const current = table;
    const rowKeys = selection.rows === null ? current.rowKeys : current.rowKeys.slice(selection.rows.start, selection.rows.end + 1);
    const picked = gridColumns.filter((_, index) => inRange(selection!.cols, keyCount + index));
    const stats = rowKeys.flatMap((rowKey) => picked.map((column) => valueStats(valueOf(column.value, query, pivotCellMeasures(current, rowKey, column)))));
    selectionStats = picked.length === 0 ? null : combineStats(stats, false);
  });

  function pluralize(count: number, word: string): string {
    return `${count.toLocaleString()} ${word}${count === 1 ? '' : 's'}`;
  }

  async function copySelection(): Promise<void> {
    if (selection === null || table === null) return;
    const grid = pivotCsvRows(config, query, table, gridColumns, formatKey);
    const [header, ...body] = grid;
    const copy: CopySelection = {
      rows: selection.rows,
      cols: selection.cols,
      includeColumnNames: selection.rows === null || selection.cols === null,
      includeRowNumbers: selection.rows !== null && selection.cols === null,
    };
    const builder = new ClipboardBuilder(copy);
    builder.addHeader(selectColumns(header, copy));
    const rowsToCopy = copy.rows === null ? body : body.slice(copy.rows.start, copy.rows.end + 1);
    for (const row of rowsToCopy) builder.addRow(selectColumns(row, copy));
    await window.electron.writeClipboard(builder.build());
    const colCount = copy.cols === null ? header.length : copy.cols.end - copy.cols.start + 1;
    const description =
      copy.rows === null && copy.cols === null
        ? `all ${pluralize(body.length, 'row')}`
        : copy.cols === null
          ? pluralize(rowsToCopy.length, 'row')
          : copy.rows === null
            ? pluralize(colCount, 'column')
            : pluralize(rowsToCopy.length * colCount, 'cell');
    track('pivot_copy', { source: sourceOf(database) });
    onmessage(`Copied ${description}`);
  }

  function handleKeydown(event: KeyboardEvent): void {
    if (view !== 'table' || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'c') return;
    if (selection === null || root === undefined || !root.contains(document.activeElement)) return;
    event.preventDefault();
    copySelection().catch((error) => {
      reportError('Failed to copy the pivot', error);
      onmessage(error instanceof Error ? error.message : String(error));
    });
  }
</script>

{#snippet settings()}
  <PivotSettings {config} {columns} onchange={update} />
{/snippet}

<svelte:window onkeydown={handleKeydown} onmouseup={() => (anchor = null)} />

{#if view === 'chart' && chart !== null}
  <ChartView {result} {database} {rows} {complete} {onmessage} pivot={chart} pivotSettings={settings} />
{:else}
  <div class="flex min-h-0 flex-1 bg-(--tab-surface) outline-none" tabindex="-1" bind:this={root} data-testid="pivot-view">
    <div class="relative flex min-w-0 flex-1 flex-col">
      <div class="min-h-0 flex-1 overflow-auto">
        {#if table !== null}
          {@const headerCell = 'border-r border-b border-(--grid-line) bg-(--tab-bar) px-2 py-1.5 text-left font-semibold whitespace-pre'}
          {@const selectedHeader = 'bg-[color-mix(in_oklch,var(--color-primary)_18%,var(--tab-bar))]'}
          {@const bodyCell = 'cursor-default border-r border-b border-(--grid-line) px-2 py-1 text-left font-normal whitespace-pre select-none'}
          {@const cellState = (row: number, col: number) =>
            isCellSelected(row, col) ? 'bg-[color-mix(in_oklch,var(--color-primary)_22%,var(--tab-surface))]' : 'group-hover:bg-[color-mix(in_oklch,currentColor_6%,var(--tab-surface))]'}
          <table class="border-separate border-spacing-0 font-mono text-xs tabular-nums" data-testid="pivot-table">
            <thead class="sticky top-0 z-20">
              <tr>
                <th
                  class="sticky left-0 z-10 min-w-8 border-r border-b border-(--grid-line) bg-(--tab-bar)"
                  onmousedown={(event) => begin(event, null, { rows: null, cols: null })}
                  data-testid="pivot-select-all"
                ></th>
                {#each [...config.rows.map(fieldLabel), ...gridColumns.map((column) => column.label)] as label, col (col)}
                  <th
                    class="{headerCell} select-none {isColHeaderSelected(col) ? selectedHeader : ''}"
                    onmousedown={(event) => begin(event, { kind: 'cols', col }, { rows: null, cols: toRange(col, col) })}
                    onmouseenter={() => extend(null, col)}
                    data-testid={col < keyCount ? 'pivot-row-header' : 'pivot-value-header'}
                  >{label}</th>
                {/each}
              </tr>
            </thead>
            <tbody>
              {#each table.rowKeys as rowKey, row (rowId(rowKey))}
                <tr class="group" data-testid="pivot-body-row">
                  <th
                    class="sticky left-0 z-10 border-r border-b border-(--grid-line) px-1 py-1 text-right font-normal whitespace-pre select-none {isRowHeaderSelected(row) ? selectedHeader : 'bg-(--tab-bar)'}"
                    onmousedown={(event) => begin(event, { kind: 'rows', row }, { rows: toRange(row, row), cols: null })}
                    onmouseenter={() => extend(row, null)}
                    data-testid="pivot-row-number"
                  ><span class={isRowHeaderSelected(row) ? 'opacity-90' : 'opacity-50'}>{row + 1}</span></th>
                  {#each config.rows as field, index (field.column)}
                    <td
                      class="{bodyCell} {cellState(row, index)}"
                      onmousedown={(event) => begin(event, { kind: 'cells', row, col: index }, { rows: toRange(row, row), cols: toRange(index, index) })}
                      onmouseenter={() => extend(row, index)}
                      data-selected={isCellSelected(row, index) ? '' : undefined}
                      data-testid="pivot-row-key"
                    >
                      {#if rowKey[index] === null}<span class="italic opacity-40">NULL</span>{:else}{formatKey(rowKey[index], field)}{/if}
                    </td>
                  {/each}
                  {#each gridColumns as column, index (column.id)}
                    {@const col = keyCount + index}
                    {@const measures = pivotCellMeasures(table, rowKey, column)}
                    <td
                      class="{bodyCell} {cellState(row, col)}"
                      onmousedown={(event) => begin(event, { kind: 'cells', row, col }, { rows: toRange(row, row), cols: toRange(col, col) })}
                      onmouseenter={() => extend(row, col)}
                      ondblclick={() => (column.columnKey === undefined ? hasRows : measures !== undefined) && drill(rowKey, column.columnKey)}
                      data-selected={isCellSelected(row, col) ? '' : undefined}
                      data-testid="pivot-cell"
                    >{formatNumber(valueOf(column.value, query, measures))}</td>
                  {/each}
                </tr>
              {/each}
            </tbody>
          </table>
        {/if}
      </div>
      {#if errorMessage !== null}
        <div class="absolute inset-0 flex items-center justify-center gap-2 p-6 text-center text-xs text-error" data-testid="pivot-error">
          <i class="ph ph-warning-circle text-base"></i>{errorMessage}
          <ReportErrorButton source="Pivot" error={errorMessage} class="btn btn-ghost btn-xs h-5 min-h-5 px-1.5 text-[0.6875rem] font-normal" />
        </div>
      {:else if loading && table === null}
        <div class="absolute inset-0 flex items-center justify-center"><span class="loading loading-spinner loading-sm opacity-60"></span></div>
      {/if}
      {#if notes.length > 0 && errorMessage === null}
        <div class="flex shrink-0 flex-col gap-0.5 border-t border-(--grid-line) px-3 py-2 text-xs opacity-60" data-testid="pivot-notes">
          {#each notes as note (note)}
            <div class="flex items-start gap-1.5" data-testid="pivot-note"><i class="ph ph-info mt-px shrink-0 text-sm"></i>{note}</div>
          {/each}
        </div>
      {/if}
    </div>

    <div class="flex w-56 shrink-0 flex-col gap-3 overflow-y-auto border-l border-(--grid-line) p-3 text-xs">
      {@render settings()}
      <span class="mt-auto opacity-50">Double-click a cell to see its rows.</span>
    </div>
  </div>
{/if}
