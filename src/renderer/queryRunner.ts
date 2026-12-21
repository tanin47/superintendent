import type { QueryResult } from '../common/types';
import {isIpcError, reportError} from './errorReporting';
import { markReported } from '../common/reportedErrors';
import { cleanIpcError, crossSourceHint, findDatabase, HintedError, runDatabaseQuery } from './databaseStore.svelte';
import { queries, saveQuery } from './queryStore.svelte';
import { csvTables } from './tableStore.svelte';
import { ONE_QUERY_AT_A_TIME, queryErrorHint, type HintTable, type QueryErrorHint } from '../common/queryErrorHints';
import { bottomTabs, type Tab } from './tabStore.svelte';
import { sourceOf, track } from './tracking';
import { recordRun, renameHistory } from './historyStore.svelte';

function errorHint(sql: string, database: string | null, message: string): QueryErrorHint | null {
  if (database === null) {
    const tables: HintTable[] = [...csvTables, ...queries].map((table) => ({ name: table.name, columns: [...table.columns] }));
    return queryErrorHint('duckdb', sql, message, tables);
  }
  const db = findDatabase(database);
  if (!db) return null;
  const tables = db.tables.map((table) => ({ name: table.name, columns: table.columns.map((column) => column.name) }));
  return queryErrorHint(db.engine, sql, message, tables);
}

export async function runTabQuery(tab: Tab, sql: string, activateResult = true, name = tab.queryName, fromAgent = false): Promise<QueryResult> {
  if (tab.running) throw new Error('This query tab is already running a query.');
  const database = tab.database;
  const controller = new AbortController();
  tab.running = true;
  tab.error = null;
  tab.errorHint = null;
  tab.startedAt = Date.now();
  tab.controller = controller;
  try {
    const result = database === null
      ? await window.electron.runQuery(sql, name, fromAgent)
      : await runDatabaseQuery(database, sql, name, controller.signal, fromAgent, false);
    track('execute_query', { source: sourceOf(database), rows: result.count, agent: fromAgent });
    const rows = !result.hasMore || result.count > result.rows.length ? result.count : null;
    recordRun(tab, { sql, database, queryName: result.name, rows, error: null, agent: fromAgent });
    if (tab.historyIds.length > 0) {
      renameHistory({ ids: tab.historyIds }, result.name);
      tab.historyIds = [];
    }
    tab.queryName = result.name;
    tab.title = result.name;
    tab.sql = sql;
    tab.executedSql = sql;
    if (database === null) saveQuery(result.name, sql, result.columns.map((column) => column.name));
    bottomTabs.open('result', result.name, result, database, activateResult);
    bottomTabs.find('result', result.name, database)!.flashes++;
    return result;
  } catch (error) {
    if (controller.signal.aborted) {
      tab.error = 'Query canceled.';
    } else {
      const hinted = error instanceof HintedError ? error : null;
      const message = cleanIpcError(error).message;
      const workspaceHint = database === null && message !== ONE_QUERY_AT_A_TIME ? crossSourceHint(sql, null) : null;
      const extraHint = hinted ? null : (workspaceHint ? { kind: 'cross-source' as const, text: workspaceHint } : errorHint(sql, database, message));
      tab.error = extraHint ? `${message}\n\n${extraHint.text}` : message;
      tab.errorHint = hinted?.hint ?? extraHint?.text ?? null;
      const hint = hinted ? 'cross-source' : (extraHint?.kind ?? 'none');
      const fromDatabase = hinted !== null || isIpcError(error);
      const reported = fromDatabase ? new Error(hinted?.original ?? message) : error;
      const tags = { hint, agent: String(fromAgent) };
      reportError(database === null ? 'Failed to run runQuery' : 'Failed to run database.runQuery', reported, fromDatabase ? { ...tags, kind: 'user-query' } : tags);
    }
    const cleaned = markReported(cleanIpcError(new Error(tab.error)));
    const id = recordRun(tab, { sql, database, queryName: name, rows: null, error: cleaned.message, agent: fromAgent });
    if (tab.queryName === null) tab.historyIds = [...tab.historyIds, id];
    throw cleaned;
  } finally {
    tab.running = false;
    tab.controller = null;
  }
}
