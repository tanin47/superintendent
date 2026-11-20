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
  import LeftPanel from './LeftPanel.svelte';
  import Tabs from './Tabs.svelte';
  import { restoreDatabases } from './databaseStore.svelte';
  import { restorePreferences } from './preferencesStore.svelte';
  import { bottomTabs, topTabs } from './tabStore.svelte';

  const MIN_LEFT_WIDTH = 150;
  const MIN_MAIN_WIDTH = 200;
  const MIN_TOP_HEIGHT = 100;
  const MIN_BOTTOM_HEIGHT = 50;

  let leftWidth = $state(250);
  let bottomHeight = $state(Math.round(window.innerHeight / 2));
  let resizing = $state<'left' | 'bottom' | null>(null);

  restoreDatabases().catch((error) => console.error('Failed to load the saved databases', error));
  restorePreferences().catch((error) => console.error('Failed to load the preferences', error));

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

  function createTabFromMenu(kind: 'chat' | 'query'): void {
    topTabs.create(kind);
    (document.activeElement as HTMLElement | null)?.blur();
  }
</script>

<svelte:window onmousemove={resize} onmouseup={stopResize}/>

<div
  class="flex h-screen w-screen overflow-hidden"
  class:select-none={resizing}
  class:cursor-col-resize={resizing === 'left'}
  class:cursor-row-resize={resizing === 'bottom'}
>
  <aside class="shrink-0 overflow-auto bg-base-200" style:width="{leftWidth}px">
    <LeftPanel />
  </aside>

  <div
    class="w-1 shrink-0 cursor-col-resize bg-base-300"
    role="separator"
    onmousedown={(event) => startResize(event, 'left')}
  ></div>

  <div class="flex min-w-0 flex-1 flex-col">
    <main class="pane-top flex-1 overflow-hidden" style:min-height="{MIN_TOP_HEIGHT}px">
      <Tabs store={topTabs}>
        {#snippet actions()}
          <div class="dropdown ml-1 shrink-0 self-center">
            <div tabindex="0" role="button" class="btn btn-ghost btn-xs btn-square">
              <i class="ph ph-plus text-sm"></i>
            </div>
            <ul tabindex="-1" class="dropdown-content menu menu-sm z-10 mt-1 w-48 rounded-box bg-base-200 p-1 shadow">
              <li><button onclick={() => createTabFromMenu('chat')}>New Claude chat</button></li>
              <li><button onclick={() => createTabFromMenu('query')}>New query</button></li>
            </ul>
          </div>
        {/snippet}
        {#snippet empty()}
          <div class="flex h-full items-center justify-center gap-2">
            <button class="btn btn-primary" onclick={() => topTabs.create('chat')}>New Claude chat</button>
            <button class="btn" onclick={() => topTabs.create('query')}>New query</button>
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
