<script lang="ts">
  import { onDestroy, onMount } from 'svelte';

  let { columnName, text, onclose }: { columnName: string; text: string; onclose: () => void } = $props();

  const COPIED_DURATION_MS = 1500;

  let dialog: HTMLDialogElement;
  let textarea: HTMLTextAreaElement;
  let copied = $state(false);
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;

  onMount(() => {
    dialog.showModal();
    textarea.focus();
    textarea.setSelectionRange(0, 0);
  });

  onDestroy(() => clearTimeout(copiedTimer));

  async function copy(): Promise<void> {
    await navigator.clipboard.writeText(text);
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
>
  <div class="modal-box flex max-w-3xl flex-col gap-4">
    <h3 class="flex items-center gap-2 text-lg font-semibold">
      <i class="ph ph-text-align-left text-xl"></i>
      <span class="min-w-0 truncate">{columnName}</span>
      <span class="ml-auto shrink-0 text-xs font-normal tabular-nums opacity-60">{text.length.toLocaleString()} characters</span>
    </h3>

    <textarea
      bind:this={textarea}
      class="textarea h-80 w-full resize-y font-mono text-xs"
      readonly
      value={text}
    ></textarea>

    <div class="modal-action mt-0">
      <button type="button" class="btn btn-sm" onclick={copy}>
        <i class="ph {copied ? 'ph-check text-success' : 'ph-copy'} text-base"></i>
        {copied ? 'Copied' : 'Copy'}
      </button>
      <button type="button" class="btn btn-sm btn-info" onclick={close}>Close</button>
    </div>
  </div>
  <div class="modal-backdrop" onclick={close}></div>
</dialog>
