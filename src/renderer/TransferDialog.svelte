<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { reportError } from './errorReporting';
  import type { QueryResult } from '../common/types';
  import { CSV_DELIMITERS } from '../common/csv';
  import SourceChip from './SourceChip.svelte';
  import { chooseCsvPath, downloadToWorkspace, exportCsv } from './databaseStore.svelte';
  import { sourceOf, track } from './tracking';
  import { queries } from './queryStore.svelte';
  import { csvTables } from './tableStore.svelte';
  import { bottomTabs } from './tabStore.svelte';
  import { preferredDelimiter, rememberDelimiter } from './preferencesStore.svelte';

  let {
    mode,
    result,
    database,
    pivotRows = null,
    onclose,
  }: {
    mode: 'export' | 'download';
    result: QueryResult;
    database: string | null;
    pivotRows?: string[][] | null;
    onclose: () => void;
  } = $props();

  const source = untrack(() => result);
  const pivot = untrack(() => pivotRows);

  const previous = csvTables.find((table) => table.origin?.database === database && table.origin?.name === source.name);

  function uniqueTableName(base: string): string {
    const taken = (candidate: string) =>
      csvTables.some((table) => table.name === candidate) || queries.some((query) => query.name === candidate);
    if (!taken(base)) return base;
    let suffix = 2;
    while (taken(`${base}_${suffix}`)) suffix++;
    return `${base}_${suffix}`;
  }

  let target = $state<'new' | 'replace'>(previous ? 'replace' : 'new');
  let newName = $state(uniqueTableName(source.name));
  let replaceName = $state(previous?.name ?? csvTables[0]?.name ?? '');
  let delimiter = $state(preferredDelimiter('exportDelimiter'));
  let running = $state(false);
  let done = $state(0);
  let savedPath = $state<string | null>(null);
  let savedRows = $state(0);
  let choosingPath = $state(false);
  let errorMessage = $state<string | null>(null);
  let controller: AbortController | null = null;

  const name = $derived(target === 'new' ? newName.trim() : replaceName);
  const takenByQuery = $derived(target === 'new' && queries.some((query) => query.name === name));
  const takenByTable = $derived(target === 'new' && csvTables.some((table) => table.name === name));
  const canStart = $derived(
    !running && !choosingPath && savedPath === null && (mode === 'export' || (name !== '' && !takenByQuery && !takenByTable)),
  );

  let dialog: HTMLDialogElement;

  onMount(() => dialog.showModal());

  function pluralize(count: number, word: string): string {
    return `${count.toLocaleString()} ${word}${count === 1 ? '' : 's'}`;
  }

  function describeView(): string {
    const parts = [];
    if (source.filters.length > 0) parts.push(pluralize(source.filters.length, 'filter'));
    if (source.sorts.length > 0) parts.push(pluralize(source.sorts.length, 'sort'));
    return parts.length === 0 ? 'No filters or sorts' : `${parts.join(', ')} applied`;
  }

  function close(): void {
    if (running) return;
    dialog.close();
    onclose();
  }

  function cancel(): void {
    if (running) {
      controller?.abort();
    } else {
      close();
    }
  }

  async function pickExportPath(): Promise<string | null> {
    choosingPath = true;
    try {
      return await chooseCsvPath(source);
    } finally {
      choosingPath = false;
    }
  }

  async function start(): Promise<void> {
    if (!canStart) return;
    errorMessage = null;
    let exportPath: string | null = null;
    if (mode === 'export') {
      try {
        exportPath = await pickExportPath();
      } catch (error) {
        reportError('Failed to pick the export path', error);
        errorMessage = error instanceof Error ? error.message : String(error);
        return;
      }
      if (exportPath === null) return;
    }
    running = true;
    done = 0;
    controller = new AbortController();
    const signal = controller.signal;
    try {
      if (mode === 'export' && pivot !== null) {
        rememberDelimiter('exportDelimiter', delimiter);
        await window.electron.writeCsv(exportPath!, pivot, delimiter);
        track('export_pivot_csv', { source: sourceOf(database), rows: pivot.length - 1 });
        savedRows = pivot.length - 1;
        savedPath = exportPath;
      } else if (mode === 'export') {
        rememberDelimiter('exportDelimiter', delimiter);
        const exported = await exportCsv(database, source, exportPath!, delimiter, (count) => (done = count), signal);
        track('export_csv', { source: sourceOf(database), rows: exported.rows });
        savedRows = exported.rows;
        savedPath = exported.path;
      } else {
        const downloaded = await downloadToWorkspace(database!, source, name, target === 'replace', (count) => (done = count), signal);
        bottomTabs.open('result', downloaded.name, downloaded);
        running = false;
        close();
      }
    } catch (error) {
      reportError('Failed to transfer the rows', error);
      errorMessage = signal.aborted ? null : error instanceof Error ? error.message : String(error);
      done = 0;
    } finally {
      running = false;
      controller = null;
    }
  }
