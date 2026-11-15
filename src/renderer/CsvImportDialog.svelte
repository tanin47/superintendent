<script lang="ts">
  import { onMount, untrack } from 'svelte';

  type Status = 'Not imported' | 'In progress' | 'Imported' | 'Failed';
  type Entry = { file: File; status: Status; error: string | null; replacing: string | null };

  let {
    files,
    existingTables,
    onimported,
    onclose,
  }: {
    files: File[];
    existingTables: string[];
    onimported: (tableName: string) => void;
    onclose: () => void;
  } = $props();

  const MIN_IN_PROGRESS_MS = 300;

  const DELIMITERS = [
    { label: 'Comma (,)', value: ',' },
    { label: 'Tab', value: '\t' },
    { label: 'Pipe (|)', value: '|' },
    { label: 'Semicolon (;)', value: ';' },
    { label: 'Colon (:)', value: ':' },
    { label: 'Tilde (~)', value: '~' },
  ];

  let entries = $state<Entry[]>(untrack(() => files).map((file) => ({ file, status: 'Not imported', error: null, replacing: null })));
  let withHeader = $state(true);
  let autoDetectTypes = $state(true);
  let delimiter = $state(',');
  let importing = $state(false);
  let imported = $state(false);

  let dialog: HTMLDialogElement;

  const remaining = $derived(entries.filter((entry) => entry.status === 'Not imported' || entry.status === 'Failed'));

  onMount(() => dialog.showModal());

  function tableNameFor(entry: Entry, taken: Set<string>): string {
    if (entry.replacing) return entry.replacing;
    const base = entry.file.name.replace(/\.csv$/i, '');
    if (!taken.has(base)) return base;
    let suffix = 2;
    while (taken.has(`${base}_${suffix}`)) suffix++;
    return `${base}_${suffix}`;
  }

  async function importFiles(): Promise<void> {
    importing = true;
    const taken = new Set(existingTables);
    for (const entry of remaining) {
      entry.status = 'In progress';
      entry.error = null;
      const tableName = tableNameFor(entry, taken);
      const minimumDuration = new Promise((resolve) => setTimeout(resolve, MIN_IN_PROGRESS_MS));
      try {
        await window.electron.importCsv({
          path: window.electron.getPathForFile(entry.file),
          tableName,
          withHeader,
          autoDetectTypes,
          delimiter,
          replace: entry.replacing !== null,
        });
        taken.add(tableName);
        await minimumDuration;
        entry.status = 'Imported';
        onimported(tableName);
      } catch (error) {
        await minimumDuration;
        entry.status = 'Failed';
        entry.error = error instanceof Error ? error.message : String(error);
      }
    }
    importing = false;
    imported = true;
  }

  function close(): void {
    if (importing) return;
    dialog.close();
    onclose();
  }

  const STATUS_CLASSES: Record<Status, string> = {
    'Not imported': 'badge-ghost',
    'In progress': 'badge-info',
    Imported: 'badge-success',
    Failed: 'badge-error',
  };
</script>

<dialog
  bind:this={dialog}
  class="modal"
  oncancel={(event) => {
    event.preventDefault();
    close();
  }}
>
  <div class="modal-box flex max-w-2xl flex-col gap-4">
    <h3 class="text-lg font-semibold">Import CSV files</h3>

    <ul class="flex max-h-48 flex-col gap-1 overflow-auto rounded-box bg-base-200 p-2">
      {#each entries as entry (entry)}
        <li class="flex flex-col gap-1 px-1 py-0.5 text-sm">
          <div class="flex items-center gap-2">
            <i class="ph ph-file-csv shrink-0 text-base text-success"></i>
            <input class="input input-xs min-w-0 flex-1" readonly value={entry.file.name} />
            <select
              class="select select-xs w-48 shrink-0"
              bind:value={entry.replacing}
              disabled={importing || entry.status === 'Imported'}
            >
              <option value={null}>New CSV</option>
              {#each existingTables as table (table)}
                <option value={table}>Replacing {table}.csv</option>
              {/each}
            </select>
            <span class="badge badge-sm shrink-0 gap-1 {STATUS_CLASSES[entry.status]}">
              {#if entry.status === 'In progress'}
                <span class="loading loading-spinner loading-xs"></span>
              {/if}
              {entry.status}
            </span>
          </div>
          {#if entry.error}
            <textarea
              class="textarea textarea-xs ml-6 h-24 w-auto resize-none overflow-auto whitespace-pre font-mono text-error"
              wrap="off"
              readonly
              value={entry.error}
            ></textarea>
          {/if}
        </li>
      {/each}
    </ul>

    <fieldset class="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-3 text-sm" disabled={importing}>
      <span class="opacity-70">Header</span>
      <div class="flex gap-4">
        <label class="flex cursor-pointer items-center gap-2">
          <input type="radio" class="radio radio-sm" bind:group={withHeader} value={true} />
          With header
        </label>
        <label class="flex cursor-pointer items-center gap-2">
          <input type="radio" class="radio radio-sm" bind:group={withHeader} value={false} />
          Without header
        </label>
      </div>

      <span class="opacity-70">Column type</span>
      <div class="flex gap-4">
        <label class="flex cursor-pointer items-center gap-2">
          <input type="radio" class="radio radio-sm" bind:group={autoDetectTypes} value={true} />
          Auto-detect
        </label>
        <label class="flex cursor-pointer items-center gap-2">
          <input type="radio" class="radio radio-sm" bind:group={autoDetectTypes} value={false} />
          Everything as text
        </label>
      </div>

      <span class="opacity-70">Delimiter</span>
      <select class="select select-sm w-48" bind:value={delimiter}>
        {#each DELIMITERS as option (option.value)}
          <option value={option.value}>{option.label}</option>
        {/each}
      </select>
    </fieldset>

    <div class="modal-action mt-0">
      {#if imported && remaining.length === 0}
        <button class="btn btn-sm btn-info" onclick={close}>Close</button>
      {:else}
        <button class="btn btn-sm" onclick={close} disabled={importing}>{imported ? 'Close' : 'Cancel'}</button>
        <button class="btn btn-sm btn-info" onclick={importFiles} disabled={importing}>
          Import
        </button>
      {/if}
    </div>
  </div>
</dialog>
