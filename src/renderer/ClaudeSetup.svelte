<script lang="ts">
  import { onDestroy, onMount, tick } from 'svelte';
  import { claudeCode, refreshClaudeCodeStatus } from './claudeStore.svelte';

  let outputBox = $state<HTMLPreElement>();
  let busy = $state<'checking' | 'installing' | 'logging-in' | null>(null);
  let output = $state('');
  let errorMessage = $state<string | null>(null);
  let stopListening: (() => void) | null = null;

  const status = $derived(claudeCode.status);

  onMount(() => {
    stopListening = window.electron.onClaudeCodeOutput((text) => {
      output += text;
      void tick().then(() => outputBox?.scrollTo({ top: outputBox.scrollHeight }));
    });
  });

  onDestroy(() => stopListening?.());

  function message(error: unknown): string {
    return (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  }

  async function step(kind: 'checking' | 'installing' | 'logging-in', action: () => Promise<unknown>): Promise<void> {
    busy = kind;
    errorMessage = null;
    try {
      await action();
    } catch (error) {
      console.error(error);
      errorMessage = message(error);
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

<div class="flex flex-col items-center gap-3 px-4 py-12 text-center text-sm" data-testid="claude-setup">
  {#if claudeCode.error !== null}
    <i class="ph ph-warning-circle text-3xl text-error"></i>
    <p class="font-medium">Failed to load Claude Code</p>
    <p class="text-xs text-error select-text" data-testid="claude-setup-load-error">{claudeCode.error}</p>
  {:else if status === null}
    <span class="loading loading-spinner loading-sm opacity-60"></span>
    <p class="opacity-60">Looking for Claude Code…</p>
  {:else if !status.supported}
    <i class="ph ph-prohibit text-3xl opacity-60"></i>
    <p class="opacity-70">Claude Code isn't available in this version of Superintendent.</p>
  {:else if !status.installed}
    <i class="ph ph-download-simple text-3xl opacity-60"></i>
    <p class="font-medium">Claude Code isn't installed</p>
    <p class="text-xs opacity-60">Chats run Claude Code on this computer. Installing runs the official installer from claude.ai.</p>
  {:else}
    <i class="ph ph-sign-in text-3xl opacity-60"></i>
    <p class="font-medium">Claude Code isn't logged in</p>
    <p class="text-xs opacity-60">Claude Code {status.version} is installed. Logging in opens your browser to sign in with your Claude account.</p>
  {/if}

  {#if output !== ''}
    <pre bind:this={outputBox} class="max-h-48 w-full overflow-auto rounded-box bg-base-300 px-2 py-1 text-left font-mono text-xs whitespace-pre-wrap select-text">{output}</pre>
  {/if}

  {#if errorMessage}
    <p class="text-xs text-error select-text" data-testid="claude-setup-error">{errorMessage}</p>
  {/if}

  {#if status === null || status.supported || claudeCode.error !== null}
    <div class="flex flex-wrap justify-center gap-2">
      {#if status?.supported && !status.installed}
        <button type="button" class="btn btn-sm" onclick={install} disabled={busy !== null}>
          {#if busy === 'installing'}<span class="loading loading-spinner loading-xs"></span>{/if}
          Install Claude Code
        </button>
      {:else if status?.supported && !status.loggedIn}
        <button type="button" class="btn btn-sm" onclick={logIn} disabled={busy !== null}>
          {#if busy === 'logging-in'}<span class="loading loading-spinner loading-xs"></span>{/if}
          Log in
        </button>
      {/if}
      {#if status !== null || claudeCode.error !== null}
        <button type="button" class="btn btn-sm btn-ghost" onclick={checkAgain} disabled={busy !== null}>
          {#if busy === 'checking'}<span class="loading loading-spinner loading-xs"></span>{/if}
          Check again
        </button>
      {/if}
    </div>
  {/if}
</div>
