<script lang="ts">
  import { findDatabase } from './databaseStore.svelte';

  let { database }: { database: string | null } = $props();

  const hue = $derived(findDatabase(database)?.hue);
</script>

{#if database === null}
  <span class="flex min-w-0 items-center gap-1">
    <i class="ph ph-stack shrink-0 text-sm text-success"></i>
    <span class="truncate">Workspace</span>
  </span>
{:else}
  <span class="flex min-w-0 items-center gap-1" style:--source-hue={hue}>
    <i class="ph ph-database shrink-0 text-sm text-source"></i>
    <span class="truncate">{database}</span>
  </span>
{/if}
