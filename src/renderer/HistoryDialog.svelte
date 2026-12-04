<script lang="ts">
  import { onMount } from 'svelte';
  import type { HistoryEntry } from '../common/types';
  import HistoryList from './HistoryList.svelte';
  import ConfirmDialog from './ConfirmDialog.svelte';
  import { queryHistory, removeHistory } from './historyStore.svelte';
  import { project, projectName } from './projectStore.svelte';
  import { findDatabase } from './databaseStore.svelte';
  import { topTabs } from './tabStore.svelte';

  let { onclose }: { onclose: () => void } = $props();

  let dialog: HTMLDialogElement;
  let allProjects = $state(false);
  let clearing = $state(false);

  const entries = $derived(allProjects ? queryHistory.entries : queryHistory.entries.filter((entry) => entry.projectPath === project.path));

  onMount(() => dialog.showModal());

  function close(): void {
    dialog.close();
    onclose();
  }

  function open(entry: HistoryEntry): void {
    const database = entry.database !== null && findDatabase(entry.database) ? entry.database : null;
    topTabs.add('query', 'New query', { sql: entry.sql, database }).focusEditor = true;
    close();
  }

  function clear(): void {
    clearing = false;
    removeHistory(allProjects ? {} : { projectPath: project.path });
  }
</script>

<dialog
  bind:this={dialog}
  class="modal"
  oncancel={(event) => {
    event.preventDefault();
    if (!clearing) close();
  }}
>
  <div class="modal-box flex h-[80vh] max-w-2xl flex-col gap-3 bg-base-200" data-testid="history-dialog">
    <div class="flex items-center gap-2">
      <h3 class="flex items-center gap-2 text-lg font-semibold">
        <i class="ph ph-clock-counter-clockwise text-xl"></i>
        <span>Query history</span>
      </h3>
      <div class="join ml-auto">
        <button class="btn join-item btn-xs {allProjects ? 'btn-ghost' : 'btn-active'}" onclick={() => (allProjects = false)} data-testid="history-this-project">
          {projectName(project.path)}
        </button>
        <button class="btn join-item btn-xs {allProjects ? 'btn-active' : 'btn-ghost'}" onclick={() => (allProjects = true)} data-testid="history-all-projects">
          All projects
        </button>
      </div>
      <button class="btn btn-ghost btn-xs btn-square" onclick={close}><i class="ph ph-x text-sm"></i></button>
    </div>
    <p class="text-xs opacity-60">Click a query to open it in a new tab.</p>
    <HistoryList {entries} showProject={allProjects} onpick={open} onremove={(entry) => removeHistory({ ids: [entry.id] })} />
    <div class="flex shrink-0 justify-end">
      <button class="btn btn-ghost btn-sm" disabled={entries.length === 0} onclick={() => (clearing = true)} data-testid="history-clear">
        <i class="ph ph-trash text-sm"></i>
        {allProjects ? 'Clear all history' : `Clear history for ${projectName(project.path)}`}
      </button>
    </div>
  </div>
  <div class="modal-backdrop" onclick={close}></div>
</dialog>

{#if clearing}
  <ConfirmDialog
    title={allProjects ? 'Clear all query history?' : `Clear history for ${projectName(project.path)}?`}
    message={`This removes ${entries.length.toLocaleString()} ${entries.length === 1 ? 'query' : 'queries'} from the history. Saved queries stay. This can't be undone.`}
    confirmLabel="Clear history"
    onconfirm={clear}
    onclose={() => (clearing = false)}
  />
{/if}
