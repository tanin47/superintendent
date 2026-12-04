import type {HistoryChange, HistoryEntry, HistoryScope} from './types';

const MAX_ENTRIES = 2000;

export function matchesHistoryScope(entry: HistoryEntry, scope: HistoryScope): boolean {
  return (scope.ids === undefined || scope.ids.includes(entry.id))
    && (scope.projectPath === undefined || entry.projectPath === scope.projectPath)
    && (scope.database === undefined || entry.database === scope.database)
    && (scope.queryName === undefined || entry.queryName === scope.queryName);
}

export function applyHistoryChange(entries: HistoryEntry[], change: HistoryChange): HistoryEntry[] {
  switch (change.kind) {
    case 'add':
      return [change.entry, ...entries].slice(0, MAX_ENTRIES);
    case 'remove':
      return entries.filter((entry) => !matchesHistoryScope(entry, change.scope));
    case 'rename':
      return entries.map((entry) => (matchesHistoryScope(entry, change.scope) ? {...entry, queryName: change.queryName} : entry));
    case 'move-project':
      return entries.map((entry) => (entry.projectPath === change.from ? {...entry, projectPath: change.to} : entry));
  }
}
