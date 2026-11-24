<script lang="ts">
  import { onMount, tick } from 'svelte';
  import AgentsDialog from './AgentsDialog.svelte';
  import ClaudeSetup from './ClaudeSetup.svelte';
  import ClaudeModelMenu from './ClaudeModelMenu.svelte';
  import ClaudeUsage from './ClaudeUsage.svelte';
  import { AGENTS, claude, claudeChatOptions, claudeCode, isClaudeCodeReady, loadClaudeModels, refreshClaudeCodeStatus } from './claudeStore.svelte';
  import { mcp } from './mcpStore.svelte';
  import { renderMarkdown } from './markdown';
  import { shortcutLabel } from './shortcuts';

  const chat = $derived(claude.chat);
  const RESULT_PREVIEW_LENGTH = 4000;

  let draft = $state('');
  let scroller = $state<HTMLDivElement>();
  let input = $state<HTMLTextAreaElement>();
  let showingMcp = $state(false);

  const ready = $derived(claude.agent === 'claude-code' && isClaudeCodeReady(claudeCode.status));
  let stuckToBottom = true;

  function onScroll(): void {
    if (!scroller) return;
    stuckToBottom = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 24;
  }

  $effect(() => {
    void JSON.stringify(chat.items);
    if (!stuckToBottom) return;
    void tick().then(() => scroller?.scrollTo({ top: scroller.scrollHeight }));
  });

  $effect(() => {
    if (ready) input?.focus();
  });

  $effect(() => {
    if (ready && claudeCode.models === null && claudeCode.modelsError === null) void loadClaudeModels();
  });

  onMount(() => {
    if (claude.agent === 'claude-code' && !isClaudeCodeReady(claudeCode.status)) {
      refreshClaudeCodeStatus(true).catch((error) => console.error('Failed to check Claude Code', error));
    }
  });

  async function submit(): Promise<void> {
    const text = draft.trim();
    if (text === '' || chat.running || !ready) return;
    draft = '';
    stuckToBottom = true;
    await chat.send(text, claudeChatOptions());
  }

  function onKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    void submit();
  }

  function formatInput(input: unknown): string {
    return input === null || input === undefined ? '' : JSON.stringify(input, null, 2);
  }

  function preview(text: string): string {
    return text.length > RESULT_PREVIEW_LENGTH ? `${text.slice(0, RESULT_PREVIEW_LENGTH)}\n…` : text;
  }
</script>

