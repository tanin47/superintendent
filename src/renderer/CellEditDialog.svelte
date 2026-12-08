<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { reportError } from './errorReporting';
  import type { QueryColumn } from '../common/types';
  import CellInput, { initialInputText, isInputValid, toInputValue } from './CellInput.svelte';

  let {
    column,
    value,
    onupdate,
    onclose,
  }: {
    column: QueryColumn;
    value: unknown;
    onupdate: (value: string | null) => Promise<void>;
    onclose: () => void;
  } = $props();

  function toInputText(value: unknown): string {
    if (value === null || value === undefined) return '';
    if (value instanceof Date) return value.toISOString().slice(0, 19);
    return String(value);
  }

  const initial = untrack(() => value);

  let isNull = $state(initial === null || initial === undefined);
  let text = $state(toInputText(initial) || initialInputText(untrack(() => column)));
  let updating = $state(false);
  let errorMessage = $state<string | null>(null);

  const canUpdate = $derived(!updating && (isNull || isInputValid(column, text)));

  let dialog: HTMLDialogElement;

  onMount(() => dialog.showModal());

  function close(): void {
    if (updating) return;
    dialog.close();
    onclose();
  }

  async function update(): Promise<void> {
    if (!canUpdate) return;
    updating = true;
    errorMessage = null;
    try {
      await onupdate(isNull ? null : toInputValue(column, text));
      updating = false;
      close();
    } catch (error) {
      reportError('Failed to update a cell', error);
      errorMessage = error instanceof Error ? error.message : String(error);
      updating = false;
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
      void update();
    }}
  >
    <h3 class="flex items-center gap-2 text-lg font-semibold">
      <i class="ph ph-pencil-simple text-xl"></i>
      <span class="min-w-0 truncate">Edit {column.name}</span>
    </h3>

    <fieldset class="flex flex-col gap-3 text-sm" disabled={updating}>
      <CellInput {column} bind:text disabled={isNull} />

      <label class="flex cursor-pointer items-center gap-2">
        <input type="checkbox" class="checkbox checkbox-sm" bind:checked={isNull} />
        NULL
      </label>
    </fieldset>

    {#if errorMessage}
      <textarea
        class="textarea textarea-xs h-24 w-full resize-none overflow-auto whitespace-pre font-mono text-error"
        wrap="off"
        readonly
        value={errorMessage}
      ></textarea>
    {/if}

    <div class="modal-action mt-0">
      <button type="button" class="btn btn-sm" onclick={close} disabled={updating}>Cancel</button>
      <button type="submit" class="btn btn-sm btn-info" disabled={!canUpdate}>
        {#if updating}
          <span class="loading loading-spinner loading-xs"></span>
        {/if}
        Update
      </button>
    </div>
  </form>
  <div class="modal-backdrop" onclick={close}></div>
</dialog>
