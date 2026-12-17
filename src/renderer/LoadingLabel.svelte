<script lang="ts">
  import type { Snippet } from 'svelte';

  let {loading, children}: {loading: boolean; children: Snippet} = $props();
</script>

<span class="grid place-items-center">
  <span class="col-start-1 row-start-1" class:invisible={loading}>{@render children()}</span>
  {#if loading}<span class="loading loading-spinner loading-xs col-start-1 row-start-1"></span>{/if}
</span>
