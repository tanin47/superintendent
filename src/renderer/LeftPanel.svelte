<script lang="ts">
  import CsvImportDialog from './CsvImportDialog.svelte';
  import RenameDialog from './RenameDialog.svelte';
  import AddDatabaseDialog from './AddDatabaseDialog.svelte';
  import UnsavedChangesDialog from './UnsavedChangesDialog.svelte';
  import { workspace, workspaceName } from './workspaceStore.svelte';
  import { isWorkspaceFile, openWorkspace, saveWorkspace } from './workspaceFile.svelte';
  import type { MenuCommand } from '../preload';
  import { shortcutLabel } from './shortcuts';
  import type { QueryResult } from '../common/types';
  import { bottomTabs, topTabs } from './tabStore.svelte';
  import { deleteQuery, queries, renameQuery, type SavedQuery } from './queryStore.svelte';
  import { csvTables, deleteCsvTable, renameCsvTable, saveCsvTable, type CsvTable } from './tableStore.svelte';
  import {
    DATABASE_HUES,
    ENGINES,
    databases,
    deleteDatabaseQuery,
    deleteStoreResult,
    disconnectDatabase,
    findDatabase,
    openDatabaseTable,
    refreshDatabase,
    setDatabaseHue,
    renameDatabaseQuery,
    renameStoreResult,
    requeryStoreResult,
    runDatabaseQuery,
    type DatabaseQuery,
  } from './databaseStore.svelte';

  const csvFiles = $derived(csvTables.map((table) => table.name));
  let addingDatabase = $state(false);
  let editingDatabase = $state<string | null>(null);
  let filesToImport = $state<string[]>([]);

  let fileInput: HTMLInputElement;

  type ItemKind = 'table' | 'query' | 'database';
  type ItemMenu = { kind: ItemKind; name: string; database: string | null; left: number; top: number };

  const ITEM_MENU_WIDTH = 184;

  function itemMenuHeight(kind: ItemKind): number {
    return kind === 'database' ? 172 : 80;
  }

  let itemMenu = $state<ItemMenu | null>(null);

  function isItemMenuOpen(menu: ItemMenu | null, kind: ItemKind, name: string, database: string | null = null): boolean {
    return menu !== null && menu.kind === kind && menu.name === name && menu.database === database;
  }

  function toggleItemMenu(event: MouseEvent, kind: ItemKind, name: string, database: string | null = null): void {
    event.stopPropagation();
    event.preventDefault();
    if (isItemMenuOpen(itemMenu, kind, name, database)) {
      itemMenu = null;
      return;
    }
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const height = itemMenuHeight(kind);
    const fitsBelow = rect.bottom + 4 + height <= window.innerHeight;
    itemMenu = {
      kind,
      name,
      database,
      left: Math.max(8, Math.min(rect.left, window.innerWidth - ITEM_MENU_WIDTH - 8)),
      top: fitsBelow ? rect.bottom + 4 : rect.top - 4 - height,
    };
  }

  function closeItemMenuOnOutsideClick(event: MouseEvent): void {
    if (itemMenu === null) return;
    if (event.target instanceof Element && event.target.closest('[data-item-menu], [data-item-menu-trigger]')) return;
    itemMenu = null;
  }

  type Item = { kind: ItemKind; name: string; database: string | null };

  let renamingItem = $state<Item | null>(null);

  function renameItem(): void {
    if (itemMenu === null) return;
    renamingItem = { kind: itemMenu.kind, name: itemMenu.name, database: itemMenu.database };
    itemMenu = null;
  }

  async function renameTable({ kind, database }: Item, from: string, to: string): Promise<void> {
    if (database !== null) {
      renameDatabaseQuery(database, from, to);
    } else {
      if (!renameStoreResult(null, from, to)) await window.electron.renameTable(from, to);
      if (kind === 'table') {
        renameCsvTable(from, to);
      } else {
        renameQuery(from, to);
      }
    }

    const queryTab = topTabs.tabs.find((tab) => tab.kind === 'query' && tab.queryName === from && tab.database === database);
    if (queryTab) {
      queryTab.title = to;
      queryTab.queryName = to;
    }

    const resultTab = bottomTabs.find('result', from, database);
    if (resultTab) {
      resultTab.title = to;
      const result = resultTab.result;
      if (result) {
        try {
          const filters = result.filters.map(({ name, op, value }) => ({ name, op, value }));
          const sorts = result.sorts.map(({ name, direction }) => ({ name, direction }));
          resultTab.result = await (requeryStoreResult(database, to, filters, sorts) ?? window.electron.queryTable(to, result.type, filters, sorts));
        } catch (error) {
          console.error(error);
          resultTab.result = { ...result, name: to };
        }
      }
    }
  }

  let busyItem = $state<Item | null>(null);
  let actionError = $state<string | null>(null);

  function isBusy(item: Item | null, kind: ItemKind, name: string, database: string | null): boolean {
    return item !== null && item.kind === kind && item.name === name && item.database === database;
  }

  async function deleteItem(): Promise<void> {
    if (itemMenu === null || busyItem !== null) return;
    const { kind, name, database } = itemMenu;
    itemMenu = null;
    busyItem = { kind, name, database };
    actionError = null;
    try {
      if (database !== null) {
        deleteDatabaseQuery(database, name);
      } else {
        if (!deleteStoreResult(null, name)) await window.electron.deleteTable(name);
        if (kind === 'table') {
          deleteCsvTable(name);
        } else {
          deleteQuery(name);
        }
      }

      const queryTab = topTabs.tabs.find((tab) => tab.kind === 'query' && tab.queryName === name && tab.database === database);
      if (queryTab) topTabs.close(queryTab.id);

      const resultTab = bottomTabs.find('result', name, database);
      if (resultTab) bottomTabs.close(resultTab.id);
    } catch (error) {
      console.error(error);
      actionError = error instanceof Error ? error.message : String(error);
    } finally {
      busyItem = null;
    }
  }

  async function withBusy(item: Item, action: () => Promise<void>): Promise<void> {
    if (busyItem !== null) return;
    busyItem = item;
    try {
      await action();
    } catch (error) {
      console.error(error);
      actionError = error instanceof Error ? error.message : String(error);
    } finally {
      busyItem = null;
    }
  }

  function refreshItem(database: string): void {
    itemMenu = null;
    void withBusy({ kind: 'database', name: database, database }, () => refreshDatabase(database));
  }

  function editItem(database: string): void {
    itemMenu = null;
    editingDatabase = database;
  }

  function disconnectItem(database: string): void {
    itemMenu = null;
    for (const store of [topTabs, bottomTabs]) {
      for (const tab of store.tabs.filter((tab) => tab.database === database)) store.close(tab.id);
    }
    disconnectDatabase(database);
  }

  async function openDbTable(database: string, table: string): Promise<void> {
    if (bottomTabs.has('result', table, database)) {
      bottomTabs.open('result', table, null, database);
      return;
    }
    await withBusy({ kind: 'table', name: table, database }, async () => {
      bottomTabs.open('result', table, await openDatabaseTable(database, table), database);
    });
  }

  async function openDbQuery(database: string, query: DatabaseQuery): Promise<void> {
    const queryTab = topTabs.find('query', query.name, database);
    if (queryTab) {
      topTabs.activeId = queryTab.id;
    } else {
      topTabs.add('query', query.name, { sql: query.sql, queryName: query.name, database });
    }

    if (bottomTabs.has('result', query.name, database)) {
      bottomTabs.open('result', query.name, null, database);
      return;
    }
    await withBusy({ kind: 'query', name: query.name, database }, async () => {
      bottomTabs.open('result', query.name, await runDatabaseQuery(database, query.sql, query.name), database);
    });
  }

  function describeTable(table: CsvTable): string {
    if (!table.origin) return table.name;
    return `${table.name}\nDownloaded from ${table.origin.database}.${table.origin.name} · ${table.origin.downloadedAt.toLocaleString()}`;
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
    importCsvPaths(Array.from(input.files ?? []).map((file) => window.electron.getPathForFile(file)));
    input.value = '';
  }

  function importCsvPaths(paths: string[]): void {
    const added = paths.filter((path) => !filesToImport.includes(path));
    if (added.length > 0) filesToImport = [...filesToImport, ...added];
  }

  let workspaceToOpen: string | null = null;
  let csvPathsAfterOpen: string[] = [];

  function openPaths(paths: string[]): void {
    const workspacePath = paths.find(isWorkspaceFile);
    const csvPaths = paths.filter((path) => !isWorkspaceFile(path));
    if (workspacePath === undefined) {
      importCsvPaths(csvPaths);
      return;
    }
    void requestOpenWorkspace(workspacePath, csvPaths);
  }

  $effect(() => window.electron.onOpenFiles(openPaths));

  let draggingFiles = $state(0);

  function hasFiles(event: DragEvent): boolean {
    return event.dataTransfer?.types.includes('Files') ?? false;
  }

  function onDragEnter(event: DragEvent): void {
    if (!hasFiles(event)) return;
    event.preventDefault();
    draggingFiles += 1;
  }

  function onDragOver(event: DragEvent): void {
    if (!hasFiles(event)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer!.dropEffect = 'copy';
  }

  function onDragLeave(event: DragEvent): void {
    if (!hasFiles(event)) return;
    draggingFiles = Math.max(0, draggingFiles - 1);
  }

  function onDrop(event: DragEvent): void {
    if (!hasFiles(event)) return;
    event.preventDefault();
    event.stopPropagation();
    draggingFiles = 0;
    const paths = Array.from(event.dataTransfer!.files).map((file) => window.electron.getPathForFile(file)).filter((path) => path !== '');
    if (paths.length > 0) openPaths(paths);
  }

  function addImportedCsv(result: QueryResult): void {
    saveCsvTable(result.name, result.columns.map((column) => column.name));
    bottomTabs.open('result', result.name, result);
  }

  let workspaceBusy = $state<'saving' | 'opening' | null>(null);
  let confirming = $state<'open' | 'close' | null>(null);

  $effect(() => window.electron.setWorkspaceState(workspace.path, workspace.dirty));

  $effect(() =>
    window.electron.onMenuCommand((command: MenuCommand) => {
      if (command === 'import-csv') fileInput.click();
      else if (command === 'open') void requestOpenWorkspace();
      else void runSaveWorkspace(command === 'save-as');
    }),
  );

  async function runSaveWorkspace(saveAs: boolean): Promise<boolean> {
    if (workspaceBusy !== null) return false;
    workspaceBusy = 'saving';
    actionError = null;
    try {
      return await saveWorkspace(saveAs);
    } catch (error) {
      console.error(error);
      actionError = error instanceof Error ? error.message : String(error);
      return false;
    } finally {
      workspaceBusy = null;
    }
  }

  async function runOpenWorkspace(): Promise<void> {
    const path = workspaceToOpen;
    const csvPaths = csvPathsAfterOpen;
    workspaceToOpen = null;
    csvPathsAfterOpen = [];
    if (workspaceBusy !== null) return;
    workspaceBusy = 'opening';
    actionError = null;
    try {
      await openWorkspace(path);
    } catch (error) {
      console.error(error);
      actionError = error instanceof Error ? error.message : String(error);
    } finally {
      workspaceBusy = null;
    }
    importCsvPaths(csvPaths);
  }

  async function requestOpenWorkspace(path: string | null = null, csvPaths: string[] = []): Promise<void> {
    if (workspaceBusy !== null) return;
    workspaceToOpen = path;
    csvPathsAfterOpen = csvPaths;
    if (workspace.dirty) {
      confirming = 'open';
      return;
    }
    await runOpenWorkspace();
  }

  let closeConfirmed = false;

  function confirmBeforeUnload(event: BeforeUnloadEvent): void {
    if (!workspace.dirty || closeConfirmed) return;
    event.preventDefault();
    event.returnValue = '';
    confirming = 'close';
  }

  function closeWindow(): void {
    closeConfirmed = true;
    window.close();
  }

  function takeConfirming(): 'open' | 'close' | null {
    const action = confirming;
    confirming = null;
    return action;
  }

  function continueAfterConfirm(action: 'open' | 'close' | null): void {
    if (action === 'open') void runOpenWorkspace();
    else if (action === 'close') closeWindow();
  }

  async function saveThenContinue(action: 'open' | 'close' | null): Promise<void> {
    if (action !== null && (await runSaveWorkspace(false))) continueAfterConfirm(action);
  }

  async function openCsv(name: string): Promise<void> {
    if (bottomTabs.has('result', name)) {
      bottomTabs.open('result', name, null);
      return;
    }
    const result = await (requeryStoreResult(null, name, [], []) ?? window.electron.queryTable(name, 'csv', [], []));
    bottomTabs.open('result', name, result);
  }
</script>

<svelte:window
  onbeforeunload={confirmBeforeUnload}
  ondragentercapture={onDragEnter}
  ondragovercapture={onDragOver}
  ondragleavecapture={onDragLeave}
  ondropcapture={onDrop}
  onmousedown={closeItemMenuOnOutsideClick}
  onkeydown={(event) => event.key === 'Escape' && (itemMenu = null)}
  onresize={() => (itemMenu = null)}
/>

{#snippet itemMenuTrigger(kind: ItemKind, name: string, database: string | null = null)}
  {#if isBusy(busyItem, kind, name, database)}
    <span class="loading loading-spinner loading-xs shrink-0 opacity-70"></span>
  {:else}
    <button
      data-item-menu-trigger
      class="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded hover:bg-base-content/10 {isItemMenuOpen(itemMenu, kind, name, database)
        ? 'opacity-100'
        : 'opacity-0 group-hover:opacity-60 hover:opacity-100'}"
      onclick={(event) => toggleItemMenu(event, kind, name, database)}
    >
      <i class="ph ph-dots-three text-base"></i>
    </button>
  {/if}
{/snippet}

<div class="flex flex-col gap-3 py-2">
  <section>
    <div class="flex items-center justify-between pl-4 pr-2">
      <h2 class="text-xs font-semibold uppercase tracking-wide text-[#F2DF74]">Databases</h2>
      <button
        class="flex size-6 cursor-pointer items-center justify-center opacity-60 hover:opacity-100"
        title="Add database"
        onclick={() => (addingDatabase = true)}
      >
        <i class="ph ph-plus text-base"></i>
      </button>
      {#if addingDatabase}
        <AddDatabaseDialog onclose={() => (addingDatabase = false)} />
      {/if}
      {#if editingDatabase !== null}
        <AddDatabaseDialog editing={editingDatabase} onclose={() => (editingDatabase = null)} />
      {/if}
    </div>
    <ul class="menu menu-sm w-full py-0">
      {#each databases as database (database.name)}
        <li style:--source-hue={database.hue}>
          <details>
            <summary class="group min-w-0 pr-1" title="{database.name} · {ENGINES[database.engine].label}">
              <i class="ph ph-database shrink-0 text-base text-source"></i>
              <span class="min-w-0 flex-1 truncate">{database.name}</span>
              {@render itemMenuTrigger('database', database.name, database.name)}
            </summary>
            <ul>
              {#each database.tables as table (table.name)}
                <li>
                  <div class="group min-w-0 cursor-pointer pr-1" title={table.name} onclick={() => openDbTable(database.name, table.name)}>
                    <i class="ph ph-table shrink-0 text-base text-source opacity-80"></i>
                    <span class="min-w-0 flex-1 truncate">{table.name}</span>
                    {#if isBusy(busyItem, 'table', table.name, database.name)}
                      <span class="loading loading-spinner loading-xs shrink-0 opacity-70"></span>
                    {/if}
                  </div>
                </li>
              {:else}
                <li class="menu-disabled"><span>No tables</span></li>
              {/each}
              {#if database.queries.length > 0}
                <li class="menu-title py-1 text-xs font-medium uppercase tracking-wide text-base-content opacity-50">Queries</li>
                {#each database.queries as query (query.name)}
                  <li>
                    <div class="group min-w-0 cursor-pointer pr-1" title={query.name} onclick={() => openDbQuery(database.name, query)}>
                      <i class="ph ph-file-sql shrink-0 text-base text-source opacity-80"></i>
                      <span class="min-w-0 flex-1 truncate">{query.name}</span>
                      {@render itemMenuTrigger('query', query.name, database.name)}
                    </div>
                  </li>
                {/each}
              {/if}
            </ul>
          </details>
        </li>
      {:else}
        <li class="menu-disabled"><span>No databases</span></li>
      {/each}
    </ul>
  </section>

  <section class="flex flex-col gap-2 border-t border-base-content/10 pt-3">
    <div class="flex h-6 items-center gap-1 pl-4 pr-2">
      <h2
        class="min-w-0 truncate text-xs font-semibold uppercase tracking-wide text-[#F2DF74]"
        title={workspace.path ?? 'Not saved yet'}
        data-testid="workspace-name"
      >
        {workspaceName(workspace.path)}
      </h2>
      {#if workspace.dirty}
        <span class="size-1.5 shrink-0 rounded-full bg-base-content opacity-60" title="Unsaved changes" data-testid="workspace-dirty"></span>
      {/if}
      <div class="ml-auto flex shrink-0 items-center">
        {#if workspaceBusy === 'opening'}
          <span class="flex size-6 items-center justify-center"><span class="loading loading-spinner loading-xs opacity-70"></span></span>
        {:else}
          <div class="tooltip tooltip-bottom tooltip-end z-10 flex" data-tip="Open workspace ({shortcutLabel('Mod', 'O')})">
            <button
              class="flex size-6 cursor-pointer items-center justify-center opacity-60 hover:opacity-100 disabled:cursor-default disabled:opacity-30"
              disabled={workspaceBusy !== null}
              onclick={() => requestOpenWorkspace()}
            >
              <i class="ph ph-folder-open text-base"></i>
            </button>
          </div>
        {/if}
        {#if workspaceBusy === 'saving'}
          <span class="flex size-6 items-center justify-center"><span class="loading loading-spinner loading-xs opacity-70"></span></span>
        {:else}
          <div class="tooltip tooltip-bottom tooltip-end z-10 flex" data-tip="Save workspace ({shortcutLabel('Mod', 'S')})">
            <button
              class="flex size-6 cursor-pointer items-center justify-center opacity-60 hover:opacity-100 disabled:cursor-default disabled:opacity-30"
              disabled={workspaceBusy !== null}
              onclick={() => runSaveWorkspace(false)}
            >
              <i class="ph ph-floppy-disk text-base"></i>
            </button>
          </div>
        {/if}
      </div>
    </div>

    <section>
      <div class="flex h-6 items-center pl-4 pr-2">
        <h3 class="text-xs font-medium uppercase tracking-wide opacity-50">Tables</h3>
      </div>
      <div class="pl-4 pr-2">
        <div class="tooltip tooltip-bottom tooltip-start z-10 flex w-fit" data-tip="Import CSV ({shortcutLabel('Mod', 'P')})">
          <button
            class="flex h-6 cursor-pointer items-center gap-1 text-xs text-success opacity-80 hover:opacity-100"
            onclick={() => fileInput.click()}
          >
            <i class="ph ph-plus text-xs"></i>
            Import CSV
          </button>
        </div>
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
        {#each csvTables as table (table.name)}
          <li>
            <div class="group min-w-0 cursor-pointer pr-1" title={describeTable(table)} onclick={() => openCsv(table.name)}>
              <i class="ph ph-file-csv shrink-0 text-base text-success"></i>
              <span class="min-w-0 flex-1 truncate">{table.name}</span>
              {@render itemMenuTrigger('table', table.name)}
            </div>
          </li>
        {:else}
          <li class="menu-disabled"><span>No tables</span></li>
        {/each}
      </ul>
    </section>

    <section>
      <div class="flex h-6 items-center pl-4 pr-2">
        <h3 class="text-xs font-medium uppercase tracking-wide opacity-50">Queries</h3>
      </div>
      <ul class="menu menu-sm w-full py-0">
        {#each queries as query (query.name)}
          <li>
            <div class="group min-w-0 cursor-pointer pr-1" title={query.name} onclick={() => openQuery(query)}>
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
    {#if itemMenu.kind === 'database'}
      {@const name = itemMenu.name}
      <li>
        <button onclick={() => refreshItem(name)}>
          <i class="ph ph-arrows-clockwise text-base"></i>
          Refresh schema
        </button>
      </li>
      {#if findDatabase(name)?.connection}
        <li>
          <button onclick={() => editItem(name)}>
            <i class="ph ph-pencil-simple text-base"></i>
            Edit
          </button>
        </li>
      {/if}
      <li class="menu-title pb-1 text-xs">Color</li>
      <li class="pointer-events-auto">
        <div class="flex gap-2 hover:bg-transparent">
          {#each DATABASE_HUES as hue (hue)}
            <button
              class="bg-source size-4 cursor-pointer rounded-full p-0 {findDatabase(name)?.hue === hue ? 'ring-2 ring-base-content ring-offset-2 ring-offset-base-300' : ''}"
              style:--source-hue={hue}
              onclick={() => setDatabaseHue(name, hue)}
            ></button>
          {/each}
        </div>
      </li>
      <li>
        <button class="text-error" onclick={() => disconnectItem(name)}>
          <i class="ph ph-trash text-base"></i>
          Remove
        </button>
      </li>
    {:else}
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
    {/if}
  </ul>
{/if}


{#if renamingItem}
  {@const item = renamingItem}
  <RenameDialog
    label={item.kind === 'table' ? 'table' : 'query'}
    name={item.name}
    onrename={(newName) => renameTable(item, item.name, newName)}
    onclose={() => (renamingItem = null)}
  />
{/if}

{#if confirming}
  <UnsavedChangesDialog
    name={workspaceName(workspace.path)}
    message={confirming === 'open'
      ? 'Opening another workspace replaces the current one. Unsaved changes will be lost.'
      : 'Closing the window discards the workspace. Unsaved changes will be lost.'}
    onsave={() => void saveThenContinue(takeConfirming())}
    ondiscard={() => continueAfterConfirm(takeConfirming())}
    onclose={() => {
      confirming = null;
      workspaceToOpen = null;
      csvPathsAfterOpen = [];
    }}
  />
{/if}

{#if actionError}
  <div class="fixed bottom-3 left-3 z-50 flex w-80 items-start gap-2 rounded-box bg-base-300 p-3 text-xs shadow-lg">
    <i class="ph ph-warning-circle shrink-0 text-base text-error"></i>
    <textarea
      class="textarea textarea-xs h-20 min-w-0 flex-1 resize-none overflow-auto whitespace-pre font-mono text-error"
      wrap="off"
      readonly
      value={actionError}
    ></textarea>
    <button class="flex size-5 shrink-0 cursor-pointer items-center justify-center opacity-60 hover:opacity-100" onclick={() => (actionError = null)}>
      <i class="ph ph-x text-sm"></i>
    </button>
  </div>
{/if}

{#if draggingFiles > 0}
  <div class="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-base-300/70 p-4">
    <div class="flex flex-col items-center gap-2 rounded-box border-2 border-dashed border-base-content/30 bg-base-200 px-8 py-6 text-center">
      <i class="ph ph-file-arrow-down text-4xl opacity-70"></i>
      <span class="text-sm font-medium">Drop to open a workspace or import CSV files</span>
    </div>
  </div>
{/if}
