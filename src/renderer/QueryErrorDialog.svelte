<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import ReportErrorButton from './ReportErrorButton.svelte';

  let { source, error, onclose }: { source: string; error: string; onclose: () => void } = $props();

  const COPIED_DURATION_MS = 1500;

  let dialog: HTMLDialogElement;
  let copied = $state(false);
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;

  onMount(() => dialog.showModal());

  onDestroy(() => clearTimeout(copiedTimer));

  async function copy(): Promise<void> {
    await navigator.clipboard.writeText(error);
    copied = true;
    clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => (copied = false), COPIED_DURATION_MS);
  }

  function close(): void {
    dialog.close();
    onclose();
  }
</script>

<dialog
  bind:this={dialog}
  class="modal"
  oncancel={(event) => {
    event.preventDefault();
    close();
  }}
  data-testid="query-error-dialog"
>
  <div class="modal-box flex max-w-3xl flex-col gap-4">
    <h3 class="flex items-center gap-2 text-lg font-semibold">
      <i class="ph ph-warning-circle text-xl"></i>
      Query error
    </h3>

    <textarea class="textarea h-80 w-full resize-y font-mono text-xs whitespace-pre text-error" readonly value={error}></textarea>

    <div class="modal-action mt-0">
      <ReportErrorButton {source} {error} class="btn btn-sm" />
      <button type="button" class="btn btn-sm" onclick={copy}>
        <i class="ph {copied ? 'ph-check text-success' : 'ph-copy'} text-base"></i>
        {copied ? 'Copied' : 'Copy'}
      </button>
      <button type="button" class="btn btn-sm btn-info" onclick={close}>Close</button>
    </div>
  </div>
  <div class="modal-backdrop" onclick={close}></div>
</dialog>
