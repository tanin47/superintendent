import type { QueryResult } from '../common/types';
import {reportError} from './errorReporting';
import {
  deleteDatabaseQuery,
  deleteStoreResult,
  openDatabaseTable,
  renameDatabaseQuery,
  renameStoreResult,
  requeryStoreResult,
  runDatabaseQuery,
} from './databaseStore.svelte';
import { deleteQuery, renameQuery } from './queryStore.svelte';
import { deleteCsvTable, renameCsvTable, saveCsvTable } from './tableStore.svelte';
import { bottomTabs, topTabs, type Tab } from './tabStore.svelte';
import { sourceOf, track } from './tracking';
import { renameHistory } from './historyStore.svelte';
import { project } from './projectStore.svelte';
import { deleteChart, renameChart } from './chartStore.svelte';

export type ItemKind = 'table' | 'query' | 'database';
export type Item = { kind: ItemKind; name: string; database: string | null };

export async function renameItem({ kind, database }: Item, from: string, to: string): Promise<void> {
  if (database !== null) {
    renameDatabaseQuery(database, from, to);
  } else {
    if (!renameStoreResult(null, from, to)) await window.electron.renameTable(from, to);
    if (kind === 'table') {
      renameCsvTable(from, to);
    } else {
      renameQuery(from, to);
    }
  }

  renameHistory({ projectPath: project.path, database, queryName: from }, to);
  renameChart(database, from, to);

  const queryTab = topTabs.tabs.find((tab) => tab.kind === 'query' && tab.queryName === from && tab.database === database);
  if (queryTab) {
    queryTab.title = to;
    queryTab.queryName = to;
  }

  const resultTab = bottomTabs.find('result', from, database);
  if (resultTab) {
    resultTab.title = to;
    const result = resultTab.result;
    if (result) {
      try {
        const filters = result.filters.map(({ name, op, value }) => ({ name, op, value }));
        const sorts = result.sorts.map(({ name, direction }) => ({ name, direction }));
        resultTab.result = await (requeryStoreResult(database, to, filters, sorts) ?? window.electron.queryTable(to, result.type, filters, sorts));
      } catch (error) {
        reportError('Failed to refresh a renamed result', error);
        resultTab.result = { ...result, name: to };
      }
    }
  }
}

export async function deleteItem({ kind, name, database }: Item): Promise<void> {
  if (database !== null) {
    deleteDatabaseQuery(database, name);
  } else {
    if (!deleteStoreResult(null, name)) await window.electron.deleteTable(name);
    if (kind === 'table') {
      deleteCsvTable(name);
    } else {
      deleteQuery(name);
    }
  }
  deleteChart(database, name);

  const queryTab = topTabs.tabs.find((tab) => tab.kind === 'query' && tab.queryName === name && tab.database === database);
  if (queryTab) topTabs.close(queryTab.id);

  const resultTab = bottomTabs.find('result', name, database);
  if (resultTab) bottomTabs.close(resultTab.id);
}

export function addImportedCsv(result: QueryResult, activate = true): void {
  track('add_csv', { rows: result.count });
  saveCsvTable(result.name, result.columns.map((column) => column.name));
  bottomTabs.open('result', result.name, result, null, activate);
}

export function openQueryTab(name: string, sql: string, database: string | null, activate = true): Tab {
  const queryTab = topTabs.find('query', name, database);
  if (queryTab) {
    topTabs.activate(queryTab.id, activate);
    return queryTab;
  }
  return topTabs.add('query', name, { sql, executedSql: sql, queryName: name, database }, activate);
}

function openedResult(name: string, database: string | null, activate: boolean): Tab | null {
  if (!bottomTabs.has('result', name, database)) return null;
  bottomTabs.open('result', name, null, database, activate);
  return bottomTabs.find('result', name, database)!;
}

function showResult(kind: 'table' | 'query', result: QueryResult, database: string | null, activate: boolean): Tab {
  track(kind === 'table' ? 'show_table' : 'show_query', { source: sourceOf(database), rows: result.count });
  bottomTabs.open('result', result.name, result, database, activate);
  return bottomTabs.find('result', result.name, database)!;
}

export async function openCsvResult(name: string, activate = true): Promise<Tab> {
  return openedResult(name, null, activate)
    ?? showResult('table', await (requeryStoreResult(null, name, [], []) ?? window.electron.queryTable(name, 'csv', [], [])), null, activate);
}

export async function openQueryResult(name: string, activate = true): Promise<Tab> {
  return openedResult(name, null, activate) ?? showResult('query', await window.electron.queryTable(name, 'query', [], []), null, activate);
}

export async function openDbTableResult(database: string, table: string, activate = true): Promise<Tab> {
  return openedResult(table, database, activate) ?? showResult('table', await openDatabaseTable(database, table), database, activate);
}

export async function openDbQueryResult(database: string, name: string, sql: string, activate = true): Promise<Tab> {
  return openedResult(name, database, activate) ?? showResult('query', await runDatabaseQuery(database, sql, name), database, activate);
}
