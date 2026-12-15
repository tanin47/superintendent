<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { Tab, TabStore } from './tabStore.svelte';
  import ConfirmDialog from './ConfirmDialog.svelte';
  import QueryTab from './tabs/QueryTab.svelte';
  import ResultTab from './tabs/ResultTab.svelte';
  import { findDatabase } from './databaseStore.svelte';
  import { pivotEnabled, resultView } from './chartStore.svelte';

  let {
    store,
    placement = 'top',
    leading,
    actions,
    empty,
    titleBar = false,
  }: { store: TabStore; placement?: 'top' | 'bottom'; leading?: Snippet; actions?: Snippet; empty?: Snippet; titleBar?: boolean } = $props();

  let scroller: HTMLDivElement;
  let bar: HTMLDivElement;
  let fadeLeft = $state(false);
  let fadeRight = $state(false);

  function updateFades(): void {
    fadeLeft = scroller.scrollLeft > 0;
    fadeRight = scroller.scrollLeft + scroller.clientWidth < scroller.scrollWidth - 1;
  }

  function scrollWithWheel(event: WheelEvent): void {
    if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    scroller.scrollLeft += event.deltaY;
  }

  $effect(() => {
    const observer = new ResizeObserver(updateFades);
    observer.observe(scroller);
    return () => observer.disconnect();
  });

  $effect(() => {
    void store.tabs.length;
    const active = scroller.querySelector(`[data-tab-id="${store.activeId}"]`);
    active?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    updateFades();
  });

  let closing = $state<Tab[]>([]);
  const unsaved = $derived(closing.filter((tab) => tab.dirty));

  function closeTabs(tabs: Tab[]): void {
    for (const tab of tabs) store.close(tab.id);
  }

  function requestClose(tabs: Tab[]): void {
    if (tabs.some((tab) => tab.dirty)) closing = tabs;
    else closeTabs(tabs);
  }

  let menu = $state<{ tab: Tab; x: number; y: number } | null>(null);
  let menuElement = $state<HTMLUListElement>();
  const closable = $derived(store.tabs.filter((tab) => !tab.pinned));
  const others = $derived(closable.filter((tab) => tab.id !== menu?.tab.id));

  $effect(() => {
    if (!menu || !menuElement) return;
    const { width, height } = menuElement.getBoundingClientRect();
    menuElement.style.left = `${Math.max(0, Math.min(menu.x, window.innerWidth - width - 4))}px`;
    menuElement.style.top = `${menu.y + height > window.innerHeight ? Math.max(0, menu.y - height) : menu.y}px`;
  });

  function choose(action: (tab: Tab) => void): void {
    const tab = menu?.tab;
    menu = null;
    if (tab) action(tab);
  }

  function closeMenuOnOutsideClick(event: MouseEvent): void {
    if (menu && !menuElement?.contains(event.target as Node)) menu = null;
  }

  const TAB_DRAG_TYPE = 'application/x-super-tab';
  let dragging = $state<Tab | null>(null);
  let dropIndex = $state<number | null>(null);
  const showDrop = $derived.by(() => {
    if (!dragging || dropIndex === null) return null;
    const from = store.tabs.indexOf(dragging);
    return dropIndex === from || dropIndex === from + 1 ? null : dropIndex;
  });

  function startDrag(event: DragEvent, tab: Tab): void {
    if (!event.dataTransfer) return;
    event.dataTransfer.setData(TAB_DRAG_TYPE, String(tab.id));
    event.dataTransfer.effectAllowed = 'move';
    dragging = tab;
    menu = null;
  }

  function dragOver(event: DragEvent): void {
    if (!dragging || !event.dataTransfer?.types.includes(TAB_DRAG_TYPE)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    let index = 0;
    for (const element of scroller.querySelectorAll<HTMLElement>('[data-tab-id]')) {
      const rect = element.getBoundingClientRect();
      if (event.clientX > rect.left + rect.width / 2) index++;
    }
    const pinned = store.tabs.filter((tab) => tab.pinned).length;
    dropIndex = dragging.pinned ? Math.min(index, pinned) : Math.max(index, pinned);
  }

  function drop(event: DragEvent): void {
    if (!dragging || dropIndex === null) return;
    event.preventDefault();
    const from = store.tabs.indexOf(dragging);
    store.move(dragging.id, dropIndex > from ? dropIndex - 1 : dropIndex);
    endDrag();
  }

  function endDrag(): void {
    dragging = null;
    dropIndex = null;
  }

  function tooltip(title: string, database: string | null): string {
    return database === null ? title : `${title} · ${database}`;
  }
</script>

<svelte:window onmousedown={closeMenuOnOutsideClick} onkeydown={(event) => event.key === 'Escape' && (menu = null)} onblur={() => (menu = null)} onresize={() => (menu = null)} />

<div
  class="flex h-full {placement === 'top'
    ? 'flex-col'
    : 'flex-col-reverse'}"
