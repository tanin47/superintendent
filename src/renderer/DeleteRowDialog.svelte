<script lang="ts">
  import { onMount } from 'svelte';
  import { reportError } from './errorReporting';

  let {
    rowNumber,
    table,
    database,
    ondelete,
    onclose,
  }: {
    rowNumber: number;
    table: string;
    database: string | null;
    ondelete: () => Promise<void>;
    onclose: () => void;
  } = $props();

  let deleting = $state(false);
  let errorMessage = $state<string | null>(null);

  let dialog: HTMLDialogElement;

  onMount(() => dialog.showModal());

  function close(): void {
    if (deleting) return;
    dialog.close();
    onclose();
  }

  async function remove(): Promise<void> {
    if (deleting) return;
    deleting = true;
    errorMessage = null;
    try {
      await ondelete();
      deleting = false;
      close();
    } catch (error) {
      reportError('Failed to delete a row', error);
      errorMessage = error instanceof Error ? error.message : String(error);
      deleting = false;
    }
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
    class="modal-box flex max-w-lg flex-col gap-4"
    onsubmit={(event) => {
      event.preventDefault();
      void remove();
    }}
  >
    <h3 class="flex items-center gap-2 text-lg font-semibold">
      <i class="ph ph-trash text-xl text-error"></i>
      <span class="min-w-0 truncate">Delete row {rowNumber.toLocaleString()}</span>
    </h3>

    <p class="text-sm">
      {#if database === null}
        This deletes row {rowNumber.toLocaleString()} from <span class="font-mono">{table}</span>. The project file keeps it until you save it.
      {:else}
        This deletes row {rowNumber.toLocaleString()} from <span class="font-mono">{table}</span> on {database} right away. It can't be undone.
      {/if}
    </p>

    {#if errorMessage}
      <textarea
        class="textarea textarea-xs h-24 w-full resize-none overflow-auto whitespace-pre font-mono text-error"
        wrap="off"
        readonly
        value={errorMessage}
      ></textarea>
    {/if}

    <div class="modal-action mt-0">
      <button type="button" class="btn btn-sm" onclick={close} disabled={deleting}>Cancel</button>
      <button type="submit" class="btn btn-sm btn-error" disabled={deleting}>
        {#if deleting}
          <span class="loading loading-spinner loading-xs"></span>
        {/if}
        Delete
      </button>
    </div>
  </form>
  <div class="modal-backdrop" onclick={close}></div>
</dialog>
