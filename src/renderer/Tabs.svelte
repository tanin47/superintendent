<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { TabStore } from './tabStore.svelte';
  import ChatTab from './tabs/ChatTab.svelte';
  import QueryTab from './tabs/QueryTab.svelte';
  import ResultTab from './tabs/ResultTab.svelte';

  let {
    store,
    placement = 'top',
    actions,
    empty,
  }: { store: TabStore; placement?: 'top' | 'bottom'; actions?: Snippet; empty?: Snippet } = $props();
</script>

<div
  class="flex h-full {placement === 'top'
    ? 'flex-col'
    : 'flex-col-reverse'}"
>
  <div class="flex h-8 shrink-0 bg-(--tab-bar) {placement === 'top' ? 'items-end' : 'items-start'}">
    <div class="flex min-w-0 {placement === 'top' ? 'items-end' : 'items-start'}">
      <div role="tablist" class="tabs tabs-sm flex-nowrap pr-2 gap-2">
        {#each store.tabs as tab (tab.id)}
          <div
            role="tab"
            tabindex="0"
            class="tab gap-1 whitespace-nowrap border-0 py-0 [--tab-radius-limit:0] {tab.id === store.activeId ? 'bg-(--tab-surface)' : ''}"
            class:tab-active={tab.id === store.activeId}
            onclick={() => (store.activeId = tab.id)}
            onkeydown={(event) => event.key === 'Enter' && (store.activeId = tab.id)}
            onauxclick={(event) => event.button === 1 && store.close(tab.id)}
          >
            {tab.title}
            <button
              class="flex size-5 cursor-pointer items-center justify-center rounded-full text-xs"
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
    </div>
    {@render actions?.()}
  </div>

  <div class="min-h-0 flex-1 overflow-hidden bg-(--tab-surface)">
    {#each store.tabs as tab (tab.id)}
      <div class="h-full w-full" class:hidden={tab.id !== store.activeId}>
        {#if tab.kind === 'query'}
          <QueryTab {tab} />
        {:else if tab.kind === 'chat'}
          <ChatTab />
        {:else if tab.result}
          <ResultTab result={tab.result} onchange={(result) => (tab.result = result)} />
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
