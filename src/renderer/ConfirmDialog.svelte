<script lang="ts">
  import { onMount } from 'svelte';

  let {
    title,
    message,
    confirmLabel,
    onconfirm,
    onclose,
  }: {
    title: string;
    message: string;
    confirmLabel: string;
    onconfirm: () => void;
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
      <span class="min-w-0 truncate">{title}</span>
    </h3>
    <p class="text-sm opacity-80">{message}</p>
    <div class="modal-action mt-0">
      <button type="button" class="btn btn-sm" onclick={() => choose(onclose)}>Cancel</button>
      <button type="button" class="btn btn-sm btn-soft btn-error" onclick={() => choose(onconfirm)}>{confirmLabel}</button>
    </div>
  </div>
  <div class="modal-backdrop" onclick={() => choose(onclose)}></div>
</dialog>
