<script lang="ts">
  import { isNumericColumn } from '../common/chart';
  import {
    AGGREGATE_LABELS,
    BUCKET_LABELS,
    PIVOT_AGGREGATES,
    PIVOT_BUCKETS,
    needsNumber,
    type PivotAggregate,
    type PivotBucket,
    type PivotConfig,
    type PivotField,
  } from '../common/pivot';
  import type { StatsColumn } from '../common/types';

  let {
    config,
    columns,
    onchange,
  }: {
    config: PivotConfig;
    columns: StatsColumn[];
    onchange: (patch: Partial<PivotConfig>) => void;
  } = $props();

  const used = $derived(new Set([...config.rows.map((field) => field.column), ...(config.column ? [config.column.column] : [])]));
  const freeColumns = $derived(columns.filter((column) => !used.has(column.name)));

  function typeOf(name: string | null): StatsColumn['tpe'] | undefined {
    return columns.find((column) => column.name === name)?.tpe;
  }

  function newField(name: string): PivotField {
    return { column: name, bucket: typeOf(name) === 'timestamp' ? 'month' : null };
  }

  function columnsFor(aggregate: PivotAggregate): StatsColumn[] {
    return aggregate === 'count' ? [] : columns.filter((column) => !needsNumber(aggregate) || isNumericColumn(column.tpe));
  }

  function setAggregate(aggregate: PivotAggregate): void {
    if (aggregate === 'count') {
      onchange({ value: { aggregate, column: null } });
      return;
    }
    const choices = columnsFor(aggregate);
    const column = choices.some((choice) => choice.name === config.value.column) ? config.value.column : (choices[0]?.name ?? null);
    if (column !== null) onchange({ value: { aggregate, column } });
  }
</script>

{#snippet bucketSelect(field: PivotField, onbucket: (bucket: PivotBucket) => void, testid: string)}
  {#if typeOf(field.column) === 'timestamp'}
    <select
      class="select select-ghost select-xs h-5 min-h-5 w-auto shrink-0 pr-7 pl-1 opacity-70"
      value={field.bucket ?? 'day'}
      onchange={(event) => onbucket(event.currentTarget.value as PivotBucket)}
      data-testid={testid}
    >
      {#each PIVOT_BUCKETS as bucket (bucket)}
        <option value={bucket}>{BUCKET_LABELS[bucket]}</option>
      {/each}
    </select>
  {/if}
{/snippet}

<div class="flex flex-col gap-3" data-testid="pivot-settings">
  <div class="flex flex-col gap-1">
    <span class="opacity-60">Rows</span>
    {#each config.rows as field, index (field.column)}
      <div class="flex items-center gap-1 rounded bg-base-content/5 py-0.5 pr-0.5 pl-2" data-testid="pivot-row">
        <span class="min-w-0 flex-1 truncate" title={field.column}>{field.column}</span>
        <button class="btn btn-ghost btn-xs btn-square h-5 min-h-5 w-5" onclick={() => onchange({ rows: config.rows.filter((_, i) => i !== index) })} data-testid="pivot-row-remove">
          <i class="ph ph-x text-xs"></i>
        </button>
      </div>
    {/each}
    {#if freeColumns.length > 0}
      <select
        class="select select-xs select-ghost w-full opacity-70"
        value=""
        onchange={(event) => {
          onchange({ rows: [...config.rows, { column: event.currentTarget.value, bucket: null }] });
          event.currentTarget.value = '';
        }}
        data-testid="pivot-row-add"
      >
        <option value="" disabled>Add a row</option>
        {#each freeColumns as column (column.name)}
          <option value={column.name}>{column.name}</option>
        {/each}
      </select>
    {/if}
  </div>

  <div class="flex flex-col gap-1">
    <span class="opacity-60">Columns</span>
    <div class="flex items-center gap-1">
      <select
        class="select select-xs min-w-0 flex-1"
        value={config.column?.column ?? ''}
        onchange={(event) => onchange({ column: event.currentTarget.value === '' ? null : newField(event.currentTarget.value) })}
        data-testid="pivot-column"
      >
        <option value="">None</option>
        {#if config.column !== null}
          <option value={config.column.column}>{config.column.column}</option>
        {/if}
        {#each freeColumns as column (column.name)}
          <option value={column.name}>{column.name}</option>
        {/each}
      </select>
      {#if config.column !== null}
        {@render bucketSelect(config.column, (bucket) => onchange({ column: { ...config.column!, bucket } }), 'pivot-column-bucket')}
      {/if}
    </div>
    {#if config.column !== null}
      <span class="opacity-50">One column for each {config.column.column} value.</span>
    {/if}
  </div>

  <div class="flex flex-col gap-1">
    <span class="opacity-60">Value</span>
    <select
      class="select select-xs w-full"
      value={config.value.aggregate}
      onchange={(event) => setAggregate(event.currentTarget.value as PivotAggregate)}
      data-testid="pivot-value-aggregate"
    >
      {#each PIVOT_AGGREGATES as aggregate (aggregate)}
        <option value={aggregate} disabled={aggregate !== 'count' && columnsFor(aggregate).length === 0}>{AGGREGATE_LABELS[aggregate]}</option>
      {/each}
    </select>
    {#if config.value.column !== null}
      <div class="flex items-center gap-1">
        <span class="shrink-0 opacity-50">of</span>
        <select
          class="select select-xs min-w-0 flex-1"
          value={config.value.column}
          onchange={(event) => onchange({ value: { ...config.value, column: event.currentTarget.value } })}
          data-testid="pivot-value-column"
        >
          {#each columnsFor(config.value.aggregate) as column (column.name)}
            <option value={column.name}>{column.name}</option>
          {/each}
        </select>
      </div>
    {/if}
  </div>
</div>
