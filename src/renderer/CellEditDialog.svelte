<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import type { QueryColumn } from '../common/types';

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

  function toInputValue(value: unknown): string {
    if (value === null || value === undefined) return '';
    if (value instanceof Date) return value.toISOString().slice(0, 19);
    return String(value);
  }

  const isNumber = $derived(column.tpe === 'bigint' || column.tpe === 'double');
  const isTimestamp = $derived(column.tpe === 'timestamp');
  const isBoolean = $derived(column.tpe === 'boolean');
  const isText = $derived(column.tpe === 'varchar');

  const initial = untrack(() => value);

  let isNull = $state(initial === null || initial === undefined);
  let text = $state(toInputValue(initial) || (untrack(() => column.tpe) === 'boolean' ? 'true' : ''));
  let updating = $state(false);
  let errorMessage = $state<string | null>(null);

  const canUpdate = $derived(!updating && (isNull || isText || text.trim() !== ''));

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
      await onupdate(isNull ? null : isText ? text : text.trim());
      updating = false;
      close();
    } catch (error) {
      console.error(error);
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
      {#if isBoolean}
        <select class="select select-sm w-full" bind:value={text} disabled={isNull}>
          <option value="true">true</option>
          <option value="false">false</option>
        </select>
      {:else if isText}
        <textarea
          class="textarea textarea-sm h-32 w-full font-mono"
          bind:value={text}
          disabled={isNull}
        ></textarea>
      {:else}
        <input
          class="input input-sm w-full"
          type={isTimestamp ? 'datetime-local' : 'number'}
          step={isTimestamp ? 1 : isNumber ? 'any' : undefined}
          value={text}
          oninput={(event) => (text = event.currentTarget.value)}
          disabled={isNull}
        />
      {/if}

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
