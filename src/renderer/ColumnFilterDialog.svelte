<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import type { Filter, FilterOp, QueryColumn } from '../common/types';

  type CompareOp = Exclude<FilterOp, 'is_null' | 'is_not_null'>;
  type Kind = 'none' | 'is_null' | 'is_not_null' | 'true' | 'false' | 'compare';

  let {
    column,
    filter,
    onapply,
    onclose,
  }: {
    column: QueryColumn;
    filter: Filter | null;
    onapply: (filter: Filter | null) => void;
    onclose: () => void;
  } = $props();

  const COMPARE_OPS: {op: CompareOp, label: string}[] = [
    {op: 'eq', label: '='},
    {op: 'lt', label: '<'},
    {op: 'gt', label: '>'},
    {op: 'lte', label: '<='},
    {op: 'gte', label: '>='},
  ];

  const isNumber = $derived(column.tpe === 'bigint' || column.tpe === 'double');
  const isTimestamp = $derived(column.tpe === 'timestamp');
  const isBoolean = $derived(column.tpe === 'boolean');
  const isText = $derived(column.tpe === 'varchar');
  const inputType = $derived(isTimestamp ? 'datetime-local' : isNumber ? 'number' : 'text');

  function initialKind(filter: Filter | null, isBoolean: boolean): Kind {
    if (filter === null) return 'none';
    if (filter.op === 'is_null' || filter.op === 'is_not_null') return filter.op;
    if (isBoolean) return filter.value === 'false' ? 'false' : 'true';
    return 'compare';
  }

  const initial = untrack(() => filter);

  let kind = $state<Kind>(untrack(() => initialKind(initial, isBoolean)));
  let compareOp = $state<CompareOp>(initial && initial.op !== 'is_null' && initial.op !== 'is_not_null' ? initial.op : 'eq');
  let value = $state(initial?.value ?? '');

  function normalize(value: string): string {
    return isText ? value : value.trim();
  }

  const canApply = $derived(kind !== 'compare' || isText || normalize(value) !== '');

  let dialog: HTMLDialogElement;

  onMount(() => dialog.showModal());

  function close(): void {
    dialog.close();
    onclose();
  }

  function apply(): void {
    if (!canApply) return;
    const name = column.name;
    if (kind === 'none') {
      onapply(null);
    } else if (kind === 'is_null' || kind === 'is_not_null') {
      onapply({name, op: kind, value: null});
    } else if (kind === 'true' || kind === 'false') {
      onapply({name, op: 'eq', value: kind});
    } else {
      onapply({name, op: compareOp, value: normalize(value)});
    }
    close();
  }
</script>

<dialog
  bind:this={dialog}
  class="modal"
  oncancel={(event) => {
    event.preventDefault();
    close();
  }}
>
  <form
    class="modal-box flex max-w-md flex-col gap-4"
    onsubmit={(event) => {
      event.preventDefault();
      apply();
    }}
  >
    <h3 class="flex items-center gap-2 text-lg font-semibold">
      <i class="ph ph-funnel text-xl"></i>
      <span class="min-w-0 truncate">Filter {column.name}</span>
    </h3>

    <div class="flex flex-col gap-3 text-sm">
      <label class="flex cursor-pointer items-center gap-2">
        <input type="radio" class="radio radio-sm" bind:group={kind} value="none" />
        No filter
      </label>
      <label class="flex cursor-pointer items-center gap-2">
        <input type="radio" class="radio radio-sm" bind:group={kind} value="is_null" />
        The value is NULL
      </label>
      <label class="flex cursor-pointer items-center gap-2">
        <input type="radio" class="radio radio-sm" bind:group={kind} value="is_not_null" />
        The value is NOT NULL
      </label>

      {#if isBoolean}
        <label class="flex cursor-pointer items-center gap-2">
          <input type="radio" class="radio radio-sm" bind:group={kind} value="true" />
          The value is true
        </label>
        <label class="flex cursor-pointer items-center gap-2">
          <input type="radio" class="radio radio-sm" bind:group={kind} value="false" />
          The value is false
        </label>
      {:else}
        <label class="flex cursor-pointer items-center gap-2">
          <input type="radio" class="radio radio-sm" bind:group={kind} value="compare" />
          <span class="shrink-0">The value is</span>
          <select class="select select-sm w-20 shrink-0" bind:value={compareOp} onfocus={() => (kind = 'compare')}>
            {#each COMPARE_OPS as option (option.op)}
              <option value={option.op}>{option.label}</option>
            {/each}
          </select>
          <input
            class="input input-sm min-w-0 flex-1"
            type={inputType}
            step={isTimestamp ? 1 : isNumber ? 'any' : undefined}
            {value}
            oninput={(event) => (value = event.currentTarget.value)}
            onfocus={() => (kind = 'compare')}
          />
        </label>
      {/if}
    </div>

    <div class="modal-action mt-0">
      <button type="button" class="btn btn-sm" onclick={close}>Cancel</button>
      <button type="submit" class="btn btn-sm btn-info" disabled={!canApply}>Apply</button>
    </div>
  </form>
  <div class="modal-backdrop" onclick={close}></div>
</dialog>
