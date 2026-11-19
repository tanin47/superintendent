<script lang="ts">
  import { onMount } from 'svelte';

  let {
    name,
    message,
    onsave,
    ondiscard,
    onclose,
  }: {
    name: string;
    message: string;
    onsave: () => void;
    ondiscard: () => void;
    onclose: () => void;
  } = $props();

  let dialog: HTMLDialogElement;

  onMount(() => dialog.showModal());

  function choose(action: () => void): void {
    dialog.close();
    action();
  }
</script>

<dialog
  bind:this={dialog}
  class="modal"
  oncancel={(event) => {
    event.preventDefault();
    choose(onclose);
  }}
>
  <div class="modal-box flex max-w-md flex-col gap-4">
    <h3 class="flex items-center gap-2 text-lg font-semibold">
      <i class="ph ph-warning-circle text-xl"></i>
      <span class="min-w-0 truncate">Save changes to {name}?</span>
    </h3>
    <p class="text-sm opacity-80">{message}</p>
    <div class="modal-action mt-0">
      <button type="button" class="btn btn-sm" onclick={() => choose(onclose)}>Cancel</button>
      <button type="button" class="btn btn-sm" onclick={() => choose(ondiscard)}>Don't save</button>
      <button type="button" class="btn btn-sm btn-info" onclick={() => choose(onsave)}>Save</button>
    </div>
  </div>
  <div class="modal-backdrop" onclick={() => choose(onclose)}></div>
</dialog>
