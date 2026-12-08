<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { reportError } from './errorReporting';
  import { mcp, setMcpEnabled } from './mcpStore.svelte';

  let { onclose }: { onclose: () => void } = $props();

  const COPIED_DURATION_MS = 1500;

  let dialog: HTMLDialogElement;
  let saving = $state(false);
  let errorMessage = $state<string | null>(null);
  let copied = $state<string | null>(null);
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;

  const snippets = $derived(
    mcp.status === null
      ? []
      : [
          {
            label: 'Claude Code',
            hint: 'Run in a terminal',
            text: `claude mcp add --scope user --transport http superintendent ${mcp.status.url} --header "Authorization: Bearer ${mcp.status.token}"`,
          },
          {
            label: 'Codex',
            hint: 'Add to ~/.codex/config.toml',
            text: `[mcp_servers.superintendent]\nurl = "${mcp.status.url}"\nhttp_headers = { Authorization = "Bearer ${mcp.status.token}" }`,
          },
        ],
  );

  onMount(() => dialog.showModal());

  onDestroy(() => clearTimeout(copiedTimer));

  async function toggle(event: Event): Promise<void> {
    const enabled = (event.currentTarget as HTMLInputElement).checked;
    saving = true;
    errorMessage = null;
    try {
      await setMcpEnabled(enabled);
    } catch (error) {
      reportError('Failed to toggle the MCP server', error);
      errorMessage = (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    } finally {
      saving = false;
    }
  }

  async function copy(label: string, text: string): Promise<void> {
    await navigator.clipboard.writeText(text);
    copied = label;
    clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => (copied = null), COPIED_DURATION_MS);
  }

  function close(): void {
    dialog.close();
    onclose();
  }

  const shownError = $derived(errorMessage ?? mcp.status?.error ?? null);
</script>

<dialog
  bind:this={dialog}
  class="modal"
  oncancel={(event) => {
    event.preventDefault();
    close();
  }}
>
  <div class="modal-box flex max-w-2xl flex-col gap-4">
    <h3 class="flex items-center gap-2 text-lg font-semibold">
      <i class="ph ph-robot text-xl"></i>
      <span>MCP server</span>
    </h3>

    <p class="text-sm opacity-70">
      Claude Code, Codex and other MCP clients can list your databases and run queries in this window. They see each database's host, port and
      database name, but never its password, token or key.
    </p>

    <label class="flex cursor-pointer items-center gap-3">
      <input
        type="checkbox"
        class="toggle toggle-sm toggle-success"
        checked={mcp.status?.enabled ?? false}
        disabled={saving || mcp.status === null}
        onchange={toggle}
        data-testid="mcp-toggle"
      />
      <span class="text-sm">Turn on the MCP server</span>
      {#if saving}
        <span class="loading loading-spinner loading-xs opacity-70"></span>
      {:else if mcp.status?.running}
        <span class="text-xs opacity-60" data-testid="mcp-status">Listening on {mcp.status.url}</span>
      {/if}
    </label>

    {#if shownError}
      <p class="text-sm text-error" data-testid="mcp-error">{shownError}</p>
    {/if}

    {#if mcp.status?.enabled}
      {#each snippets as snippet (snippet.label)}
        <div class="flex flex-col gap-1">
          <div class="flex items-center gap-2 text-sm">
            <span class="font-medium">{snippet.label}</span>
            <span class="text-xs opacity-60">{snippet.hint}</span>
            <button type="button" class="btn btn-ghost btn-xs ml-auto" onclick={() => copy(snippet.label, snippet.text)}>
              <i class="ph {copied === snippet.label ? 'ph-check text-success' : 'ph-copy'} text-sm"></i>
              {copied === snippet.label ? 'Copied' : 'Copy'}
            </button>
          </div>
          <textarea
            class="textarea textarea-xs w-full resize-none font-mono"
            rows={snippet.text.split('\n').length + 1}
            readonly
            value={snippet.text}
            data-testid="mcp-snippet-{snippet.label}"
          ></textarea>
        </div>
      {/each}
      <p class="text-xs opacity-60">Keep these private. Anyone with the token can query your databases while Superintendent is open.</p>
    {/if}

    <div class="modal-action mt-0">
      <button type="button" class="btn btn-sm btn-info" onclick={close}>Close</button>
    </div>
  </div>
  <div class="modal-backdrop" onclick={close}></div>
</dialog>
