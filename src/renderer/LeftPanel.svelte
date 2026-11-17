<script lang="ts">
  import CsvImportDialog from './CsvImportDialog.svelte';
  import RenameDialog from './RenameDialog.svelte';
  import type { QueryResult } from '../common/types';
  import { bottomTabs, topTabs } from './tabStore.svelte';
  import { deleteQuery, queries, renameQuery, type SavedQuery } from './queryStore.svelte';

  type Database = { name: string; tables: string[] };

  let databases = $state<Database[]>([
    { name: 'analytics', tables: ['events', 'sessions', 'page_views'] },
    { name: 'shop', tables: ['customers', 'orders', 'order_items', 'products'] },
    { name: 'staging', tables: ['imports', 'raw_orders'] },
  ]);

  let csvFiles = $state<string[]>([]);
  let filesToImport = $state<File[]>([]);

  let fileInput: HTMLInputElement;

  type ItemKind = 'table' | 'query';
  type ItemMenu = { kind: ItemKind; name: string; left: number; top: number };

  const ITEM_MENU_WIDTH = 144;
  const ITEM_MENU_HEIGHT = 80;

  let itemMenu = $state<ItemMenu | null>(null);

  function isItemMenuOpen(menu: ItemMenu | null, kind: ItemKind, name: string): boolean {
    return menu !== null && menu.kind === kind && menu.name === name;
  }

  function toggleItemMenu(event: MouseEvent, kind: ItemKind, name: string): void {
    event.stopPropagation();
    if (isItemMenuOpen(itemMenu, kind, name)) {
      itemMenu = null;
      return;
    }
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const fitsBelow = rect.bottom + 4 + ITEM_MENU_HEIGHT <= window.innerHeight;
    itemMenu = {
      kind,
      name,
      left: Math.max(8, Math.min(rect.left, window.innerWidth - ITEM_MENU_WIDTH - 8)),
      top: fitsBelow ? rect.bottom + 4 : rect.top - 4 - ITEM_MENU_HEIGHT,
    };
  }

  function closeItemMenuOnOutsideClick(event: MouseEvent): void {
    if (itemMenu === null) return;
    if (event.target instanceof Element && event.target.closest('[data-item-menu], [data-item-menu-trigger]')) return;
    itemMenu = null;
  }

  let renamingItem = $state<{ kind: ItemKind; name: string } | null>(null);

  function renameItem(): void {
    if (itemMenu === null) return;
    renamingItem = { kind: itemMenu.kind, name: itemMenu.name };
    itemMenu = null;
  }

  async function renameTable(kind: ItemKind, from: string, to: string): Promise<void> {
    await window.electron.renameTable(from, to);

    if (kind === 'table') {
      const index = csvFiles.indexOf(from);
      if (index !== -1) csvFiles[index] = to;
    } else {
      renameQuery(from, to);
    }

    const queryTab = topTabs.tabs.find((tab) => tab.kind === 'query' && tab.queryName === from);
    if (queryTab) {
      queryTab.title = to;
      queryTab.queryName = to;
    }

    const resultTab = bottomTabs.find('result', from);
    if (resultTab) {
      resultTab.title = to;
      const result = resultTab.result;
      if (result) {
        try {
          resultTab.result = await window.electron.queryTable(
            to,
            result.type,
            result.filters.map(({ name, op, value }) => ({ name, op, value })),
            result.sorts.map(({ name, direction }) => ({ name, direction })),
          );
        } catch (error) {
          console.error(error);
          resultTab.result = { ...result, name: to };
        }
      }
    }
  }

  let deletingItem = $state<{ kind: ItemKind; name: string } | null>(null);
  let deleteError = $state<string | null>(null);

  function isDeleting(item: { kind: ItemKind; name: string } | null, kind: ItemKind, name: string): boolean {
    return item !== null && item.kind === kind && item.name === name;
  }

  async function deleteItem(): Promise<void> {
    if (itemMenu === null || deletingItem !== null) return;
    const { kind, name } = itemMenu;
    itemMenu = null;
    deletingItem = { kind, name };
    deleteError = null;
    try {
      await window.electron.deleteTable(name);

      if (kind === 'table') {
        const index = csvFiles.indexOf(name);
        if (index !== -1) csvFiles.splice(index, 1);
      } else {
        deleteQuery(name);
      }

      const queryTab = topTabs.tabs.find((tab) => tab.kind === 'query' && tab.queryName === name);
      if (queryTab) topTabs.close(queryTab.id);

      const resultTab = bottomTabs.find('result', name);
      if (resultTab) bottomTabs.close(resultTab.id);
    } catch (error) {
      console.error(error);
      deleteError = error instanceof Error ? error.message : String(error);
    } finally {
      deletingItem = null;
    }
  }

  async function openQuery(query: SavedQuery): Promise<void> {
    const queryTab = topTabs.find('query', query.name);
    if (queryTab) {
      topTabs.activeId = queryTab.id;
    } else {
      topTabs.add('query', query.name, { sql: query.sql, queryName: query.name });
    }

    if (bottomTabs.has('result', query.name)) {
      bottomTabs.open('result', query.name, null);
      return;
    }
    try {
      bottomTabs.open('result', query.name, await window.electron.queryTable(query.name, 'query', [], []));
    } catch (error) {
      console.error(error);
    }
  }

  function addCsvFiles(event: Event): void {
    const input = event.currentTarget as HTMLInputElement;
    filesToImport = Array.from(input.files ?? []);
    input.value = '';
  }

  function addImportedCsv(result: QueryResult): void {
    if (!csvFiles.includes(result.name)) {
      csvFiles.push(result.name);
    }
    bottomTabs.open('result', result.name, result);
  }

  async function openCsv(name: string): Promise<void> {
    if (bottomTabs.has('result', name)) {
      bottomTabs.open('result', name, null);
      return;
    }
    const result = await window.electron.queryTable(name, 'csv', [], []);
    bottomTabs.open('result', name, result);
  }
