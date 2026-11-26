<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { TabStore } from './tabStore.svelte';
  import QueryTab from './tabs/QueryTab.svelte';
  import ResultTab from './tabs/ResultTab.svelte';
  import { findDatabase } from './databaseStore.svelte';

  let {
    store,
    placement = 'top',
    leading,
    actions,
    empty,
    titleBar = false,
  }: { store: TabStore; placement?: 'top' | 'bottom'; leading?: Snippet; actions?: Snippet; empty?: Snippet; titleBar?: boolean } = $props();

  let scroller: HTMLDivElement;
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

  function tooltip(title: string, database: string | null): string {
    return database === null ? title : `${title} · ${database}`;
  }
</script>

<div
  class="flex h-full {placement === 'top'
    ? 'flex-col'
    : 'flex-col-reverse'}"
>
  <div class="relative z-20 flex min-h-8 shrink-0 bg-(--tab-bar) {placement === 'top' ? 'items-end' : 'items-start'}" class:app-drag={titleBar}>
    {@render leading?.()}
    <div
      bind:this={scroller}
      role="tablist"
      class="tab-scroller tabs tabs-sm min-w-0 flex-nowrap gap-2 pr-2 {placement === 'top' ? 'tab-scroller-flipped items-end' : 'items-start'}"
      class:tab-scroller-fade-left={fadeLeft}
      class:tab-scroller-fade-right={fadeRight}
      onscroll={updateFades}
      onwheel={scrollWithWheel}
    >
      {#each store.tabs as tab (tab.id)}
        <div
          role="tab"
          tabindex="0"
          data-tab-id={tab.id}
          title={tooltip(tab.title, tab.database)}
          class="tab min-w-22.5 max-w-50 shrink justify-start gap-1 whitespace-nowrap border-0 py-0 text-xs [--tab-radius-limit:0] {tab.id === store.activeId ? 'bg-(--tab-surface)' : ''}"
          class:tab-active={tab.id === store.activeId}
          class:source-database={tab.database !== null}
          style:--source-hue={findDatabase(tab.database)?.hue}
          onclick={() => {
            store.activeId = tab.id;
            if (tab.kind === 'query') tab.focusEditor = true;
          }}
          onkeydown={(event) => event.key === 'Enter' && (store.activeId = tab.id)}
          onauxclick={(event) => event.button === 1 && store.close(tab.id)}
        >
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
          <span class="min-w-0 flex-1 truncate">{tab.title}</span>
          <button
            class="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-full text-xs"
            onclick={(event) => {
              event.stopPropagation();
              store.close(tab.id);
            }}
          >
            <i class="ph ph-x text-xs"></i>
          </button>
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
