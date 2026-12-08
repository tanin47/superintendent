<script lang="ts">
  import { onMount } from 'svelte';
  import { reportError } from './errorReporting';
  import type { Agent, AgentUsage, AgentUsageLimit } from '../common/agent';
  import { agentInfo, agents, claude, noteAgentError, setAgentStatus } from './claudeStore.svelte';

  let { agent }: { agent: Agent } = $props();

  const KIND_LABELS: Record<string, string> = {
    session: 'Current session',
    weekly_all: 'Current week (all models)',
    weekly_opus: 'Current week (Opus)',
    weekly_sonnet: 'Current week (Sonnet)',
  };

  const AUTH_METHODS: Record<string, string> = { api_key: 'API key', console: 'Console' };
  const SUBSCRIPTION_AUTH_METHODS = ['claude.ai', 'chatgpt'];

  let open = $state(false);
  let loading = $state(false);
  let usage = $state<AgentUsage | null>(null);
  let errorMessage = $state<string | null>(null);
  let loggingOut = $state(false);
  let root: HTMLDivElement;

  const session = $derived(usage?.limits.find((limit) => limit.kind === 'session') ?? null);
  let wasRunning = false;

  onMount(() => void load());

  $effect(() => {
    const running = claude.chats[agent].running;
    if (wasRunning && !running) void load();
    wasRunning = running;
  });

  const severity = $derived(
    session === null || session.severity === 'normal' ? 'normal' : session.severity === 'warning' ? 'warning' : 'error',
  );

  async function toggle(): Promise<void> {
    open = !open;
    if (open) await load();
  }

  async function load(): Promise<void> {
    if (loading) return;
    loading = true;
    errorMessage = null;
    try {
      usage = await window.electron.getAgentUsage(agent);
    } catch (error) {
      reportError('Failed to load the agent usage', error);
      errorMessage = message(error);
      noteAgentError(agent, errorMessage);
    } finally {
      loading = false;
    }
  }

  function message(error: unknown): string {
    return (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  }

  async function logOut(): Promise<void> {
    loggingOut = true;
    errorMessage = null;
    try {
      agents[agent].loginError = null;
      setAgentStatus(agent, await window.electron.logOutOfAgent(agent));
      usage = null;
      open = false;
    } catch (error) {
      reportError('Failed to log out of the agent', error);
      errorMessage = message(error);
    } finally {
      loggingOut = false;
    }
  }

  function label(limit: AgentUsageLimit): string {
    const base = limit.label ?? KIND_LABELS[limit.kind] ?? limit.kind.replace(/_/g, ' ').replace(/^./, (letter) => letter.toUpperCase());
    return limit.scope ? `${base} · ${limit.scope}` : base;
  }

  function resets(at: string | null): string {
    if (at === null) return '';
    const date = new Date(at);
    const minutes = Math.max(0, Math.round((date.getTime() - Date.now()) / 60000));
    if (minutes < 60) return `Resets in ${minutes} min`;
    if (minutes < 24 * 60) return `Resets in ${Math.floor(minutes / 60)} hr ${minutes % 60} min`;
    return `Resets ${date.toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`;
  }

  function progressClass(limit: AgentUsageLimit): string {
    if (limit.severity === 'normal') return '';
    return limit.severity === 'warning' ? 'progress-warning' : 'progress-error';
  }

  function plan(name: string | null): string | null {
    return name === null ? null : name.replace(/^./, (letter) => letter.toUpperCase());
  }

  function money(amount: number, currency: string | null): string {
    return currency ? amount.toLocaleString(undefined, { style: 'currency', currency }) : amount.toFixed(2);
  }

  function closeOnOutsideClick(event: MouseEvent): void {
    if (open && !root.contains(event.target as Node)) open = false;
  }
</script>

<svelte:window onmousedown={closeOnOutsideClick} onkeydown={(event) => event.key === 'Escape' && (open = false)} />

<div bind:this={root} class="relative flex shrink-0">
  <button
    class="btn btn-ghost btn-xs btn-square"
    class:btn-active={open}
    class:text-warning={severity === 'warning'}
    class:text-error={severity === 'error'}
    onclick={toggle}
    data-testid="claude-usage-button"
  >
    <span class="relative grid size-4 place-items-center">
      <span class="absolute inset-0 rounded-full border-2 border-base-content/15"></span>
      <span
        class="radial-progress"
        class:opacity-70={severity === 'normal'}
        style:--value={Math.min(100, session?.percent ?? 0)}
        style:--size="1rem"
        style:--thickness="2px"
        data-testid="claude-usage-ring"
        data-value={session?.percent ?? 0}
      ></span>
    </span>
  </button>

  {#if open}
    <div
      class="absolute bottom-full left-0 z-30 mb-1 flex w-72 flex-col gap-3 rounded-box border border-base-content/10 bg-base-200 p-3 text-sm shadow-lg"
      data-testid="claude-usage"
    >
      <div class="flex items-center gap-2">
        <span class="font-medium">Usage</span>
        {#if plan(usage?.plan ?? null)}
          <span class="badge badge-ghost badge-sm">{plan(usage?.plan ?? null)} plan</span>
        {/if}
        {#if loading}
          <span class="loading loading-spinner loading-xs ml-auto opacity-60"></span>
        {/if}
      </div>

      {#if usage?.account?.email || usage?.account?.organization}
        <div class="flex items-center gap-2 text-xs" data-testid="claude-usage-account">
          <i class="ph ph-user-circle text-base opacity-60"></i>
          <div class="flex min-w-0 flex-1 flex-col">
            {#if usage.account.email}
              <span class="truncate select-text" title={usage.account.email}>{usage.account.email}</span>
            {/if}
            {#if usage.account.organization}
              <span class="truncate opacity-50" title={usage.account.organization}>{usage.account.organization}</span>
            {/if}
          </div>
          {#if usage.account.authMethod && !SUBSCRIPTION_AUTH_METHODS.includes(usage.account.authMethod)}
            <span class="badge badge-ghost badge-sm shrink-0">{AUTH_METHODS[usage.account.authMethod] ?? usage.account.authMethod}</span>
          {/if}
        </div>
      {/if}

      <button class="btn btn-ghost btn-xs justify-start gap-2 px-1 font-normal opacity-70" onclick={logOut} disabled={loggingOut} data-testid="claude-log-out">
        {#if loggingOut}<span class="loading loading-spinner loading-xs"></span>{:else}<i class="ph ph-sign-out text-base"></i>{/if}
        Log out of {agentInfo(agent).label}
      </button>

      {#if errorMessage !== null}
        <p class="text-xs text-error select-text" data-testid="claude-usage-error">{errorMessage}</p>
      {:else if usage === null}
        <p class="text-xs opacity-60">Checking your usage…</p>
      {:else if !usage.available || usage.limits.length === 0}
        <p class="text-xs opacity-60">{agentInfo(agent).label} doesn't report plan limits for this account. API key usage is billed per token instead.</p>
      {:else}
        {#each usage.limits as limit (limit.kind + (limit.scope ?? ''))}
          <div class="flex flex-col gap-1" data-testid="claude-usage-limit">
            <div class="flex items-baseline gap-2">
              <span class="min-w-0 flex-1 truncate">{label(limit)}</span>
              <span class="shrink-0 tabular-nums">{limit.percent}% used</span>
            </div>
            <progress class="progress h-1.5 w-full {progressClass(limit)}" value={limit.percent} max="100"></progress>
            {#if limit.resetsAt}
              <span class="text-xs opacity-50">{resets(limit.resetsAt)}</span>
            {/if}
          </div>
        {/each}
        {#if usage.extraUsage}
          <div class="flex items-baseline gap-2 border-t border-base-content/10 pt-2 text-xs">
            <span class="flex-1 opacity-60">Extra usage</span>
            {#if usage.extraUsage.enabled}
              <span>{money(usage.extraUsage.used ?? 0, usage.extraUsage.currency)} used</span>
            {:else}
              <span class="opacity-60">Off</span>
            {/if}
          </div>
        {/if}
      {/if}
    </div>
  {/if}
</div>
