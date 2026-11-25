<script lang="ts">
  import AgentsDialog from './AgentsDialog.svelte';
  import { mcp } from './mcpStore.svelte';

  let { tooltip = 'tooltip-bottom' }: { tooltip?: string } = $props();

  let showing = $state(false);
</script>

<div class="tooltip {tooltip} z-30 flex" data-tip="MCP server {mcp.status?.running ? 'running' : 'off'}">
  <button class="btn btn-ghost btn-xs gap-1.5 px-1.5 text-xs font-normal" onclick={() => (showing = true)} data-testid="mcp-server">
    <span class="size-2 rounded-full {mcp.status?.running ? 'bg-success' : 'bg-base-content/30'}" data-testid="mcp-server-status"></span>
    MCP
  </button>
</div>
{#if showing}
  <AgentsDialog onclose={() => (showing = false)} />
{/if}
