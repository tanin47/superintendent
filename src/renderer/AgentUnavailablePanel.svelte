<script lang="ts">
  import McpButton from './McpButton.svelte';
  import { claude } from './claudeStore.svelte';
  import { shortcutLabel } from './shortcuts';
</script>

<div class="flex h-full w-full flex-col bg-(--tab-surface)" data-testid="claude-panel">
  <div class="app-drag window-controls-space flex min-h-8 shrink-0 items-center gap-1 bg-(--tab-bar) px-2">
    <span class="pl-0.5 text-xs font-medium">AI Agent</span>
    <div class="flex-1"></div>
    <McpButton />
    <div class="tooltip tooltip-left z-30" data-tip="Close ({shortcutLabel('Mod', 'L')})">
      <button class="btn btn-ghost btn-xs btn-square" onclick={() => (claude.open = false)} data-testid="claude-close">
        <i class="ph ph-x text-sm"></i>
      </button>
    </div>
  </div>
  <div class="min-h-0 flex-1 overflow-auto">
    <div class="flex flex-col items-center gap-3 px-6 py-12 text-center text-sm" data-testid="agent-unavailable">
      <i class="ph ph-robot text-3xl opacity-60"></i>
      <p class="font-medium">The AI agent isn't available in the Mac App Store version</p>
      <p class="text-xs opacity-60">
        To chat with Claude Code or Codex inside Superintendent, download the version from
        <a class="link" href="https://superintendent.app" target="_blank">superintendent.app</a>.
      </p>
      <p class="text-xs opacity-60">
        Or turn on the MCP server and connect Claude Code or Codex in your terminal to work with your Superintendent.
      </p>
    </div>
  </div>
</div>
