<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { reportError } from './errorReporting';

  let {
    label,
    name,
    onrename,
    onclose,
  }: {
    label: string;
    name: string;
    onrename: (newName: string) => Promise<void>;
    onclose: () => void;
  } = $props();

  const originalName = untrack(() => name);

  let newName = $state(originalName);
  let renaming = $state(false);
  let errorMessage = $state<string | null>(null);

  const canRename = $derived(!renaming && newName.trim() !== '' && newName.trim() !== originalName);

  let dialog: HTMLDialogElement;
  let input: HTMLInputElement;

  onMount(() => {
    dialog.showModal();
    input.select();
  });

  function close(): void {
    if (renaming) return;
    dialog.close();
    onclose();
  }

  async function rename(): Promise<void> {
    if (!canRename) return;
    renaming = true;
    errorMessage = null;
    try {
      await onrename(newName.trim());
      renaming = false;
      close();
    } catch (error) {
      reportError('Failed to rename', error);
      errorMessage = error instanceof Error ? error.message : String(error);
      renaming = false;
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
    class="modal-box flex max-w-md flex-col gap-4"
    onsubmit={(event) => {
      event.preventDefault();
      void rename();
    }}
  >
    <h3 class="flex items-center gap-2 text-lg font-semibold">
      <i class="ph ph-pencil-simple text-xl"></i>
      <span class="min-w-0 truncate">Rename {label}</span>
    </h3>

    <input bind:this={input} class="input input-sm w-full" bind:value={newName} disabled={renaming} />

    {#if errorMessage}
      <textarea
        class="textarea textarea-xs h-24 w-full resize-none overflow-auto whitespace-pre font-mono text-error"
        wrap="off"
        readonly
        value={errorMessage}
      ></textarea>
    {/if}

    <div class="modal-action mt-0">
      <button type="button" class="btn btn-sm" onclick={close} disabled={renaming}>Cancel</button>
      <button type="submit" class="btn btn-sm btn-info" disabled={!canRename}>
        {#if renaming}
          <span class="loading loading-spinner loading-xs"></span>
        {/if}
        Rename
      </button>
    </div>
  </form>
  <div class="modal-backdrop" onclick={close}></div>
</dialog>
