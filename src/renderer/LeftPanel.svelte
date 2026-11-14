<script lang="ts">
  let csvFiles = $state<string[]>(['customers.csv', 'orders.csv', 'products.csv']);
  let queries = $state<string[]>(['Top customers', 'Monthly revenue']);

  let fileInput: HTMLInputElement;

  function addCsvFiles(event: Event): void {
    const input = event.currentTarget as HTMLInputElement;
    for (const file of input.files ?? []) {
      if (!csvFiles.includes(file.name)) csvFiles.push(file.name);
    }
    input.value = '';
  }
</script>

<div class="flex flex-col gap-3 py-2">
  <section>
    <div class="flex items-center justify-between pl-4 pr-2">
      <h2 class="text-xs font-semibold uppercase tracking-wide opacity-60">CSV files</h2>
      <button
        class="flex size-6 cursor-pointer items-center justify-center opacity-60 hover:opacity-100"
        aria-label="Add CSV file"
        onclick={() => fileInput.click()}
      >
        <i class="ph ph-plus text-base"></i>
      </button>
      <input bind:this={fileInput} type="file" accept=".csv,text/csv" multiple hidden onchange={addCsvFiles} />
    </div>
    <ul class="menu menu-sm w-full py-0">
      {#each csvFiles as file (file)}
        <li>
          <button class="min-w-0">
            <i class="ph ph-file-csv shrink-0 text-base text-success"></i>
            <span class="truncate">{file}</span>
          </button>
        </li>
      {:else}
        <li class="menu-disabled"><span>No CSV files</span></li>
      {/each}
    </ul>
  </section>

  <section>
    <div class="flex h-6 items-center pl-4 pr-2">
      <h2 class="text-xs font-semibold uppercase tracking-wide opacity-60">Queries</h2>
    </div>
    <ul class="menu menu-sm w-full py-0">
      {#each queries as query (query)}
        <li>
          <button class="min-w-0">
            <i class="ph ph-file-sql shrink-0 text-base text-info"></i>
            <span class="truncate">{query}</span>
          </button>
        </li>
      {:else}
        <li class="menu-disabled"><span>No queries</span></li>
      {/each}
    </ul>
  </section>
</div>
