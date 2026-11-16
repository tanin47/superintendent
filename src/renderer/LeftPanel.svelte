<script lang="ts">
  import CsvImportDialog from './CsvImportDialog.svelte';
  import type { QueryResult } from '../common/types';
  import { bottomTabs, topTabs } from './tabStore.svelte';
  import { queries, type SavedQuery } from './queryStore.svelte';

  type Database = { name: string; tables: string[] };

  let databases = $state<Database[]>([
    { name: 'analytics', tables: ['events', 'sessions', 'page_views'] },
    { name: 'shop', tables: ['customers', 'orders', 'order_items', 'products'] },
    { name: 'staging', tables: ['imports', 'raw_orders'] },
  ]);

  let csvFiles = $state<string[]>([]);
  let filesToImport = $state<File[]>([]);

  let fileInput: HTMLInputElement;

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
          <button class="min-w-0" onclick={() => openCsv(file)}>
            <i class="ph ph-table shrink-0 text-base text-success"></i>
            <span class="truncate">{file}</span>
          </button>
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
          <button class="min-w-0" onclick={() => openQuery(query)}>
            <i class="ph ph-file-sql shrink-0 text-base text-info"></i>
            <span class="truncate">{query.name}</span>
          </button>
        </li>
      {:else}
        <li class="menu-disabled"><span>No queries</span></li>
      {/each}
    </ul>
  </section>
</div>
