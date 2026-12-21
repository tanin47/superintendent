<script lang="ts">
  import ReportErrorButton from './ReportErrorButton.svelte';
  import { tick, untrack } from 'svelte';
  import { reportError } from './errorReporting';
  import ClaudeSetup from './ClaudeSetup.svelte';
  import ClaudeModelMenu from './ClaudeModelMenu.svelte';
  import ClaudeUsage from './ClaudeUsage.svelte';
  import { AGENTS, agentInfo, agents, chatOptions, claude, isAgentReady, loadAgentModels, refreshAgentStatus, type ChatItem } from './claudeStore.svelte';
  import McpButton from './McpButton.svelte';
  import { renderMarkdown } from './markdown';
  import { mcpToolTitle } from '../common/mcp';
  import { shortcutLabel } from './shortcuts';

  const agent = $derived(claude.agent);
  const chat = $derived(claude.chats[agent]);
  const info = $derived(agentInfo(agent));
  const agentState = $derived(agents[agent]);
  const RESULT_PREVIEW_LENGTH = 4000;

  type ToolItem = Extract<ChatItem, { kind: 'tool' }>;
  type Entry = { key: string; kind: 'item'; item: ChatItem } | { key: string; kind: 'tools'; tools: ToolItem[] };

  const entries = $derived.by(() => {
    const result: Entry[] = [];
    chat.items.forEach((item, index) => {
      const last = result.at(-1);
      if (item.kind === 'tool' && last?.kind === 'tools') last.tools.push(item);
      else if (item.kind === 'tool' && last?.kind === 'item' && last.item.kind === 'tool') result[result.length - 1] = { key: `tools-${index - 1}`, kind: 'tools', tools: [last.item, item] };
      else result.push({ key: `item-${index}`, kind: 'item', item });
    });
    return result;
  });

  let draft = $state('');
  let scroller = $state<HTMLDivElement>();
  let input = $state<HTMLTextAreaElement>();

  const ready = $derived(isAgentReady(agentState.status));
  const options = $derived(chatOptions(agent));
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
    if (ready && options !== null) input?.focus();
  });

  $effect(() => {
    if (ready && agentState.models === null && agentState.modelsError === null) void loadAgentModels(agent);
  });

  $effect(() => {
    const current = agent;
    if (untrack(() => isAgentReady(agents[current].status))) return;
    refreshAgentStatus(current, untrack(() => agents[current].status !== null)).catch((error) => reportError(`Failed to check ${agentInfo(current).label}`, error));
  });

  async function submit(): Promise<void> {
    const text = draft.trim();
    if (text === '' || chat.running || !ready || options === null) return;
    draft = '';
    stuckToBottom = true;
    await chat.send(text, options);
  }

  function onKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    void submit();
  }

  function formatInput(input: unknown): string {
    return input === null || input === undefined ? '' : JSON.stringify(input, null, 2);
  }

  function toolSubject(input: unknown): string | null {
    if (input === null || typeof input !== 'object') return null;
    const args = input as Record<string, unknown>;
    const subject = [args.name, typeof args.path === 'string' ? args.path.split(/[\\/]/).pop() : null, args.database].find((value) => typeof value === 'string' && value !== '');
    return typeof subject === 'string' ? subject : null;
  }

  function preview(text: string): string {
    return text.length > RESULT_PREVIEW_LENGTH ? `${text.slice(0, RESULT_PREVIEW_LENGTH)}\n…` : text;
  }
</script>

