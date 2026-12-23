<script module lang="ts">
  import * as Sentry from '@sentry/electron/renderer';
  import { reportError } from './errorReporting';
  import { mount } from 'svelte';
  import './assets/phosphor/regular/style.css';
  import './app.css';
  import Index from './index.svelte';
  import { trackCrashes } from './tracking';

  Sentry.init();
  trackCrashes();

  // This file is the webpack entry, so it mounts itself via a self-import. Module-script code
  // runs before the component's template is initialized, so mounting is deferred until the
  // whole module has evaluated (deferred scripts run before DOMContentLoaded).
  document.addEventListener('DOMContentLoaded', () => {
    mount(Index, { target: document.getElementById('app')! });
  });
</script>

<script lang="ts">
  import ClaudePanel from './ClaudePanel.svelte';
  import LeftPanel from './LeftPanel.svelte';
  import Tabs from './Tabs.svelte';
  import HistoryDialog from './HistoryDialog.svelte';
  import ReportDialog from './ReportDialog.svelte';
  import StarReminder from './StarReminder.svelte';
  import { closeReport, openFeedback, report } from './reportStore.svelte';
  import AppMenuButton from './AppMenuButton.svelte';
  import { shortcutLabel } from './shortcuts';
  import { startProject } from './projectFile.svelte';
  import { listenForMcpCalls } from './mcpTools';
  import { refreshMcpStatus } from './mcpStore.svelte';
  import { listenForPreferenceChanges, restorePreferences } from './preferencesStore.svelte';
  import { bottomTabs, topTabs } from './tabStore.svelte';
  import { listenForHistoryChanges, restoreHistory } from './historyStore.svelte';
  import { claude, listenForAgentChatEvents, refreshAgentStatus } from './claudeStore.svelte';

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
  let historyOpen = $state(false);

  startProject().catch((error) => reportError('Failed to start the project', error));
  restorePreferences().catch((error) => reportError('Failed to load the preferences', error));
  restoreHistory().catch((error) => reportError('Failed to load the query history', error));
  refreshMcpStatus().catch((error) => reportError('Failed to load the MCP server settings', error));
  refreshAgentStatus(claude.agent).catch((error) => reportError('Failed to check Claude Code', error));
  document.documentElement.classList.toggle('platform-mac', window.electron.platform === 'darwin');
  $effect(() => window.electron.onFullScreenChange((fullScreen) => document.documentElement.classList.toggle('fullscreen', fullScreen)));
  $effect(() => listenForMcpCalls());
  $effect(() => listenForPreferenceChanges());
  $effect(() => listenForHistoryChanges());
  $effect(() => listenForAgentChatEvents());
  $effect(() =>
    window.electron.onMenuCommand((command) => {
      if (command === 'toggle-claude') toggleClaude();
      else if (command === 'toggle-sidebar') sidebarOpen = !sidebarOpen;
      else if (command === 'new-query') topTabs.create();
    }),
  );

  function toggleClaude(): void {
    claude.open = !claude.open;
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
    <div class="app-drag traffic-light-space flex h-8 shrink-0 items-center gap-1.5 pr-1 pl-3">
      {#if window.electron.platform !== 'darwin'}
        <AppMenuButton showName />
      {/if}
      <div class="tooltip tooltip-bottom tooltip-end z-30 ml-auto shrink-0" data-tip="Hide sidebar ({shortcutLabel('Mod', 'B')})">
        <button class="btn btn-ghost btn-xs btn-square" onclick={() => (sidebarOpen = false)} data-testid="sidebar-hide">
          <i class="ph ph-sidebar-simple text-base"></i>
        </button>
      </div>
    </div>
    <div class="min-h-0 flex-1 overflow-auto">
      <LeftPanel />
    </div>
    <div class="flex shrink-0 items-center border-t border-base-content/10 px-2 py-1">
      <button class="btn btn-ghost btn-xs gap-1 font-normal opacity-70 hover:opacity-100" onclick={openFeedback} data-testid="send-feedback">
        <i class="ph ph-chat-circle-text text-sm"></i>Send feedback
      </button>
    </div>
  </aside>
  {#if sidebarOpen}
    <div
      class="w-1 shrink-0 cursor-col-resize bg-base-300"
      role="separator"
      onmousedown={(event) => startResize(event, 'left')}
    ></div>
  {/if}

  <div class="flex min-w-0 flex-1 flex-col">
    <main class="pane-top flex-1 overflow-hidden" style:min-height="{MIN_TOP_HEIGHT}px">
      <Tabs store={topTabs} titleBar>
        {#snippet leading()}
          {#if !sidebarOpen}
            <div class="traffic-light-space flex shrink-0 items-center gap-1 self-center pl-1">
              {#if window.electron.platform !== 'darwin'}
                <AppMenuButton />
              {/if}
              <div class="tooltip tooltip-right z-30" data-tip="Show sidebar ({shortcutLabel('Mod', 'B')})">
                <button class="btn btn-ghost btn-xs btn-square" onclick={() => (sidebarOpen = true)} data-testid="sidebar-show">
                  <i class="ph ph-sidebar-simple text-base"></i>
                </button>
              </div>
            </div>
          {/if}
        {/snippet}
        {#snippet actions()}
          <div class="tooltip tooltip-bottom z-30 ml-1 shrink-0 self-center" data-tip="New query ({shortcutLabel('Mod', 'T')})">
            <button class="btn btn-ghost btn-xs btn-square" onclick={() => topTabs.create()} data-testid="new-query">
              <i class="ph ph-plus text-sm"></i>
            </button>
          </div>
          <div class="tooltip tooltip-bottom z-30 shrink-0 self-center" data-tip="Query history">
            <button class="btn btn-ghost btn-xs btn-square" onclick={() => (historyOpen = true)} data-testid="history">
              <i class="ph ph-clock-counter-clockwise text-sm"></i>
            </button>
          </div>
          {#if !claude.open}
            <div class="window-controls-space ml-auto flex shrink-0 self-center pr-1">
              <div class="tooltip tooltip-left z-30" data-tip="AI Agent ({shortcutLabel('Mod', 'L')})">
                <button class="btn btn-ghost btn-xs btn-square" onclick={toggleClaude} data-testid="claude-toggle">
                  <i class="ph ph-robot text-base"></i>
                </button>
              </div>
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

<StarReminder />

{#if historyOpen}
  <HistoryDialog onclose={() => (historyOpen = false)} />
{/if}

{#if report.pending}
  {#key report.pending}
    <ReportDialog source={report.pending.source} error={report.pending.error} onclose={closeReport} />
  {/key}
{/if}
