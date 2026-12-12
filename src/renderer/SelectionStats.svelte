<script lang="ts">
  import type { ColumnStats, QueryResult, QueryRow, StatsColumn } from '../common/types';
  import { combineStats, isNumericType, valueStats } from '../common/columnStats';
  import { aggregateColumns } from './databaseStore.svelte';
  import type { TabSelection } from './tabStore.svelte';

  let {
    result,
    rows,
    database,
    selection,
    complete,
    computed,
    oncopy,
  }: {
    result: QueryResult;
    rows: QueryRow[];
    database: string | null;
    selection: TabSelection | null;
    complete: boolean;
    computed?: ColumnStats | null;
    oncopy: (message: string) => void;
  } = $props();

  const DEBOUNCE_MS = 150;

  let stats = $state<ColumnStats | null>(null);
  let loading = $state(false);
  let errorMessage = $state<string | null>(null);

  const selectedColumns = $derived.by(() => {
    if (selection === null) return [];
    const range = selection.selectedColRange;
    return result.columns
      .map((column, index) => ({ column, index }))
      .filter(({ column, index }) => isNumericType(column.tpe) && (range === null || (index >= range.start && index <= range.end)));
  });

  $effect(() => {
    stats = null;
    loading = false;
    errorMessage = null;
    if (computed !== undefined) {
      stats = computed;
      return;
    }
    if (selection === null || selectedColumns.length === 0) return;

    const integer = selectedColumns.every(({ column }) => column.tpe === 'bigint');
    const rowRange = selection.selectedRowRange;
    const loadedRows = rows;
    if (rowRange !== null || complete) {
      const selectedRows = rowRange === null ? loadedRows : loadedRows.slice(rowRange.start, rowRange.end + 1);
      stats = combineStats(selectedColumns.flatMap(({ index }) => selectedRows.map((row) => valueStats(row.values[index]))), integer);
      return;
    }

    const filters = $state.snapshot(result.filters);
    const columns: StatsColumn[] = selectedColumns.map(({ column }) => ({ name: column.name, tpe: column.tpe }));
    const controller = new AbortController();
    const timer = setTimeout(() => {
      loading = true;
      aggregateColumns(database, result, filters, columns, controller.signal)
        .then((perColumn) => {
          if (!controller.signal.aborted) stats = combineStats(perColumn, integer);
        })
        .catch((error) => {
          if (!controller.signal.aborted) errorMessage = error instanceof Error ? error.message : String(error);
        })
        .finally(() => {
          if (!controller.signal.aborted) loading = false;
        });
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  });

  async function copy(label: string, value: string | null): Promise<void> {
    if (value === null) return;
    await navigator.clipboard.writeText(value);
    oncopy(`Copied the ${label}`);
  }
</script>

{#if loading}
  <span class="flex items-center gap-1 text-xs opacity-70" data-testid="selection-stats-loading">
    <span class="loading loading-spinner loading-xs"></span>
    Calculating…
  </span>
{:else if errorMessage !== null}
  <span class="tooltip tooltip-bottom z-60 flex items-center gap-1 text-xs opacity-70" data-tip={errorMessage} data-testid="selection-stats-error">
    <i class="ph ph-warning text-sm"></i>
    Can't calculate the sum
  </span>
{:else if stats !== null && stats.sum !== null}
  <span class="min-w-0 truncate text-xs tabular-nums" data-testid="selection-stats">
    {#each [{ label: 'sum', title: 'Sum', value: stats.sum }, { label: 'min', title: 'Min', value: stats.min }, { label: 'max', title: 'Max', value: stats.max }] as stat, index (stat.label)}
      <button
        class="cursor-pointer rounded px-1 hover:bg-base-content/10 {index > 0 ? 'ml-1' : ''}"
        onclick={() => void copy(stat.label, stat.value)}
        data-testid="selection-{stat.label}-copy"
      >
        <span class="opacity-50">{stat.title}</span> <span class="opacity-80" data-testid="selection-{stat.label}">{stat.value}</span>
      </button>
    {/each}
  </span>
{/if}
