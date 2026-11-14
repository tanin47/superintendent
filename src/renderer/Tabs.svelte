<script lang="ts">
  type TabKind = 'chat' | 'query';
  type Tab = { id: number; kind: TabKind; title: string };

  const KIND_LABELS: Record<TabKind, string> = { chat: 'Chat', query: 'Query' };

  let nextId = 1;
  const kindCounts: Record<TabKind, number> = { chat: 0, query: 0 };
  let tabs = $state<Tab[]>([makeTab('query')]);
  let activeId = $state(tabs[0].id);

  function makeTab(kind: TabKind): Tab {
    kindCounts[kind] += 1;
    return { id: nextId++, kind, title: `${KIND_LABELS[kind]} ${kindCounts[kind]}` };
  }

  function createTab(kind: TabKind): void {
    const tab = makeTab(kind);
    tabs.push(tab);
    activeId = tab.id;
  }

  function createTabFromMenu(kind: TabKind): void {
    createTab(kind);
    (document.activeElement as HTMLElement | null)?.blur();
  }

  function closeTab(id: number): void {
    const index = tabs.findIndex((tab) => tab.id === id);
    tabs.splice(index, 1);
    if (activeId === id && tabs.length > 0) {
      activeId = tabs[Math.min(index, tabs.length - 1)].id;
    }
  }

  const activeTab = $derived(tabs.find((tab) => tab.id === activeId));
</script>

<div class="flex h-full flex-col [--tab-surface:color-mix(in_oklch,var(--color-base-100),var(--color-base-content)_6%)]">
  <div class="flex h-8 shrink-0 items-end bg-base-300">
    <div class="flex min-w-0 items-end overflow-x-auto">
      <div role="tablist" class="tabs tabs-lift tabs-sm flex-nowrap">
        {#each tabs as tab (tab.id)}
          <div
            role="tab"
            tabindex="0"
            class="tab gap-1 whitespace-nowrap pl-3 pr-1 [--tab-bg:var(--tab-surface)]"
            class:tab-active={tab.id === activeId}
            aria-selected={tab.id === activeId}
            onclick={() => (activeId = tab.id)}
            onkeydown={(event) => event.key === 'Enter' && (activeId = tab.id)}
            onauxclick={(event) => event.button === 1 && closeTab(tab.id)}
          >
            {tab.title}
            <button
              class="flex size-5 cursor-pointer items-center justify-center rounded-full text-xs"
              aria-label="Close {tab.title}"
              onclick={(event) => {
                event.stopPropagation();
                closeTab(tab.id);
              }}
            >
              <i class="ph ph-x text-xs"></i>
            </button>
          </div>
        {/each}
      </div>
    </div>
    <div class="dropdown ml-1 shrink-0 self-center">
      <div tabindex="0" role="button" class="btn btn-ghost btn-xs btn-square" aria-label="New tab"><i class="ph ph-plus text-sm"></i></div>
      <ul tabindex="-1" class="dropdown-content menu menu-sm z-10 mt-1 w-48 rounded-box bg-base-200 p-1 shadow">
        <li><button onclick={() => createTabFromMenu('chat')}>New Claude chat</button></li>
        <li><button onclick={() => createTabFromMenu('query')}>New query</button></li>
      </ul>
    </div>
  </div>

  <div class="min-h-0 flex-1 overflow-auto bg-(--tab-surface) p-4">
    {#if activeTab}
      {activeTab.kind === 'chat' ? 'Claude chat' : 'Query editor'}: {activeTab.title}
    {:else}
      <div class="flex h-full items-center justify-center gap-2">
        <button class="btn btn-primary" onclick={() => createTab('chat')}>New Claude chat</button>
        <button class="btn" onclick={() => createTab('query')}>New query</button>
      </div>
    {/if}
  </div>
</div>