>
  <div
    bind:this={bar}
    class="relative z-20 flex min-h-8 shrink-0 bg-(--tab-bar) {placement === 'top' ? 'items-end' : 'items-start'}"
    class:app-drag={titleBar && !dragging}
    ondragover={dragOver}
    ondragleave={(event) => !bar.contains(event.relatedTarget as Node) && (dropIndex = null)}
    ondrop={drop}
  >
    {@render leading?.()}
    <div
      bind:this={scroller}
      role="tablist"
      class="tab-scroller tabs tabs-sm min-w-0 flex-nowrap gap-2 pr-2 {placement === 'top' ? 'tab-scroller-flipped items-end' : 'items-start'}"
      class:tab-scroller-fade-left={fadeLeft}
      class:tab-scroller-fade-right={fadeRight}
      onscroll={() => {
        menu = null;
        updateFades();
      }}
      onwheel={scrollWithWheel}
    >
      {#each store.tabs as tab, index (tab.id)}
        <div
          role="tab"
          tabindex="0"
          draggable="true"
          data-tab-id={tab.id}
          title={tooltip(tab.title, tab.database)}
          class="tab relative min-w-22.5 shrink-0 select-none justify-start gap-1 whitespace-nowrap border-0 py-0 text-xs [--tab-radius-limit:0] {tab.id === store.activeId ? 'bg-(--tab-surface)' : ''}"
          class:tab-active={tab.id === store.activeId}
          class:source-database={tab.database !== null}
          class:opacity-40={dragging === tab}
          class:tab-drop-before={showDrop === index}
          class:tab-drop-after={showDrop === store.tabs.length && index === store.tabs.length - 1}
          style:--source-hue={findDatabase(tab.database)?.hue}
          ondragstart={(event) => startDrag(event, tab)}
          ondragend={endDrag}
          onclick={() => {
            store.activeId = tab.id;
            if (tab.kind === 'query') tab.focusEditor = true;
          }}
          onkeydown={(event) => event.key === 'Enter' && (store.activeId = tab.id)}
          onauxclick={(event) => event.button === 1 && !tab.pinned && requestClose([tab])}
          oncontextmenu={(event) => {
            event.preventDefault();
            menu = { tab, x: event.clientX, y: event.clientY };
          }}
        >
          {#key tab.flashes}
            {#if tab.flashes > 0}
              <span class="tab-flash pointer-events-none absolute inset-0" data-testid="tab-flash" data-flashes={tab.flashes}></span>
            {/if}
          {/key}
          {#if tab.kind === 'result' && tab.result}
            <i
              class="ph {tab.result.type === 'csv' ? 'ph-file-csv' : 'ph-file-sql'} shrink-0 text-sm {tab.database !== null
                ? 'text-source'
                : tab.result.type === 'csv'
                  ? 'text-success'
                  : 'text-info'}"
            ></i>
          {:else if tab.database !== null}
            <i class="ph ph-database shrink-0 text-sm text-source"></i>
          {/if}
          <span class="flex-1" data-testid="tab-title">{tab.title}</span>
          {#if tab.pinned}
            {#if tab.dirty}
              <span class="size-2 shrink-0 rounded-full bg-base-content/60" data-testid="tab-dirty"></span>
            {/if}
            <button
              class="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-full text-xs opacity-60 hover:opacity-100"
              data-testid="tab-unpin"
              onclick={(event) => {
                event.stopPropagation();
                store.togglePin(tab.id);
              }}
            >
              <i class="ph ph-push-pin text-xs"></i>
            </button>
          {:else}
            <button
              class="group/close flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-full text-xs"
              data-testid="tab-close"
              onclick={(event) => {
                event.stopPropagation();
                requestClose([tab]);
              }}
            >
              {#if tab.dirty}
                <span class="size-2 rounded-full bg-base-content/60 group-hover/close:hidden" data-testid="tab-dirty"></span>
                <i class="ph ph-x hidden text-xs group-hover/close:inline"></i>
              {:else}
                <i class="ph ph-x text-xs"></i>
              {/if}
            </button>
          {/if}
        </div>
      {/each}
    </div>
    {@render actions?.()}
  </div>

  <div class="min-h-0 flex-1 overflow-hidden bg-(--tab-surface)">
    {#each store.tabs as tab (tab.id)}
      <div
        class="h-full w-full bg-(--tab-surface)"
        class:hidden={tab.id !== store.activeId}
        class:source-database={tab.database !== null}
        style:--source-hue={findDatabase(tab.database)?.hue}
      >
        {#if tab.kind === 'query'}
          <QueryTab {tab} />
        {:else if tab.result}
          <ResultTab
            result={tab.result}
            database={tab.database}
            active={tab.id === store.activeId}
            bind:selection={tab.selection}
            bind:revealSelection={tab.revealSelection}
            view={resultView(tab.database, tab.result.name)}
            pivoted={pivotEnabled(tab.database, tab.result.name)}
            onchange={(result) => (tab.result = result)}
          />
        {:else}
          <div class="flex h-full items-center justify-center text-xs opacity-60">No result</div>
        {/if}
      </div>
    {/each}
    {#if store.tabs.length === 0}
      {@render empty?.()}
    {/if}
  </div>
</div>

{#if menu}
  <ul
    bind:this={menuElement}
    class="menu menu-sm fixed z-50 w-44 rounded-box border border-base-content/10 bg-base-200 p-1 shadow-lg"
    data-testid="tab-menu"
    oncontextmenu={(event) => event.preventDefault()}
  >
    <li>
      <button onclick={() => choose((tab) => store.togglePin(tab.id))}>
        <i class="ph {menu.tab.pinned ? 'ph-push-pin-slash' : 'ph-push-pin'} text-sm"></i>
        {menu.tab.pinned ? 'Unpin tab' : 'Pin tab'}
      </button>
    </li>
    <li class:menu-disabled={others.length === 0}>
      <button
        disabled={others.length === 0}
        onclick={() =>
          choose((tab) => {
            store.activeId = tab.id;
            requestClose(closable.filter((candidate) => candidate.id !== tab.id));
          })}
      >
        <i class="ph ph-x text-sm"></i>
        Close other tabs
      </button>
    </li>
    <li class:menu-disabled={closable.length === 0}>
      <button disabled={closable.length === 0} onclick={() => choose(() => requestClose(closable))}>
        <i class="ph ph-x-circle text-sm"></i>
        Close all tabs
      </button>
    </li>
  </ul>
{/if}

{#if closing.length > 0}
  {@const [tab] = closing}
  <ConfirmDialog
    title={closing.length === 1 ? `Close "${tab.title}"?` : `Close ${closing.length} tabs?`}
    message={closing.length > 1
      ? unsaved.length === 1
        ? `"${unsaved[0].title}" has SQL that hasn't run since it was last edited. Closing the tabs discards it.`
        : `${unsaved.length} of these tabs have SQL that hasn't run since it was last edited. Closing the tabs discards it.`
      : tab.executedSql === ''
        ? "This SQL hasn't run yet, so it isn't saved anywhere. Closing the tab discards it."
        : 'The SQL changed since it last ran. Closing the tab discards the changes.'}
    confirmLabel="Discard and close"
    onconfirm={() => {
      closeTabs(closing);
      closing = [];
    }}
    onclose={() => (closing = [])}
  />
{/if}
