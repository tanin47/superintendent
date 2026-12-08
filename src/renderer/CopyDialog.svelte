<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { reportError } from './errorReporting';
  import type { CopySelection, QueryResult } from '../common/types';
  import SourceChip from './SourceChip.svelte';
  import { copyCells } from './databaseStore.svelte';

  let {
    result,
    database,
    selection,
    description,
    total,
    cells,
    oncopied,
    onclose,
  }: {
    result: QueryResult;
    database: string | null;
    selection: CopySelection;
    description: string;
    total: number;
    cells: number;
    oncopied: () => void;
    onclose: () => void;
  } = $props();

  const source = untrack(() => result);

  const CONFIRM_CELLS_THRESHOLD = 100;

  let running = $state(false);
  let done = $state(0);
  let errorMessage = $state<string | null>(null);
  const controller = new AbortController();

  let dialog: HTMLDialogElement;

  onMount(() => {
    dialog.showModal();
    if (untrack(() => cells) <= CONFIRM_CELLS_THRESHOLD) void start();
    return () => controller.abort();
  });

  function close(): void {
    dialog.close();
    onclose();
  }

  function cancel(): void {
    controller.abort();
    close();
  }

  async function start(): Promise<void> {
    running = true;
    try {
      await copyCells(database, source, $state.snapshot(selection), (count) => (done = count), controller.signal);
      if (controller.signal.aborted) return;
      oncopied();
      close();
    } catch (error) {
      if (controller.signal.aborted) return;
      reportError('Failed to copy the cells', error);
      errorMessage = error instanceof Error ? error.message : String(error);
    } finally {
      running = false;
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
  <div class="modal-box flex max-w-md flex-col gap-4">
    <h3 class="flex items-center gap-2 text-lg font-semibold">
      <i class="ph ph-copy text-xl"></i>
      Copy
    </h3>

    <div class="flex flex-col gap-1 rounded-box bg-base-200 px-3 py-2 text-sm">
      <div class="flex min-w-0 items-center gap-1">
        <SourceChip {database} />
        <span class="opacity-40">/</span>
        <span class="truncate">{source.name}</span>
      </div>
      <div class="text-xs opacity-70">{description}</div>
    </div>

    {#if !running && errorMessage === null}
      <p class="text-sm">Copying {cells.toLocaleString()} cells might take a while. Do you want to continue?</p>
    {/if}

    {#if running}
      <div class="flex flex-col gap-1">
        {#if done > 0}
          <progress class="progress progress-info w-full" value={done} max={Math.max(total, 1)}></progress>
          <span class="text-xs tabular-nums opacity-70">{done.toLocaleString()} / {total.toLocaleString()} rows</span>
        {:else}
          <progress class="progress progress-info w-full"></progress>
          <span class="text-xs opacity-70">Copying to the clipboard…</span>
        {/if}
      </div>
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
      {#if errorMessage === null}
        <button type="button" class="btn btn-sm" onclick={cancel}>Cancel</button>
        {#if !running}
          <button type="button" class="btn btn-sm btn-info" onclick={() => void start()}>Copy</button>
        {/if}
      {:else}
        <button type="button" class="btn btn-sm" onclick={close}>Close</button>
      {/if}
    </div>
  </div>
</dialog>
