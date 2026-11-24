<script lang="ts">
  import { onDestroy, onMount, tick } from 'svelte';
  import { claudeCode, isClaudeCodeReady, refreshClaudeCodeStatus } from './claudeStore.svelte';

  let { onclose, onready }: { onclose: () => void; onready: () => void } = $props();

  let dialog: HTMLDialogElement;
  let outputBox = $state<HTMLPreElement>();
  let busy = $state<'checking' | 'installing' | 'logging-in' | null>(null);
  let output = $state('');
  let errorMessage = $state<string | null>(null);
  let stopListening: (() => void) | null = null;

  const status = $derived(claudeCode.status);

  onMount(() => {
    dialog.showModal();
    stopListening = window.electron.onClaudeCodeOutput((text) => {
      output += text;
      void tick().then(() => outputBox?.scrollTo({ top: outputBox.scrollHeight }));
    });
  });

  onDestroy(() => stopListening?.());

  function close(): void {
    dialog.close();
    onclose();
  }

  async function step(kind: 'checking' | 'installing' | 'logging-in', action: () => Promise<unknown>): Promise<void> {
    busy = kind;
    errorMessage = null;
    try {
      await action();
      if (isClaudeCodeReady(claudeCode.status)) {
        dialog.close();
        onready();
      }
    } catch (error) {
      console.error(error);
      errorMessage = (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    } finally {
      busy = null;
    }
  }

  function install(): Promise<void> {
    output = '';
    return step('installing', async () => (claudeCode.status = await window.electron.installClaudeCode()));
  }

  function logIn(): Promise<void> {
    output = '';
    return step('logging-in', async () => (claudeCode.status = await window.electron.logInToClaudeCode()));
  }

  function checkAgain(): Promise<void> {
    return step('checking', () => refreshClaudeCodeStatus(true));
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
  <div class="modal-box flex max-w-xl flex-col gap-4" data-testid="claude-setup">
    <h3 class="flex items-center gap-2 text-lg font-semibold">
      <i class="ph ph-sparkle text-xl"></i>
      <span>Set up Claude Code</span>
    </h3>

    {#if status === null}
      <span class="loading loading-spinner loading-sm"></span>
    {:else if !status.installed}
      <p class="text-sm opacity-70">
        Claude chats run Claude Code on this computer. It isn't installed yet. Installing runs the official installer from claude.ai.
      </p>
    {:else}
      <p class="text-sm opacity-70">
        Claude Code {status.version} is installed, but it isn't logged in. Logging in opens your browser to sign in with your Claude account.
      </p>
    {/if}

    {#if output !== ''}
      <pre bind:this={outputBox} class="max-h-48 overflow-auto rounded-box bg-base-300 px-2 py-1 font-mono text-xs whitespace-pre-wrap select-text">{output}</pre>
    {/if}

    {#if errorMessage}
      <p class="text-sm text-error" data-testid="claude-setup-error">{errorMessage}</p>
    {/if}

    <div class="modal-action mt-0">
      <button type="button" class="btn btn-sm btn-ghost" onclick={checkAgain} disabled={busy !== null}>
        {#if busy === 'checking'}<span class="loading loading-spinner loading-xs"></span>{/if}
        Check again
      </button>
      {#if status !== null && !status.installed}
        <button type="button" class="btn btn-sm btn-primary" onclick={install} disabled={busy !== null}>
          {#if busy === 'installing'}<span class="loading loading-spinner loading-xs"></span>{/if}
          Install Claude Code
        </button>
      {:else if status !== null && !status.loggedIn}
        <button type="button" class="btn btn-sm btn-primary" onclick={logIn} disabled={busy !== null}>
          {#if busy === 'logging-in'}<span class="loading loading-spinner loading-xs"></span>{/if}
          Log in
        </button>
      {/if}
      <button type="button" class="btn btn-sm" onclick={close}>Close</button>
    </div>
  </div>
  <div class="modal-backdrop" onclick={close}></div>
</dialog>
