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
  const MIN_TOP_HEIGHT = 100;
  const MIN_BOTTOM_HEIGHT = 50;

  let leftWidth = $state(250);
  let bottomHeight = $state(Math.round(window.innerHeight / 2));
  let resizing = $state<'left' | 'bottom' | null>(null);

  function startResize(event: PointerEvent, target: 'left' | 'bottom'): void {
    resizing = target;
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
  }

  function resize(event: PointerEvent): void {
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
  }
</script>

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
    aria-orientation="vertical"
    aria-valuenow={leftWidth}
    onpointerdown={(event) => startResize(event, 'left')}
    onpointermove={resize}
    onpointerup={stopResize}
    onpointercancel={stopResize}
  ></div>

  <div class="flex min-w-0 flex-1 flex-col">
    <main class="min-h-0 flex-1 overflow-hidden">
      <Tabs />
    </main>

    <div
      class="h-1 shrink-0 cursor-row-resize bg-base-300"
      role="separator"
      aria-orientation="horizontal"
      aria-valuenow={bottomHeight}
      onpointerdown={(event) => startResize(event, 'bottom')}
      onpointermove={resize}
      onpointerup={stopResize}
      onpointercancel={stopResize}
    ></div>

    <section class="shrink-0 overflow-auto bg-base-200" style:height="{bottomHeight}px"></section>
  </div>
</div>
