<script lang="ts">
  import { onMount } from 'svelte';
  import { preferences, rememberReportEmail } from './preferencesStore.svelte';

  let { source, error, onclose }: { source: string; error: string | null; onclose: () => void } = $props();

  let dialog: HTMLDialogElement;
  let messageInput = $state<HTMLTextAreaElement>();
  let email = $state(preferences.reportEmail ?? '');
  let message = $state('');
  let sending = $state(false);
  let sent = $state(false);
  let sendError = $state<string | null>(null);

  onMount(() => {
    dialog.showModal();
    messageInput?.focus();
  });

  function close(): void {
    dialog.close();
    onclose();
  }

  function errorText(error: unknown): string {
    const text = error instanceof Error ? error.message : String(error);
    return text.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
  }

  async function send(): Promise<void> {
    sending = true;
    sendError = null;
    const replyTo = email.trim() || null;
    rememberReportEmail(replyTo);
    try {
      await window.electron.sendErrorReport({ source, error, email: replyTo, message: message.trim() });
      sent = true;
    } catch (e) {
      sendError = errorText(e);
    } finally {
      sending = false;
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
  data-testid="report-dialog"
>
  <form
    class="modal-box flex max-w-xl flex-col gap-4"
    onsubmit={(event) => {
      event.preventDefault();
      if (!sending && !sent) void send();
    }}
  >
    <h3 class="flex items-center gap-2 text-lg font-semibold">
      <i class="ph {error === null ? 'ph-chat-circle-text' : 'ph-paper-plane-tilt'} text-xl"></i>
      {error === null ? 'Send feedback' : 'Report this error'}
    </h3>

    {#if sent}
      <p class="text-sm" data-testid="report-sent">Thanks! {error === null ? 'Your feedback was sent.' : 'The report was sent.'} {#if email.trim() !== ''}We'll reply to {email.trim()} if we need more details.{/if}</p>
      <div class="modal-action mt-0">
        <button type="button" class="btn btn-sm btn-info" onclick={close}>Close</button>
      </div>
    {:else}
      {#if error !== null}
        <textarea class="textarea textarea-xs h-32 w-full resize-y font-mono whitespace-pre text-error" readonly value={error}></textarea>
        <p class="-mt-2 text-xs opacity-60">The report includes the full error above, unmasked, along with your message and email if you add them.</p>
      {/if}

      <label class="flex flex-col gap-1.5">
        <span class="text-xs opacity-70">Email (optional, so we can reply)</span>
        <input type="email" class="input input-sm w-full" placeholder="you@example.com" bind:value={email} data-testid="report-email" />
      </label>

      <label class="flex flex-col gap-1.5">
        <span class="text-xs opacity-70">{error === null ? 'What problem did you run into? What could we improve to make your work easier?' : 'Message (optional)'}</span>
        <textarea
          bind:this={messageInput}
          class="textarea textarea-sm {error === null ? 'h-40' : 'h-24'} w-full resize-y"
          placeholder={error === null ? 'e.g. Importing a large CSV is slow, or I wish I could…' : 'What were you trying to do?'}
          required={error === null}
          bind:value={message}
          data-testid="report-message"
        ></textarea>
      </label>

      {#if sendError}
        <p class="text-xs text-error select-text" data-testid="report-failed">{sendError}</p>
      {/if}

      <div class="modal-action mt-0">
        <button type="button" class="btn btn-sm" onclick={close}>{error === null ? 'Cancel' : 'Close'}</button>
        <button type="submit" class="btn btn-sm btn-info" disabled={sending}>
          {#if sending}
            <span class="loading loading-spinner loading-xs"></span>Sending
          {:else}
            <i class="ph ph-paper-plane-tilt text-base"></i>Send
          {/if}
        </button>
      </div>
    {/if}
  </form>
  <div class="modal-backdrop" onclick={close}></div>
</dialog>
