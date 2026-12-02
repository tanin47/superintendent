<script lang="ts">
  import { onDestroy, onMount, tick } from 'svelte';
  import type { Agent } from '../common/agent';
  import { agentInfo, agents, refreshAgentStatus, setAgentStatus } from './claudeStore.svelte';

  let { agent }: { agent: Agent } = $props();

  let outputBox = $state<HTMLPreElement>();
  let busy = $state<'checking' | 'installing' | 'logging-in' | null>(null);
  let output = $state('');
  let errorMessage = $state<string | null>(null);
  let stopListening: (() => void) | null = null;

  const status = $derived(agents[agent].status);
  const loadError = $derived(agents[agent].error);
  const loginError = $derived(agents[agent].loginError);
  const name = $derived(agentInfo(agent).label);

  onMount(() => {
    stopListening = window.electron.onAgentSetupOutput((text) => {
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
    return step('installing', async () => setAgentStatus(agent, await window.electron.installAgent(agent)));
  }

  function logIn(): Promise<void> {
    output = '';
    return step('logging-in', async () => {
      const status = await window.electron.logInToAgent(agent);
      agents[agent].loginError = null;
      setAgentStatus(agent, status);
    });
  }

  function checkAgain(): Promise<void> {
    agents[agent].loginError = null;
    return step('checking', () => refreshAgentStatus(agent, true));
  }
</script>

<div class="flex flex-col items-center gap-3 px-4 py-12 text-center text-sm" data-testid="claude-setup">
  {#if loadError !== null}
    <i class="ph ph-warning-circle text-3xl text-error"></i>
    <p class="font-medium">Failed to load {name}</p>
    <p class="text-xs text-error select-text" data-testid="claude-setup-load-error">{loadError}</p>
  {:else if status === null}
    <span class="loading loading-spinner loading-sm opacity-60"></span>
    <p class="opacity-60">Looking for {name}…</p>
  {:else if !status.supported}
    <i class="ph ph-prohibit text-3xl opacity-60"></i>
    <p class="opacity-70">{name} isn't available in this version of Superintendent.</p>
  {:else if !status.installed}
    <i class="ph ph-download-simple text-3xl opacity-60"></i>
    <p class="font-medium">{name} isn't installed</p>
    {#if agent === 'codex'}
      <p class="text-xs opacity-60">Chats run Codex CLI on this computer. Installing runs <code>npm install --global @openai/codex</code>.</p>
    {:else}
      <p class="text-xs opacity-60">Chats run Claude Code on this computer. Installing runs the official installer from claude.ai.</p>
    {/if}
  {:else}
    <i class="ph ph-sign-in text-3xl opacity-60"></i>
    <p class="font-medium">{loginError === null ? `${name} isn't logged in` : `Log in to ${name} again`}</p>
    {#if loginError !== null}
      <p class="text-xs text-error select-text" data-testid="claude-setup-login-error">{loginError}</p>
    {/if}
    <p class="text-xs opacity-60">{name} {status.version} is installed. Logging in opens your browser to sign in with your {agent === 'codex' ? 'ChatGPT' : 'Claude'} account.</p>
  {/if}

  {#if output !== ''}
    <pre bind:this={outputBox} class="max-h-48 w-full overflow-auto rounded-box bg-base-300 px-2 py-1 text-left font-mono text-xs whitespace-pre-wrap select-text">{output}</pre>
  {/if}

  {#if errorMessage}
    <p class="text-xs text-error select-text" data-testid="claude-setup-error">{errorMessage}</p>
  {/if}

  {#if status === null || status.supported || loadError !== null}
    <div class="flex flex-wrap justify-center gap-2">
      {#if status?.supported && !status.installed}
        <button type="button" class="btn btn-sm" onclick={install} disabled={busy !== null}>
          {#if busy === 'installing'}<span class="loading loading-spinner loading-xs"></span>{/if}
          Install {name}
        </button>
      {:else if status?.supported && !status.loggedIn}
        <button type="button" class="btn btn-sm" onclick={logIn} disabled={busy !== null}>
          {#if busy === 'logging-in'}<span class="loading loading-spinner loading-xs"></span>{/if}
          Log in
        </button>
      {/if}
      {#if status !== null || loadError !== null}
        <button type="button" class="btn btn-sm btn-ghost" onclick={checkAgain} disabled={busy !== null}>
          {#if busy === 'checking'}<span class="loading loading-spinner loading-xs"></span>{/if}
          Check again
        </button>
      {/if}
    </div>
  {/if}
</div>
