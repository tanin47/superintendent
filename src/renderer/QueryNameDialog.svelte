<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { isQueryNameTaken } from './databaseStore.svelte';

  let {
    database,
    name,
    onrun,
    onclose,
  }: {
    database: string | null;
    name: string;
    onrun: (name: string | null) => void;
    onclose: () => void;
  } = $props();

  let newName = $state(untrack(() => name));
  let errorMessage = $state<string | null>(null);

  let dialog: HTMLDialogElement;
  let input: HTMLInputElement;

  onMount(() => {
    dialog.showModal();
    input.select();
  });

  function close(): void {
    dialog.close();
    onclose();
  }

  function run(): void {
    const trimmed = newName.trim();
    if (trimmed !== '' && isQueryNameTaken(database, trimmed)) {
      errorMessage = `"${trimmed}" is already taken. Choose another name.`;
      return;
    }
    dialog.close();
    onrun(trimmed === '' ? null : trimmed);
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
      run();
    }}
  >
    <h3 class="flex items-center gap-2 text-lg font-semibold">
      <i class="ph ph-tag text-xl"></i>
      <span>Name this {database === null ? 'query table' : 'query'}</span>
    </h3>

    <div class="flex flex-col gap-1.5">
      <input bind:this={input} class="input input-sm w-full" placeholder={database === null ? 'Query table name' : 'Query name'} bind:value={newName} oninput={() => (errorMessage = null)} />
      <p class="text-xs opacity-60">Leave it empty to use a random bird name.</p>
      {#if errorMessage}
        <p class="text-xs text-error">{errorMessage}</p>
      {/if}
    </div>

    <div class="modal-action mt-0">
      <button type="button" class="btn btn-sm" onclick={close}>Cancel</button>
      <button type="submit" class="btn btn-sm btn-info">Run</button>
    </div>
  </form>
  <div class="modal-backdrop" onclick={close}></div>
</dialog>
