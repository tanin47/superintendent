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
  import ClaudePanel from './ClaudePanel.svelte';
  import ClaudeSetupDialog from './ClaudeSetupDialog.svelte';
  import LeftPanel from './LeftPanel.svelte';
  import Tabs from './Tabs.svelte';
  import { restoreDatabases } from './databaseStore.svelte';
  import { listenForMcpCalls } from './mcpTools';
  import { mcp, refreshMcpStatus } from './mcpStore.svelte';
  import { restorePreferences } from './preferencesStore.svelte';
  import { bottomTabs, topTabs } from './tabStore.svelte';
  import { claude, claudeCode, isClaudeCodeReady, listenForClaudeChatEvents, refreshClaudeCodeStatus } from './claudeStore.svelte';
  import { shortcutLabel } from './shortcuts';

  const MIN_LEFT_WIDTH = 150;
  const MIN_MAIN_WIDTH = 200;
  const MIN_RIGHT_WIDTH = 250;
  const MIN_TOP_HEIGHT = 100;
  const MIN_BOTTOM_HEIGHT = 50;

  let leftWidth = $state(250);
  let sidebarOpen = $state(true);
  let rightWidth = $state(380);
  let bottomHeight = $state(Math.round(window.innerHeight * 0.7));
  let resizing = $state<'left' | 'right' | 'bottom' | null>(null);
  let showingAgents = $state(false);
  let settingUpClaude = $state(false);

  restoreDatabases().catch((error) => console.error('Failed to load the saved databases', error));
  restorePreferences().catch((error) => console.error('Failed to load the preferences', error));
  refreshMcpStatus().catch((error) => console.error('Failed to load the MCP server settings', error));
  refreshClaudeCodeStatus().catch((error) => console.error('Failed to check Claude Code', error));
  $effect(() => listenForMcpCalls());
  $effect(() => listenForClaudeChatEvents());
  $effect(() =>
    window.electron.onMenuCommand((command) => {
      if (command === 'toggle-claude') void toggleClaude();
      else if (command === 'toggle-sidebar') sidebarOpen = !sidebarOpen;
    }),
  );

  async function toggleClaude(): Promise<void> {
    if (claude.open) {
      claude.open = false;
      return;
    }
    if (!claudeCode.status?.supported) return;
    if (isClaudeCodeReady(claudeCode.status)) {
      claude.open = true;
      return;
    }
    const status = await refreshClaudeCodeStatus(true).catch((error) => {
      console.error('Failed to check Claude Code', error);
      return null;
    });
    if (isClaudeCodeReady(status)) claude.open = true;
    else settingUpClaude = true;
  }

  function startResize(event: MouseEvent, target: 'left' | 'right' | 'bottom'): void {
    resizing = target;
    document.body.classList.add('resizing');
  }

  function resize(event: MouseEvent): void {
    if (resizing === 'left') {
      const max = window.innerWidth - MIN_MAIN_WIDTH - (claude.open ? rightWidth : 0);
      leftWidth = Math.max(MIN_LEFT_WIDTH, Math.min(event.clientX, max));
    } else if (resizing === 'right') {
      const max = window.innerWidth - MIN_MAIN_WIDTH - (sidebarOpen ? leftWidth : 0);
      rightWidth = Math.max(MIN_RIGHT_WIDTH, Math.min(window.innerWidth - event.clientX, max));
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
  class:cursor-col-resize={resizing === 'left' || resizing === 'right'}
  class:cursor-row-resize={resizing === 'bottom'}
>
  <aside class="flex shrink-0 flex-col bg-base-200" class:hidden={!sidebarOpen} style:width="{leftWidth}px" data-testid="sidebar">
    <div class="min-h-0 flex-1 overflow-auto">
      <LeftPanel />
    </div>
    <div class="flex shrink-0 items-center gap-1 border-t border-base-content/10 px-2 py-1">
      <button class="btn btn-ghost btn-xs min-w-0 flex-1 justify-start gap-2 font-normal" onclick={() => (showingAgents = true)} data-testid="mcp-server">
        <span class="flex size-4 shrink-0 items-center justify-center">
          <span class="size-2 rounded-full {mcp.status?.running ? 'bg-success' : 'bg-base-content/30'}" data-testid="mcp-server-status"></span>
        </span>
        <span>MCP server</span>
      </button>
      <div class="tooltip tooltip-top z-10 shrink-0" data-tip="Hide sidebar ({shortcutLabel('Mod', 'B')})">
        <button class="btn btn-ghost btn-xs btn-square" onclick={() => (sidebarOpen = false)} data-testid="sidebar-hide">
          <i class="ph ph-sidebar-simple text-base"></i>
        </button>
      </div>
    </div>
  </aside>
  {#if showingAgents}
    <AgentsDialog onclose={() => (showingAgents = false)} />
  {/if}
  {#if settingUpClaude}
    <ClaudeSetupDialog onclose={() => (settingUpClaude = false)} onready={() => {
      settingUpClaude = false;
      claude.open = true;
    }} />
  {/if}

  {#if sidebarOpen}
    <div
      class="w-1 shrink-0 cursor-col-resize bg-base-300"
      role="separator"
      onmousedown={(event) => startResize(event, 'left')}
    ></div>
  {/if}

  <div class="flex min-w-0 flex-1 flex-col">
    <main class="pane-top flex-1 overflow-hidden" style:min-height="{MIN_TOP_HEIGHT}px">
      <Tabs store={topTabs}>
        {#snippet leading()}
          {#if !sidebarOpen}
            <div class="tooltip tooltip-right ml-1 shrink-0 self-center" data-tip="Show sidebar ({shortcutLabel('Mod', 'B')})">
              <button class="btn btn-ghost btn-xs btn-square" onclick={() => (sidebarOpen = true)} data-testid="sidebar-show">
                <i class="ph ph-sidebar-simple text-sm"></i>
              </button>
            </div>
          {/if}
        {/snippet}
        {#snippet actions()}
          <button class="btn btn-ghost btn-xs btn-square ml-1 shrink-0 self-center" title="New query" onclick={() => topTabs.create()}>
            <i class="ph ph-plus text-sm"></i>
          </button>
          {#if claudeCode.status?.supported && !claude.open}
            <div class="tooltip tooltip-left ml-auto mr-1 shrink-0 self-center" data-tip="Claude ({shortcutLabel('Mod', 'L')})">
              <button class="btn btn-ghost btn-xs btn-square" onclick={toggleClaude} data-testid="claude-toggle">
                <i class="ph ph-sparkle text-sm text-warning"></i>
              </button>
            </div>
          {/if}
        {/snippet}
        {#snippet empty()}
          <div class="flex h-full items-center justify-center gap-2">
            <button class="btn btn-soft btn-sm" onclick={() => topTabs.create()}>New query</button>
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

  {#if claude.open}
    <div
      class="w-1 shrink-0 cursor-col-resize bg-base-300"
      role="separator"
      onmousedown={(event) => startResize(event, 'right')}
    ></div>
    <aside class="shrink-0" style:width="{rightWidth}px">
      <ClaudePanel />
    </aside>
  {/if}
</div>
