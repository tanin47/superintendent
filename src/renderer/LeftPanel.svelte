<script lang="ts">
  import { SvelteSet } from 'svelte/reactivity';
  import { reportError } from './errorReporting';
  import CsvImportDialog from './CsvImportDialog.svelte';
  import RenameDialog from './RenameDialog.svelte';
  import AddDatabaseDialog from './AddDatabaseDialog.svelte';
  import UnsavedChangesDialog from './UnsavedChangesDialog.svelte';
  import { project, projectName } from './projectStore.svelte';
  import { isProjectFile, openProject, saveProject } from './projectFile.svelte';
  import type { MenuCommand } from '../preload';
  import { shortcutLabel } from './shortcuts';
  import { bottomTabs, topTabs, type Tab } from './tabStore.svelte';
  import { queries, type SavedQuery } from './queryStore.svelte';
  import { csvTables, type CsvTable } from './tableStore.svelte';
  import {
    addImportedCsv,
    deleteItem,
    openCsvResult,
    openDbQueryResult,
    openDbTableResult,
    openQueryResult,
    openQueryTab,
    renameItem,
    type Item,
    type ItemKind,
  } from './workspaceActions';
  import {
    DATABASE_HUES,
    ENGINES,
    databases,
    disconnectDatabase,
    findDatabase,
    refreshDatabase,
    setDatabaseHue,
    type DatabaseQuery,
  } from './databaseStore.svelte';

  const csvFiles = $derived(csvTables.map((table) => table.name));
  let addingDatabase = $state(false);
  let editingDatabase = $state<string | null>(null);
  let filesToImport = $state<string[]>([]);

  let fileInput: HTMLInputElement;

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

  let renamingItem = $state<Item | null>(null);

  function startRename(): void {
    if (itemMenu === null) return;
    renamingItem = { kind: itemMenu.kind, name: itemMenu.name, database: itemMenu.database };
    itemMenu = null;
  }

  const busyItems = new SvelteSet<string>();
  let latestOpen: string | null = null;
  let actionError = $state<string | null>(null);

  function itemKey(item: Item): string {
    return JSON.stringify([item.kind, item.database, item.name]);
  }

  function isBusy(kind: ItemKind, name: string, database: string | null): boolean {
    return busyItems.has(itemKey({ kind, name, database }));
  }

  async function deleteMenuItem(): Promise<void> {
    if (itemMenu === null) return;
    const item = { kind: itemMenu.kind, name: itemMenu.name, database: itemMenu.database };
    itemMenu = null;
    await withBusy(item, () => deleteItem(item));
  }

  async function withBusy(item: Item, action: () => Promise<void>): Promise<void> {
    const key = itemKey(item);
    if (busyItems.has(key)) return;
    busyItems.add(key);
    actionError = null;
    try {
      await action();
    } catch (error) {
      reportError('Failed to run an item action', error);
      actionError = error instanceof Error ? error.message : String(error);
    } finally {
      busyItems.delete(key);
    }
  }

  async function openDbResult(item: Item, open: (activate: boolean) => Promise<Tab>): Promise<void> {
    const key = itemKey(item);
    latestOpen = key;
    if (bottomTabs.has('result', item.name, item.database)) {
      await open(true);
      return;
    }
    await withBusy(item, async () => {
      const tab = await open(false);
      if (latestOpen === key) bottomTabs.activate(tab.id);
    });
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
    await openDbResult({ kind: 'table', name: table, database }, (activate) => openDbTableResult(database, table, activate));
  }

  async function openDbQuery(database: string, query: DatabaseQuery): Promise<void> {
    openQueryTab(query.name, query.sql, database).focusEditor = true;
    await openDbResult({ kind: 'query', name: query.name, database }, (activate) => openDbQueryResult(database, query.name, query.sql, activate));
  }

  function describeTable(table: CsvTable): string {
    if (!table.origin) return table.name;
    return `${table.name}\nDownloaded from ${table.origin.database}.${table.origin.name} · ${table.origin.downloadedAt.toLocaleString()}`;
  }

  async function openQuery(query: SavedQuery): Promise<void> {
    openQueryTab(query.name, query.sql, null).focusEditor = true;
    try {
      await openQueryResult(query.name);
    } catch (error) {
      reportError('Failed to open a query', error);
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

  let projectToOpen: string | null = null;
  let csvPathsAfterOpen: string[] = [];

  function openPaths(paths: string[]): void {
    const projectPath = paths.find(isProjectFile);
    const csvPaths = paths.filter((path) => !isProjectFile(path));
    if (projectPath === undefined) {
      importCsvPaths(csvPaths);
      return;
    }
    void requestOpenProject(projectPath, csvPaths);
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
    if (paths.length === 0) return;
    if (paths.some(isProjectFile)) void window.electron.openPaths(paths);
    else importCsvPaths(paths);
  }

  let projectBusy = $state<'saving' | 'opening' | null>(null);
  let confirming = $state<'open' | 'close' | null>(null);

  $effect(() => {
    if (project.started) window.electron.setProjectState(project.path, project.dirty);
  });

  $effect(() =>
    window.electron.onMenuCommand((command: MenuCommand) => {
      if (command === 'import-csv') fileInput.click();
      else if (command === 'save' || command === 'save-as') void runSaveProject(command === 'save-as');
    }),
  );

  async function runSaveProject(saveAs: boolean): Promise<boolean> {
    if (projectBusy !== null) return false;
    projectBusy = 'saving';
    actionError = null;
    try {
      return await saveProject(saveAs);
    } catch (error) {
      reportError('Failed to save the project', error);
      actionError = error instanceof Error ? error.message : String(error);
      return false;
    } finally {
      projectBusy = null;
    }
  }

  async function runOpenProject(): Promise<void> {
    const path = projectToOpen;
    const csvPaths = csvPathsAfterOpen;
    projectToOpen = null;
    csvPathsAfterOpen = [];
    if (path === null || projectBusy !== null) return;
    projectBusy = 'opening';
    actionError = null;
    try {
      await openProject(path);
    } catch (error) {
      reportError('Failed to open the project', error);
      actionError = error instanceof Error ? error.message : String(error);
    } finally {
      projectBusy = null;
    }
    importCsvPaths(csvPaths);
  }

  async function requestOpenProject(path: string, csvPaths: string[]): Promise<void> {
    if (projectBusy !== null) return;
    projectToOpen = path;
    csvPathsAfterOpen = csvPaths;
    if (project.dirty) {
      confirming = 'open';
      return;
    }
    await runOpenProject();
  }

  let closeConfirmed = false;

  function confirmBeforeUnload(event: BeforeUnloadEvent): void {
    if (!project.dirty || closeConfirmed) return;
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
    if (action === 'open') void runOpenProject();
    else if (action === 'close') closeWindow();
  }

  async function saveThenContinue(action: 'open' | 'close' | null): Promise<void> {
    if (action !== null && (await runSaveProject(false))) continueAfterConfirm(action);
  }

  async function openCsv(name: string): Promise<void> {
    await openCsvResult(name);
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

{#snippet itemIcon(kind: ItemKind, name: string, database: string | null, icon: string)}
  {#if isBusy(kind, name, database)}
    <span class="loading loading-spinner loading-xs shrink-0 opacity-70" data-testid="item-loading"></span>
  {:else}
    <i class="ph {icon} shrink-0 text-base"></i>
  {/if}
{/snippet}

{#snippet itemMenuTrigger(kind: ItemKind, name: string, database: string | null = null)}
  {#if !isBusy(kind, name, database)}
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
  <section class="border-b border-base-content/10 pb-2">
    <div class="flex h-6 items-center gap-1 pl-4 pr-2">
      <h2
        class="min-w-0 truncate text-[0.6875rem] font-semibold uppercase tracking-wide opacity-80"
        title={project.path ?? 'Not saved yet'}
        data-testid="project-name"
      >
        {projectName(project.path)}
      </h2>
      {#if project.dirty}
        <span class="size-1.5 shrink-0 rounded-full bg-base-content opacity-60" title="Unsaved changes" data-testid="project-dirty"></span>
      {/if}
      <div class="ml-auto flex shrink-0 items-center">
        {#if projectBusy === 'opening'}
          <span class="flex size-6 items-center justify-center"><span class="loading loading-spinner loading-xs opacity-70"></span></span>
        {:else}
          <div class="tooltip tooltip-bottom tooltip-end z-10 flex" data-tip="Open project ({shortcutLabel('Mod', 'O')})">
            <button
              class="flex size-6 cursor-pointer items-center justify-center opacity-60 hover:opacity-100 disabled:cursor-default disabled:opacity-30"
              disabled={projectBusy !== null}
              onclick={() => void window.electron.openProject()}
            >
              <i class="ph ph-folder-open text-base"></i>
            </button>
          </div>
        {/if}
        {#if projectBusy === 'saving'}
          <span class="flex size-6 items-center justify-center"><span class="loading loading-spinner loading-xs opacity-70"></span></span>
        {:else}
          <div class="tooltip tooltip-bottom tooltip-end z-10 flex" data-tip="Save project ({shortcutLabel('Mod', 'S')})">
            <button
              class="flex size-6 cursor-pointer items-center justify-center opacity-60 hover:opacity-100 disabled:cursor-default disabled:opacity-30"
              disabled={projectBusy !== null}
              onclick={() => runSaveProject(false)}
            >
              <i class="ph ph-floppy-disk text-base"></i>
            </button>
          </div>
        {/if}
      </div>
    </div>
  </section>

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
        {@const loaded = !database.loadingTables && !database.error}
        <li style:--source-hue={database.hue}>
          <details class="overflow-visible" open={loaded ? undefined : false}>
            <summary
              class="group min-w-0 pr-1 {loaded ? '' : 'cursor-default! after:hidden hover:bg-transparent! active:bg-transparent!'}"
              title="{database.name} · {ENGINES[database.engine].label}"
              data-loaded={loaded}
              onclick={(event) => !loaded && event.preventDefault()}
            >
              {#if database.loadingTables || isBusy('database', database.name, database.name)}
                <span class="loading loading-spinner loading-xs shrink-0 opacity-70" data-testid="tables-loading"></span>
              {:else if database.error}
                <div class="tooltip tooltip-bottom tooltip-start z-10 flex shrink-0 before:whitespace-pre-line before:max-w-52!" data-tip={`Can't connect: ${database.error}\n\nEdit the database to fix its connection.`} data-testid="database-error">
                  <i class="ph ph-warning text-base text-warning"></i>
                </div>
              {:else}
                <i class="ph ph-database shrink-0 text-base text-source"></i>
              {/if}
              <span class="min-w-0 flex-1 truncate">{database.name}</span>
              {@render itemMenuTrigger('database', database.name, database.name)}
            </summary>
            <ul>
              {#each database.tables as table (table.name)}
                <li>
                  <div class="group min-w-0 cursor-pointer pr-1" title={table.name} onclick={() => openDbTable(database.name, table.name)}>
                    {@render itemIcon('table', table.name, database.name, 'ph-table text-source opacity-80')}
                    <span class="min-w-0 flex-1 truncate">{table.name}</span>
                  </div>
                </li>
              {:else}
                {#if !database.loadingTables}
                  <li class="menu-disabled"><span>No tables</span></li>
                {/if}
              {/each}
              {#if database.queries.length > 0}
                <li class="menu-title py-1 text-xs font-medium uppercase tracking-wide text-base-content opacity-50">Queries</li>
                {#each database.queries as query (query.name)}
                  <li>
                    <div class="group min-w-0 cursor-pointer pr-1" title={query.name} onclick={() => openDbQuery(database.name, query)}>
                      {@render itemIcon('query', query.name, database.name, 'ph-file-sql text-source opacity-80')}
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
    <div class="flex h-6 items-center pl-4 pr-2">
      <h2 class="text-xs font-semibold uppercase tracking-wide text-[#F2DF74]">Workspace</h2>
    </div>

    <section>
      <div class="flex h-6 items-center pl-4 pr-2">
        <h3 class="text-xs font-medium uppercase tracking-wide opacity-50">Tables</h3>
      </div>
      <div class="pl-4 pr-2">
        <div class="tooltip tooltip-bottom tooltip-start z-10 flex w-fit" data-tip="Import CSV or Parquet ({shortcutLabel('Mod', 'P')})">
          <button
            class="flex h-6 cursor-pointer items-center gap-1 text-xs text-success opacity-80 hover:opacity-100"
            onclick={() => fileInput.click()}
          >
            <i class="ph ph-plus text-xs"></i>
            Import file
          </button>
        </div>
        <input bind:this={fileInput} type="file" accept=".csv,text/csv,.parquet" multiple hidden onchange={addCsvFiles} />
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
              {@render itemIcon('table', table.name, null, 'ph-file-csv text-success')}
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
        <h3 class="text-xs font-medium uppercase tracking-wide opacity-50">Query tables</h3>
      </div>
      <ul class="menu menu-sm w-full py-0">
        {#each queries as query (query.name)}
          <li>
            <div class="group min-w-0 cursor-pointer pr-1" title={query.name} onclick={() => openQuery(query)}>
              {@render itemIcon('query', query.name, null, 'ph-file-sql text-info')}
              <span class="min-w-0 flex-1 truncate">{query.name}</span>
              {@render itemMenuTrigger('query', query.name)}
            </div>
          </li>
        {:else}
          <li class="menu-disabled"><span>No query tables</span></li>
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
      <li>
        <button class="text-error" onclick={() => disconnectItem(name)}>
          <i class="ph ph-trash text-base"></i>
          Remove
        </button>
      </li>
      <li class="pointer-events-none my-1 border-t border-base-content/10"></li>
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
    {:else}
      <li>
        <button onclick={startRename}>
          <i class="ph ph-pencil-simple text-base"></i>
          Rename
        </button>
      </li>
      <li>
        <button class="text-error" onclick={deleteMenuItem}>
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
    label={item.kind === 'table' ? 'table' : item.database === null ? 'query table' : 'query'}
    name={item.name}
    onrename={(newName) => renameItem(item, item.name, newName)}
    onclose={() => (renamingItem = null)}
  />
{/if}

{#if confirming}
  <UnsavedChangesDialog
    name={projectName(project.path)}
    message={confirming === 'open'
      ? 'Opening another project replaces the current one. Unsaved changes will be lost.'
      : 'Closing the window discards the project. Unsaved changes will be lost.'}
    onsave={() => void saveThenContinue(takeConfirming())}
    ondiscard={() => continueAfterConfirm(takeConfirming())}
    onclose={() => {
      confirming = null;
      projectToOpen = null;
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