{#snippet toolStatus(pending: boolean, isError: boolean)}
  {#if pending}
    <span class="loading loading-spinner loading-xs"></span>
  {:else if isError}
    <i class="ph ph-warning-circle text-sm text-error/70"></i>
  {:else}
    <i class="ph ph-check-circle text-sm"></i>
  {/if}
{/snippet}

{#snippet toolCall(item: ToolItem)}
  <details class="rounded-box border border-base-content/5 text-xs" data-testid="claude-tool-call">
    <summary class="flex cursor-pointer items-center gap-2 px-2 py-1 text-base-content/50 select-none hover:text-base-content/80">
      {@render toolStatus(item.result === null, item.isError)}
      <span class="shrink-0">{mcpToolTitle(item.name)}</span>
      {#if toolSubject(item.input)}
        <span class="min-w-0 truncate opacity-50">{toolSubject(item.input)}</span>
      {/if}
    </summary>
    <div class="flex flex-col gap-2 border-t border-base-content/5 px-2 py-2">
      {#if formatInput(item.input) !== '{}' && formatInput(item.input) !== ''}
        <pre class="max-h-48 overflow-auto font-mono whitespace-pre-wrap opacity-70 select-text">{formatInput(item.input)}</pre>
      {/if}
      {#if item.result !== null}
        <pre class="max-h-64 overflow-auto font-mono whitespace-pre-wrap select-text" class:text-error={item.isError}>{preview(item.result)}</pre>
      {/if}
    </div>
  </details>
{/snippet}

<div class="flex h-full w-full flex-col bg-(--tab-surface)" data-testid="claude-panel">
  <div class="app-drag window-controls-space flex min-h-8 shrink-0 items-center gap-1 bg-(--tab-bar) px-2">
    <select class="select select-ghost select-xs w-auto min-w-0 pl-0.5 text-xs font-medium" bind:value={claude.agent} data-testid="claude-agent-select">
      {#each AGENTS as agent (agent.value)}
        <option value={agent.value}>{agent.label}</option>
      {/each}
    </select>
    <div class="flex-1"></div>
    <McpButton />
    <div class="tooltip tooltip-left z-30" data-tip="Close ({shortcutLabel('Mod', 'L')})">
      <button class="btn btn-ghost btn-xs btn-square" onclick={() => (claude.open = false)} data-testid="claude-close">
        <i class="ph ph-x text-sm"></i>
      </button>
    </div>
  </div>
  <div bind:this={scroller} class="min-h-0 flex-1 overflow-auto" onscroll={onScroll}>
    {#if !ready}
      {#key agent}
        <ClaudeSetup {agent} />
      {/key}
    {:else}
      <div class="flex flex-col gap-3 px-3 py-3 text-xs">
        {#if chat.items.length === 0}
          <p class="px-4 py-16 text-center text-sm font-light tracking-wide opacity-50" data-testid="claude-empty">Two minds, endless rows.</p>
        {/if}
        {#each entries as entry (entry.key)}
          {#if entry.kind === 'tools'}
            <details class="rounded-box border border-base-content/5 text-xs" data-testid="claude-tool-group">
              <summary class="flex cursor-pointer items-center gap-2 px-2 py-1 text-base-content/50 select-none hover:text-base-content/80">
                {@render toolStatus(entry.tools.some((tool) => tool.result === null), entry.tools.some((tool) => tool.isError))}
                <span class="shrink-0">Superintendent</span>
                <span class="min-w-0 truncate opacity-50">{entry.tools.length} calls</span>
              </summary>
              <div class="flex flex-col gap-1 border-t border-base-content/5 p-1">
                {#each entry.tools as tool (tool.id)}
                  {@render toolCall(tool)}
                {/each}
              </div>
            </details>
          {:else}
            {@const item = entry.item}
            {#if item.kind === 'user'}
              <div class="ml-auto max-w-[85%] rounded-box bg-base-300 px-3 py-2 leading-relaxed whitespace-pre-wrap select-text" data-testid="claude-user-message">{item.text}</div>
            {:else if item.kind === 'assistant'}
              <div class="markdown select-text" data-testid="claude-assistant-message">{@html renderMarkdown(item.text)}</div>
            {:else if item.kind === 'tool'}
              {@render toolCall(item)}
            {:else}
              <div class="flex items-start gap-2 rounded-box bg-error/10 px-3 py-2 text-error" data-testid="claude-error">
                <i class="ph ph-warning-circle mt-0.5 text-base"></i>
                <pre class="min-w-0 flex-1 font-sans whitespace-pre-wrap select-text">{item.text}</pre>
                <ReportErrorButton source="Agent chat" error={item.text} class="btn btn-ghost btn-xs h-5 min-h-5 px-1.5 text-[0.6875rem] font-normal" />
              </div>
            {/if}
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
          placeholder="Ask {info.assistant}…"
          onkeydown={onKeydown}
          disabled={options === null}
          data-testid="claude-input"
        ></textarea>
        <div class="flex items-center gap-1">
          {#key agent}
            <ClaudeUsage {agent} />
          {/key}
          <div class="flex-1"></div>
          <ClaudeModelMenu {agent} />
          {#if chat.running}
            <button class="btn btn-xs shrink-0" onclick={() => chat.stop()} data-testid="claude-stop">
              <i class="ph ph-stop text-xs"></i>Stop
            </button>
          {:else}
            <button class="btn btn-xs shrink-0" onclick={submit} disabled={draft.trim() === '' || options === null} data-testid="claude-send">
              <i class="ph ph-paper-plane-right text-xs"></i>Send
            </button>
          {/if}
        </div>
      </div>
    </div>
  {/if}
</div>
