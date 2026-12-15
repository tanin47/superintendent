import type { HistoryChange, HistoryEntry, HistoryScope } from '../common/types';
import {reportError} from './errorReporting';
import { applyHistoryChange } from '../common/history';
import { project } from './projectStore.svelte';
import type { Tab } from './tabStore.svelte';

class HistoryStore {
  entries = $state.raw<HistoryEntry[]>([]);
}

export const queryHistory = new HistoryStore();

async function send(change: HistoryChange): Promise<void> {
  try {
    await window.electron.changeHistory($state.snapshot(change));
  } catch (error) {
    reportError('Failed to update the query history', error);
  }
}

export function restoreHistory(): Promise<void> {
  return window.electron.loadHistory().then((entries) => {
    queryHistory.entries = entries;
  });
}

export function listenForHistoryChanges(): () => void {
  return window.electron.onHistoryChanged((change) => {
    if (change.kind === 'add' && queryHistory.entries.some((entry) => entry.id === change.entry.id)) return;
    queryHistory.entries = applyHistoryChange(queryHistory.entries, change);
  });
}

export type RunOutcome = { sql: string; database: string | null; queryName: string | null; rows: number | null; error: string | null; agent: boolean };

export function recordRun(tab: Tab, outcome: RunOutcome): string {
  const id = crypto.randomUUID();
  const now = Date.now();
  send({
    kind: 'add',
    entry: { id, ...outcome, projectPath: project.path, ranAt: now, durationMs: Math.max(0, now - tab.startedAt) },
  });
  return id;
}

export function removeHistory(scope: HistoryScope): void {
  send({ kind: 'remove', scope });
}

export function renameHistory(scope: HistoryScope, queryName: string): void {
  send({ kind: 'rename', scope, queryName });
}

export function moveProjectHistory(from: string | null, to: string): void {
  if (from !== to) send({ kind: 'move-project', from, to });
}

export function tabHistoryScope(tab: Tab): HistoryScope | null {
  return tab.queryName === null ? null : { projectPath: project.path, database: tab.database, queryName: tab.queryName };
}

export function tabHistory(tab: Tab): HistoryEntry[] {
  const scope = tabHistoryScope(tab);
  return queryHistory.entries.filter((entry) =>
    tab.historyIds.includes(entry.id)
    || (scope !== null && entry.projectPath === scope.projectPath && entry.database === scope.database && entry.queryName === scope.queryName));
}

export function searchHistory(entries: HistoryEntry[], query: string): HistoryEntry[] {
  const needle = query.trim().toLowerCase();
  if (needle === '') return entries;
  return entries.filter((entry) =>
    [entry.sql, entry.queryName, entry.database].some((text) => text !== null && text.toLowerCase().includes(needle)));
}
