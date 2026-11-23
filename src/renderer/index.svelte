<script module lang="ts">
  import { mount } from 'svelte';
  import './assets/phosphor/regular/style.css';
  import './app.css';
  import Index from './index.svelte';

  // This file is the webpack entry, so it mounts itself via a self-import. Module-script code
  // runs before the component's template is initialized, so mounting is deferred until the
  // whole module has evaluated (deferred scripts run before DOMContentLoaded).
  document.addEventListener('DOMContentLoaded', () => {
    mount(Index, { target: document.getElementById('app')! });
  });
</script>

<script lang="ts">
  import AgentsDialog from './AgentsDialog.svelte';
  import ClaudeSetupDialog from './ClaudeSetupDialog.svelte';
  import LeftPanel from './LeftPanel.svelte';
  import Tabs from './Tabs.svelte';
  import { restoreDatabases } from './databaseStore.svelte';
  import { listenForMcpCalls } from './mcpTools';
  import { mcp, refreshMcpStatus } from './mcpStore.svelte';
  import { restorePreferences } from './preferencesStore.svelte';
  import { bottomTabs, topTabs } from './tabStore.svelte';
  import { claudeCode, isClaudeCodeReady, listenForClaudeChatEvents, refreshClaudeCodeStatus } from './claudeStore.svelte';

  const MIN_LEFT_WIDTH = 150;
  const MIN_MAIN_WIDTH = 200;
  const MIN_TOP_HEIGHT = 100;
  const MIN_BOTTOM_HEIGHT = 50;

  let leftWidth = $state(250);
  let bottomHeight = $state(Math.round(window.innerHeight * 0.7));
  let resizing = $state<'left' | 'bottom' | null>(null);
  let showingAgents = $state(false);
  let settingUpClaude = $state(false);

  restoreDatabases().catch((error) => console.error('Failed to load the saved databases', error));
  restorePreferences().catch((error) => console.error('Failed to load the preferences', error));
  refreshMcpStatus().catch((error) => console.error('Failed to load the AI agent settings', error));
  refreshClaudeCodeStatus().catch((error) => console.error('Failed to check Claude Code', error));
  $effect(() => listenForMcpCalls());
  $effect(() => listenForClaudeChatEvents((tabId) => topTabs.tabs.find((tab) => tab.id === tabId)?.chat));

  function newQuery(): void {
    (document.activeElement as HTMLElement | null)?.blur();
    topTabs.create();
  }

  async function newChat(): Promise<void> {
    (document.activeElement as HTMLElement | null)?.blur();
    const status = await refreshClaudeCodeStatus().catch((error) => {
      console.error('Failed to check Claude Code', error);
      return null;
    });
    if (isClaudeCodeReady(status)) topTabs.createChat();
    else settingUpClaude = true;
  }

  function startResize(event: MouseEvent, target: 'left' | 'bottom'): void {
    resizing = target;
    document.body.classList.add('resizing');
  }

  function resize(event: MouseEvent): void {
    if (resizing === 'left') {
      const max = window.innerWidth - MIN_MAIN_WIDTH;
      leftWidth = Math.max(MIN_LEFT_WIDTH, Math.min(event.clientX, max));
    } else if (resizing === 'bottom') {
      const max = window.innerHeight - MIN_TOP_HEIGHT;
      bottomHeight = Math.max(MIN_BOTTOM_HEIGHT, Math.min(window.innerHeight - event.clientY, max));
    }
  }

  function stopResize(): void {
    resizing = null;
    document.body.classList.remove('resizing');
  }

</script>

<svelte:window onmousemove={resize} onmouseup={stopResize}/>

<div
  class="flex h-screen w-screen overflow-hidden"
  class:select-none={resizing}
  class:cursor-col-resize={resizing === 'left'}
  class:cursor-row-resize={resizing === 'bottom'}
>
  <aside class="flex shrink-0 flex-col bg-base-200" style:width="{leftWidth}px">
    <div class="min-h-0 flex-1 overflow-auto">
      <LeftPanel />
    </div>
    <div class="shrink-0 border-t border-base-content/10 px-2 py-1">
      <button class="btn btn-ghost btn-xs w-full justify-start gap-2 font-normal" onclick={() => (showingAgents = true)} data-testid="ai-agents">
        <i class="ph ph-robot text-base"></i>
        <span>AI agents</span>
        <span class="ml-auto size-1.5 rounded-full {mcp.status?.running ? 'bg-success' : 'bg-base-content/30'}"></span>
      </button>
    </div>
  </aside>
  {#if showingAgents}
    <AgentsDialog onclose={() => (showingAgents = false)} />
  {/if}
  {#if settingUpClaude}
    <ClaudeSetupDialog onclose={() => (settingUpClaude = false)} onready={() => {
      settingUpClaude = false;
      topTabs.createChat();
    }} />
  {/if}

  <div
    class="w-1 shrink-0 cursor-col-resize bg-base-300"
    role="separator"
    onmousedown={(event) => startResize(event, 'left')}
  ></div>

  <div class="flex min-w-0 flex-1 flex-col">
    <main class="pane-top flex-1 overflow-hidden" style:min-height="{MIN_TOP_HEIGHT}px">
      <Tabs store={topTabs}>
        {#snippet actions()}
          {#if claudeCode.status?.supported}
            <div class="dropdown ml-1 shrink-0 self-center">
              <div tabindex="0" role="button" class="btn btn-ghost btn-xs btn-square" data-testid="new-tab">
                <i class="ph ph-plus text-sm"></i>
              </div>
              <ul tabindex="-1" class="dropdown-content menu menu-sm z-30 mt-1 w-44 rounded-box bg-base-200 p-1 shadow">
                <li><button onclick={newQuery} data-testid="new-query"><i class="ph ph-file-sql text-sm text-info"></i>New query</button></li>
                <li><button onclick={newChat} data-testid="new-claude-chat"><i class="ph ph-sparkle text-sm text-warning"></i>New Claude chat</button></li>
              </ul>
            </div>
          {:else}
            <button class="btn btn-ghost btn-xs btn-square ml-1 shrink-0 self-center" title="New query" onclick={newQuery}>
              <i class="ph ph-plus text-sm"></i>
            </button>
          {/if}
        {/snippet}
        {#snippet empty()}
          <div class="flex h-full items-center justify-center gap-2">
            <button class="btn btn-soft btn-sm" onclick={newQuery}>New query</button>
            {#if claudeCode.status?.supported}
              <button class="btn btn-soft btn-sm" onclick={newChat}><i class="ph ph-sparkle text-sm"></i>New Claude chat</button>
            {/if}
          </div>
        {/snippet}
      </Tabs>
    </main>

    <div
      class="h-1 shrink-0 cursor-row-resize bg-base-300"
      role="separator"
      onmousedown={(event) => startResize(event, 'bottom')}
    ></div>

    <section
      class="pane-bottom overflow-hidden"
      style:height="{bottomHeight}px"
      style:min-height="{MIN_BOTTOM_HEIGHT}px"
    >
      <Tabs store={bottomTabs} placement="bottom" />
    </section>
  </div>
</div>
