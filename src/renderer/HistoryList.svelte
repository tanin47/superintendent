<script lang="ts">
  import type { HistoryEntry } from '../common/types';
  import SourceChip from './SourceChip.svelte';
  import { projectName } from './projectStore.svelte';
  import { searchHistory } from './historyStore.svelte';

  let {
    entries,
    showSource = true,
    showProject = false,
    onpick,
    onremove,
  }: {
    entries: HistoryEntry[];
    showSource?: boolean;
    showProject?: boolean;
    onpick: (entry: HistoryEntry) => void;
    onremove: (entry: HistoryEntry) => void;
  } = $props();

  let search = $state('');
  let copiedId = $state<string | null>(null);

  const matching = $derived(searchHistory(entries, search));

  const groups = $derived.by(() => {
    const result: { day: string; entries: HistoryEntry[] }[] = [];
    for (const entry of matching) {
      const day = dayLabel(entry.ranAt);
      const last = result.at(-1);
      if (last?.day === day) last.entries.push(entry);
      else result.push({ day, entries: [entry] });
    }
    return result;
  });

  function dayLabel(time: number): string {
    const date = new Date(time);
    const today = new Date();
    const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
    if (date.toDateString() === today.toDateString()) return 'Today';
    if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
    return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
  }

  function timeLabel(time: number): string {
    return new Date(time).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  }

  function durationLabel(ms: number): string {
    return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
  }

  function rowsLabel(rows: number): string {
    return `${rows.toLocaleString()} ${rows === 1 ? 'row' : 'rows'}`;
  }

  async function copy(entry: HistoryEntry): Promise<void> {
    await navigator.clipboard.writeText(entry.sql);
    copiedId = entry.id;
    setTimeout(() => {
      if (copiedId === entry.id) copiedId = null;
    }, 1500);
  }
</script>

<div class="flex min-h-0 flex-1 flex-col gap-2" data-testid="history-list">
  <label class="input input-sm w-full shrink-0">
    <i class="ph ph-magnifying-glass text-sm opacity-50"></i>
    <input type="search" placeholder="Search SQL, query names and databases" bind:value={search} data-testid="history-search" />
  </label>
  <div class="min-h-0 flex-1 overflow-auto">
    {#if entries.length === 0}
      <p class="px-1 py-4 text-center text-xs opacity-60">No queries have run yet.</p>
    {:else if matching.length === 0}
      <p class="px-1 py-4 text-center text-xs opacity-60">No queries match "{search.trim()}".</p>
    {/if}
    {#each groups as group (group.day)}
      <div class="sticky top-0 z-10 bg-base-200 px-1 py-1 text-xs font-semibold opacity-60">{group.day}</div>
      {#each group.entries as entry (entry.id)}
        <div class="group relative rounded-md hover:bg-base-content/5" data-testid="history-entry">
          <button class="flex w-full cursor-pointer flex-col gap-1 px-2 py-1.5 text-left" onclick={() => onpick(entry)}>
            <code class="line-clamp-3 font-mono text-xs break-all whitespace-pre-wrap" data-testid="history-sql">{entry.sql}</code>
            <span class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[0.6875rem] opacity-60">
              <span class="tabular-nums">{timeLabel(entry.ranAt)}</span>
              {#if showSource}
                <SourceChip database={entry.database} />
              {/if}
              {#if entry.queryName !== null}
                <span class="flex min-w-0 items-center gap-1"><i class="ph ph-tag"></i><span class="truncate" data-testid="history-name">{entry.queryName}</span></span>
              {/if}
              {#if showProject}
                <span class="flex min-w-0 items-center gap-1"><i class="ph ph-folder"></i><span class="truncate">{projectName(entry.projectPath)}</span></span>
              {/if}
              <span class="tabular-nums">{durationLabel(entry.durationMs)}</span>
              {#if entry.error !== null}
                <span class="flex items-center gap-1 text-error"><i class="ph ph-warning-circle"></i>Failed</span>
              {:else if entry.rows !== null}
                <span class="tabular-nums">{rowsLabel(entry.rows)}</span>
              {/if}
              {#if entry.agent}
                <span class="flex items-center gap-1"><i class="ph ph-robot"></i>Agent</span>
              {/if}
            </span>
            {#if entry.error !== null}
              <span class="line-clamp-2 font-mono text-[0.6875rem] break-all text-error/80">{entry.error}</span>
            {/if}
          </button>
          <div class="absolute top-1 right-1 hidden gap-0.5 rounded-md bg-base-200 group-hover:flex">
            <div class="tooltip tooltip-left" data-tip={copiedId === entry.id ? 'Copied' : 'Copy SQL'}>
              <button class="btn btn-ghost btn-xs btn-square" onclick={() => void copy(entry)} data-testid="history-copy">
                <i class="ph {copiedId === entry.id ? 'ph-check' : 'ph-copy'} text-sm"></i>
              </button>
            </div>
            <div class="tooltip tooltip-left" data-tip="Remove from history">
              <button class="btn btn-ghost btn-xs btn-square" onclick={() => onremove(entry)} data-testid="history-remove">
                <i class="ph ph-trash text-sm"></i>
              </button>
            </div>
          </div>
        </div>
      {/each}
    {/each}
  </div>
</div>
