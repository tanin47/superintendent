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

  const MIN_LEFT_WIDTH = 150;
  const MIN_MAIN_WIDTH = 200;

  let leftWidth = $state(250);
  let resizing = $state(false);

  function startResize(event: PointerEvent): void {
    resizing = true;
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  }

  function resize(event: PointerEvent): void {
    if (!resizing) return;
    const max = window.innerWidth - MIN_MAIN_WIDTH;
    leftWidth = Math.max(MIN_LEFT_WIDTH, Math.min(event.clientX, max));
  }

  function stopResize(): void {
    resizing = false;
  }
</script>

<div class="flex h-screen w-screen overflow-hidden" class:select-none={resizing} class:cursor-col-resize={resizing}>
  <aside class="shrink-0 overflow-auto bg-base-200" style:width="{leftWidth}px">
    <LeftPanel />
  </aside>

  <div
    class="w-1 shrink-0 cursor-col-resize bg-base-300"
    role="separator"
    aria-orientation="vertical"
    aria-valuenow={leftWidth}
    onpointerdown={startResize}
    onpointermove={resize}
    onpointerup={stopResize}
    onpointercancel={stopResize}
  ></div>

  <main class="min-w-0 flex-1 overflow-hidden">
    <Tabs />
  </main>
</div>