</script>

<dialog
  bind:this={dialog}
  class="modal"
  oncancel={(event) => {
    event.preventDefault();
    cancel();
  }}
>
  <form
    class="modal-box flex max-w-md flex-col gap-4"
    onsubmit={(event) => {
      event.preventDefault();
      void start();
    }}
  >
    <h3 class="flex items-center gap-2 text-lg font-semibold">
      {#if mode === 'export'}
        <i class="ph ph-file-csv text-xl"></i>
        Export CSV
      {:else}
        <i class="ph ph-cloud-arrow-down text-xl"></i>
        Download to Workspace
      {/if}
    </h3>

    <div class="flex flex-col gap-1 rounded-box bg-base-200 px-3 py-2 text-sm">
      <div class="flex min-w-0 items-center gap-1">
        <SourceChip {database} />
        <span class="opacity-40">/</span>
        <span class="truncate">{source.name}</span>
      </div>
      <div class="text-xs opacity-70">
        {#if pivot !== null}Pivot table · {pluralize(pivot.length - 1, 'row')}{:else}{pluralize(source.count, 'row')} · {describeView()}{/if}
      </div>
    </div>

    {#if mode === 'export'}
      <label class="flex flex-col gap-1 text-xs">
        <span class="opacity-70">Delimiter</span>
        <select class="select select-sm w-full" bind:value={delimiter} disabled={running || savedPath !== null}>
          {#each CSV_DELIMITERS as option (option.value)}
            <option value={option.value}>{option.label}</option>
          {/each}
        </select>
      </label>
    {/if}

    {#if mode === 'download'}
      <label class="flex flex-col gap-1 text-xs">
        <span class="opacity-70">Download as</span>
        <select class="select select-sm w-full" bind:value={target} disabled={running}>
          <option value="new">A new table</option>
          <option value="replace" disabled={csvTables.length === 0}>Replace an existing table</option>
        </select>
      </label>
      {#if target === 'new'}
        <label class="flex flex-col gap-1 text-xs">
          <span class="opacity-70">Workspace table name</span>
          <input class="input input-sm w-full" bind:value={newName} disabled={running} />
        </label>
        {#if takenByQuery}
          <p class="-mt-2 text-xs text-error">A Workspace query is already named "{name}".</p>
        {:else if takenByTable}
          <p class="-mt-2 text-xs text-error">A Workspace table is already named "{name}". Choose a new name or replace it.</p>
        {/if}
      {:else}
        <label class="flex flex-col gap-1 text-xs">
          <span class="opacity-70">Workspace table to replace</span>
          <select class="select select-sm w-full" bind:value={replaceName} disabled={running}>
            {#each csvTables as table (table.name)}
              <option value={table.name}>{table.name}</option>
            {/each}
          </select>
        </label>
        <p class="-mt-2 text-xs text-warning">All rows in "{name}" will be replaced.</p>
      {/if}
    {/if}

    {#if running && pivot === null}
      <div class="flex flex-col gap-1">
        <progress class="progress progress-info w-full" value={done} max={Math.max(source.count, 1)}></progress>
        <span class="text-xs tabular-nums opacity-70">{done.toLocaleString()} / {pluralize(source.count, 'row')}</span>
      </div>
    {/if}

    {#if savedPath}
      <p class="flex items-center gap-2 text-sm">
        <i class="ph ph-check-circle text-base text-success"></i>
        <span class="min-w-0 truncate" title={savedPath}>
          Saved {pluralize(savedRows, 'row')} to <span class="font-mono text-xs">{savedPath}</span>
        </span>
      </p>
    {/if}

    {#if errorMessage}
      <textarea
        class="textarea textarea-xs h-24 w-full resize-none overflow-auto whitespace-pre font-mono text-error"
        wrap="off"
        readonly
        value={errorMessage}
      ></textarea>
    {/if}

    <div class="modal-action mt-0">
      {#if savedPath}
        {@const path = savedPath}
        <button type="button" class="btn btn-sm" onclick={() => void window.electron.showItemInFolder(path)}>
          <i class="ph ph-folder-open text-base"></i>Show in Folder
        </button>
        <button type="button" class="btn btn-sm btn-info" onclick={close}>Close</button>
      {:else}
        <button type="button" class="btn btn-sm" onclick={cancel}>Cancel</button>
        <button type="submit" class="btn btn-sm btn-info" disabled={!canStart}>
          {#if running || choosingPath}
            <span class="loading loading-spinner loading-xs"></span>
          {/if}
          {mode === 'export' ? 'Export…' : 'Download'}
        </button>
      {/if}
    </div>
  </form>
  <div class="modal-backdrop" onclick={close}></div>
</dialog>