<div class="flex h-full w-full flex-col bg-(--tab-surface)" data-testid="claude-panel">
  <div class="app-drag window-controls-space flex min-h-8 shrink-0 items-center gap-1 bg-(--tab-bar) px-2">
    <select class="select select-ghost select-xs w-auto min-w-0 pl-0.5 text-xs font-medium" bind:value={claude.agent} data-testid="claude-agent-select">
      {#each AGENTS as agent (agent.value)}
        <option value={agent.value}>{agent.label}</option>
      {/each}
    </select>
    <div class="flex-1"></div>
    <div class="tooltip tooltip-bottom flex" data-tip="MCP server {mcp.status?.running ? 'running' : 'off'}">
      <button class="btn btn-ghost btn-xs gap-1.5 px-1.5 text-xs font-normal" onclick={() => (showingMcp = true)} data-testid="mcp-server">
        <span class="size-2 rounded-full {mcp.status?.running ? 'bg-success' : 'bg-base-content/30'}" data-testid="mcp-server-status"></span>
        MCP
      </button>
    </div>
    <div class="tooltip tooltip-left" data-tip="Close ({shortcutLabel('Mod', 'L')})">
      <button class="btn btn-ghost btn-xs btn-square" onclick={() => (claude.open = false)} data-testid="claude-close">
        <i class="ph ph-x text-sm"></i>
      </button>
    </div>
  </div>
  <div bind:this={scroller} class="min-h-0 flex-1 overflow-auto" onscroll={onScroll}>
    {#if claude.agent === 'codex'}
      <div class="flex flex-col items-center gap-2 px-4 py-12 text-center text-sm opacity-60" data-testid="codex-placeholder">
        <i class="ph ph-hourglass-medium text-3xl"></i>
        <p>Codex CLI support is coming soon.</p>
      </div>
    {:else if !ready}
      <ClaudeSetup />
    {:else}
      <div class="flex flex-col gap-3 px-3 py-3 text-xs">
        {#if chat.items.length === 0}
          <div class="flex flex-col items-center gap-2 px-4 py-12 text-center opacity-60">
            <i class="ph ph-sparkle text-3xl"></i>
            <p>Ask Claude about your Workspace and databases.</p>
            <p class="text-xs">It can list tables, run queries and open tabs for you.</p>
          </div>
        {/if}
        {#each chat.items as item, index (index)}
          {#if item.kind === 'user'}
            <div class="ml-auto max-w-[85%] rounded-box bg-base-300 px-3 py-2 whitespace-pre-wrap select-text" data-testid="claude-user-message">{item.text}</div>
          {:else if item.kind === 'assistant'}
            <div class="markdown select-text" data-testid="claude-assistant-message">{@html renderMarkdown(item.text)}</div>
          {:else if item.kind === 'tool'}
            <details class="rounded-box border border-base-content/10 text-xs" data-testid="claude-tool-call">
              <summary class="flex cursor-pointer items-center gap-2 px-2 py-1 select-none">
                {#if item.result === null}
                  <span class="loading loading-spinner loading-xs"></span>
                {:else if item.isError}
                  <i class="ph ph-warning-circle text-sm text-error"></i>
                {:else}
                  <i class="ph ph-check-circle text-sm text-success"></i>
                {/if}
                <span class="font-mono">{item.name}</span>
              </summary>
              <div class="flex flex-col gap-2 border-t border-base-content/10 px-2 py-2">
                {#if formatInput(item.input) !== '{}' && formatInput(item.input) !== ''}
                  <pre class="max-h-48 overflow-auto font-mono whitespace-pre-wrap opacity-70 select-text">{formatInput(item.input)}</pre>
                {/if}
                {#if item.result !== null}
                  <pre class="max-h-64 overflow-auto font-mono whitespace-pre-wrap select-text" class:text-error={item.isError}>{preview(item.result)}</pre>
                {/if}
              </div>
            </details>
          {:else}
            <div class="flex items-start gap-2 rounded-box bg-error/10 px-3 py-2 text-error" data-testid="claude-error">
              <i class="ph ph-warning-circle mt-0.5 text-base"></i>
              <pre class="min-w-0 flex-1 font-sans whitespace-pre-wrap select-text">{item.text}</pre>
            </div>
          {/if}
        {/each}
        {#if chat.running}
          <span class="loading loading-dots loading-sm opacity-60" data-testid="claude-running"></span>
        {/if}
      </div>
    {/if}
  </div>
  {#if ready}
    <div class="shrink-0 border-t border-base-300 p-2">
      <div class="flex flex-col gap-2">
        <textarea
          bind:this={input}
          bind:value={draft}
          class="textarea textarea-sm min-h-9 w-full resize-none text-xs"
          rows="3"
          placeholder="Ask Claude…"
          onkeydown={onKeydown}
          data-testid="claude-input"
        ></textarea>
        <div class="flex items-center gap-1">
          <ClaudeUsage />
          <div class="flex-1"></div>
          <ClaudeModelMenu />
          {#if chat.running}
            <button class="btn btn-xs shrink-0" onclick={() => chat.stop()} data-testid="claude-stop">
              <i class="ph ph-stop text-xs"></i>Stop
            </button>
          {:else}
            <button class="btn btn-xs shrink-0" onclick={submit} disabled={draft.trim() === ''} data-testid="claude-send">
              <i class="ph ph-paper-plane-right text-xs"></i>Send
            </button>
          {/if}
        </div>
      </div>
    </div>
  {/if}
  {#if showingMcp}
    <AgentsDialog onclose={() => (showingMcp = false)} />
  {/if}
</div>