</script>

<svelte:window
  onmousedown={closeItemMenuOnOutsideClick}
  onkeydown={(event) => event.key === 'Escape' && (itemMenu = null)}
  onresize={() => (itemMenu = null)}
/>

{#snippet itemMenuTrigger(kind: ItemKind, name: string)}
  {#if isDeleting(deletingItem, kind, name)}
    <span class="loading loading-spinner loading-xs shrink-0 opacity-70"></span>
  {:else}
    <button
      data-item-menu-trigger
      class="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded hover:bg-base-content/10 {isItemMenuOpen(itemMenu, kind, name)
        ? 'opacity-100'
        : 'opacity-0 group-hover:opacity-60 hover:opacity-100'}"
      onclick={(event) => toggleItemMenu(event, kind, name)}
    >
      <i class="ph ph-dots-three text-base"></i>
    </button>
  {/if}
{/snippet}

<div class="flex flex-col gap-3 py-2">
  <section>
    <div class="flex items-center justify-between pl-4 pr-2">
      <h2 class="text-xs font-semibold uppercase tracking-wide opacity-60">Databases</h2>
      <button class="flex size-6 cursor-pointer items-center justify-center opacity-60 hover:opacity-100">
        <i class="ph ph-plus text-base"></i>
      </button>
    </div>
    <ul class="menu menu-sm w-full py-0">
      {#each databases as database (database.name)}
        <li>
          <details>
            <summary class="min-w-0">
              <i class="ph ph-database shrink-0 text-base text-warning"></i>
              <span class="truncate">{database.name}</span>
            </summary>
            <ul>
              {#each database.tables as table (table)}
                <li>
                  <button class="min-w-0">
                    <i class="ph ph-table shrink-0 text-base opacity-60"></i>
                    <span class="truncate">{table}</span>
                  </button>
                </li>
              {/each}
            </ul>
          </details>
        </li>
      {:else}
        <li class="menu-disabled"><span>No databases</span></li>
      {/each}
    </ul>
  </section>

  <section>
    <div class="flex h-6 items-center pl-4 pr-2">
      <h2 class="text-xs font-semibold uppercase tracking-wide opacity-60">Tables</h2>
    </div>
    <div class="pl-4 pr-2">
      <button
        class="flex h-6 cursor-pointer items-center gap-1 text-xs text-success opacity-80 hover:opacity-100"
        onclick={() => fileInput.click()}
      >
        <i class="ph ph-plus text-xs"></i>
        Import CSV
      </button>
      <input bind:this={fileInput} type="file" accept=".csv,text/csv" multiple hidden onchange={addCsvFiles} />
      {#if filesToImport.length > 0}
        <CsvImportDialog
          files={filesToImport}
          existingTables={csvFiles}
          onimported={addImportedCsv}
          onclose={() => (filesToImport = [])}
        />
      {/if}
    </div>
    <ul class="menu menu-sm w-full py-0">
      {#each csvFiles as file (file)}
        <li>
          <div class="group min-w-0 cursor-pointer pr-1" onclick={() => openCsv(file)}>
            <i class="ph ph-table shrink-0 text-base text-success"></i>
            <span class="min-w-0 flex-1 truncate">{file}</span>
            {@render itemMenuTrigger('table', file)}
          </div>
        </li>
      {:else}
        <li class="menu-disabled"><span>No tables</span></li>
      {/each}
    </ul>
  </section>

  <section>
    <div class="flex h-6 items-center pl-4 pr-2">
      <h2 class="text-xs font-semibold uppercase tracking-wide opacity-60">Queries</h2>
    </div>
    <ul class="menu menu-sm w-full py-0">
      {#each queries as query (query.name)}
        <li>
          <div class="group min-w-0 cursor-pointer pr-1" onclick={() => openQuery(query)}>
            <i class="ph ph-file-sql shrink-0 text-base text-info"></i>
            <span class="min-w-0 flex-1 truncate">{query.name}</span>
            {@render itemMenuTrigger('query', query.name)}
          </div>
        </li>
      {:else}
        <li class="menu-disabled"><span>No queries</span></li>
      {/each}
    </ul>
  </section>
</div>

{#if itemMenu}
  <ul
    data-item-menu
    class="menu menu-sm fixed z-50 rounded-box bg-base-300 p-1 shadow-lg"
    style:left="{itemMenu.left}px"
    style:top="{itemMenu.top}px"
    style:width="{ITEM_MENU_WIDTH}px"
  >
    <li>
      <button onclick={renameItem}>
        <i class="ph ph-pencil-simple text-base"></i>
        Rename
      </button>
    </li>
    <li>
      <button class="text-error" onclick={deleteItem}>
        <i class="ph ph-trash text-base"></i>
        Delete
      </button>
    </li>
  </ul>
{/if}

{#if renamingItem}
  {@const item = renamingItem}
  <RenameDialog
    label={item.kind === 'table' ? 'table' : 'query'}
    name={item.name}
    onrename={(newName) => renameTable(item.kind, item.name, newName)}
    onclose={() => (renamingItem = null)}
  />
{/if}

{#if deleteError}
  <div class="fixed bottom-3 left-3 z-50 flex w-80 items-start gap-2 rounded-box bg-base-300 p-3 text-xs shadow-lg">
    <i class="ph ph-warning-circle shrink-0 text-base text-error"></i>
    <textarea
      class="textarea textarea-xs h-20 min-w-0 flex-1 resize-none overflow-auto whitespace-pre font-mono text-error"
      wrap="off"
      readonly
      value={deleteError}
    ></textarea>
    <button class="flex size-5 shrink-0 cursor-pointer items-center justify-center opacity-60 hover:opacity-100" onclick={() => (deleteError = null)}>
      <i class="ph ph-x text-sm"></i>
    </button>
  </div>
{/if}
