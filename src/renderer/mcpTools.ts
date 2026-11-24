import { MCP_DEFAULT_ROWS, MCP_MAX_ROWS } from '../common/mcp';
import { isSnowflakeConnection, isSqliteConnection } from '../common/types';
import type { DatabaseConnection, QueryResult } from '../common/types';
import { projectStarted } from './projectFile.svelte';
import { cleanIpcError, databases, downloadToWorkspace, ENGINES, findDatabase, refreshDatabase, type Database } from './databaseStore.svelte';
import { queries } from './queryStore.svelte';
import { runTabQuery } from './queryRunner';
import { csvTables } from './tableStore.svelte';
import { bottomTabs, topTabs, type Tab, type TabStore } from './tabStore.svelte';
import {
  addImportedCsv,
  deleteItem,
  openCsvResult,
  openDbQueryResult,
  openDbTableResult,
  openQueryResult,
  openQueryTab,
  renameItem,
} from './workspaceActions';

const MAX_CELL_LENGTH = 1000;

type Args = Record<string, unknown>;

function optionalString(args: Args, key: string): string | null {
  const value = args[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new Error(`${key} must be a string.`);
  return value;
}

function requiredString(args: Args, key: string): string {
  const value = optionalString(args, key)?.trim() ?? '';
  if (value === '') throw new Error(`${key} can't be empty.`);
  return value;
}

function optionalBoolean(args: Args, key: string, fallback: boolean): boolean {
  const value = args[key];
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'boolean') throw new Error(`${key} must be true or false.`);
  return value;
}

function wholeNumber(args: Args, key: string, fallback?: number): number {
  const value = args[key] ?? fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) throw new Error(`${key} must be a whole number.`);
  return value;
}

function requireDatabase(name: string): Database {
  const db = findDatabase(name);
  if (!db?.connection) throw new Error(`There's no saved database named "${name}". Call list_sources to see the databases.`);
  return db;
}

function optionalDatabase(args: Args): Database | null {
  const name = optionalString(args, 'database');
  return name === null ? null : requireDatabase(name);
}

function workspaceNameTaken(name: string): boolean {
  return csvTables.some((table) => table.name === name) || queries.some((query) => query.name === name);
}

function requireWorkspaceTable(name: string): void {
  if (csvTables.some((table) => table.name === name)) return;
  const hint = queries.some((query) => query.name === name) ? ` "${name}" is a saved query, so use the query tools instead.` : '';
  throw new Error(`There's no Workspace table named "${name}".${hint}`);
}

type SavedQueryRef = { name: string; sql: string };

function requireQuery(db: Database | null, name: string): SavedQueryRef {
  const query = (db === null ? queries : db.queries).find((candidate) => candidate.name === name);
  if (!query) throw new Error(`There's no saved query named "${name}" in ${db === null ? 'the Workspace' : db.name}. Call list_queries to see them.`);
  return query;
}

// Only these settings reach the agent. Passwords, tokens, keys, passphrases and user names never do.
function describeConnection(connection: DatabaseConnection): Record<string, string | number> {
  if (isSqliteConnection(connection)) return { file: connection.file };
  if (isSnowflakeConnection(connection)) {
    return { account: connection.account, database: connection.database, schema: connection.schema, warehouse: connection.warehouse };
  }
  return { host: connection.host, port: connection.port, database: connection.database };
}

function listSources(): unknown {
  return {
    workspace: {
      engine: 'DuckDB',
      tables: csvTables.map((table) => table.name),
      queries: queries.map((query) => query.name),
    },
    databases: databases
      .filter((db) => db.connection)
      .map((db) => ({ name: db.name, engine: ENGINES[db.engine].label, ...describeConnection(db.connection!) })),
  };
}

async function listTables(args: Args): Promise<unknown> {
  const db = optionalDatabase(args);
  if (db === null) {
    return csvTables.map((table) => ({
      name: table.name,
      columns: [...table.columns],
      ...(table.origin ? { downloadedFrom: `${table.origin.database}.${table.origin.name}` } : {}),
    }));
  }
  await refreshDatabase(db.name);
  return db.tables.map((table) => ({ name: table.name, columns: table.columns.map((column) => ({ name: column.name, type: column.tpe })) }));
}

function describeColumns(result: QueryResult): unknown {
  return result.columns.map((column) => ({ name: column.name, type: column.tpe }));
}

async function importCsv(args: Args): Promise<unknown> {
  const path = requiredString(args, 'path');
  const replacing = optionalString(args, 'replace_table');
  if (replacing !== null) requireWorkspaceTable(replacing);
  let result: QueryResult;
  try {
    result = await window.electron.importCsv({
      path,
      withHeader: optionalBoolean(args, 'with_header', true),
      autoDetectTypes: true,
      delimiter: optionalString(args, 'delimiter') ?? ',',
      replaceTableName: replacing,
    });
  } catch (error) {
    throw cleanIpcError(error);
  }
  addImportedCsv(result, optionalBoolean(args, 'activate', true));
  return { name: result.name, columns: describeColumns(result), totalRows: result.count };
}

function requireNewWorkspaceName(name: string): void {
  if (workspaceNameTaken(name)) throw new Error(`The Workspace already has a table or query named "${name}".`);
}

async function renameTable(args: Args): Promise<unknown> {
  const name = requiredString(args, 'name');
  const newName = requiredString(args, 'new_name');
  requireWorkspaceTable(name);
  requireNewWorkspaceName(newName);
  await renameItem({ kind: 'table', name, database: null }, name, newName).catch((error: unknown) => {
    throw cleanIpcError(error);
  });
  return { renamed: name, to: newName };
}

async function deleteTable(args: Args): Promise<unknown> {
  const name = requiredString(args, 'name');
  requireWorkspaceTable(name);
  await deleteItem({ kind: 'table', name, database: null }).catch((error: unknown) => {
    throw cleanIpcError(error);
  });
  return { deleted: name };
}

async function downloadToWorkspaceTool(args: Args): Promise<unknown> {
  const db = requireDatabase(requiredString(args, 'database'));
  const name = requiredString(args, 'name');
  if (!db.tables.some((table) => table.name === name) && !db.queries.some((query) => query.name === name)) {
    throw new Error(`${db.name} has no table or saved query named "${name}". Call list_tables or list_queries to see them.`);
  }
  const replacing = optionalString(args, 'replace_table');
  if (replacing !== null && optionalString(args, 'new_name') !== null) throw new Error('Pass either new_name or replace_table, not both.');
  let target: string;
  if (replacing !== null) {
    requireWorkspaceTable(replacing);
    target = replacing;
  } else {
    target = optionalString(args, 'new_name') === null ? name : requiredString(args, 'new_name');
    if (workspaceNameTaken(target)) {
      throw new Error(`The Workspace already has a table or query named "${target}". Pass a different new_name, or pass replace_table to replace a table.`);
    }
  }
  const downloaded = await downloadToWorkspace(db.name, { name, filters: [], sorts: [] }, target, replacing !== null, () => {});
  bottomTabs.open('result', downloaded.name, downloaded, null, optionalBoolean(args, 'activate', true));
  return { name: downloaded.name, columns: describeColumns(downloaded), totalRows: downloaded.count };
}

function listQueries(args: Args): unknown {
  const db = optionalDatabase(args);
  if (db === null) return queries.map((query) => ({ name: query.name, sql: query.sql, columns: [...query.columns] }));
  return db.queries.map((query) => ({ name: query.name, sql: query.sql, columns: query.columns.map((column) => ({ name: column.name, type: column.tpe })) }));
}

async function renameQuery(args: Args): Promise<unknown> {
  const db = optionalDatabase(args);
  const name = requiredString(args, 'name');
  const newName = requiredString(args, 'new_name');
  requireQuery(db, name);
  if (db === null) requireNewWorkspaceName(newName);
  await renameItem({ kind: 'query', name, database: db?.name ?? null }, name, newName).catch((error: unknown) => {
    throw cleanIpcError(error);
  });
  return { renamed: name, to: newName };
}

async function deleteQuery(args: Args): Promise<unknown> {
  const db = optionalDatabase(args);
  const name = requiredString(args, 'name');
  requireQuery(db, name);
  await deleteItem({ kind: 'query', name, database: db?.name ?? null }).catch((error: unknown) => {
    throw cleanIpcError(error);
  });
  return { deleted: name };
}

function formatCell(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'bigint') return Number.isSafeInteger(Number(value)) ? Number(value) : String(value);
  if (typeof value === 'string' && value.length > MAX_CELL_LENGTH) return `${value.slice(0, MAX_CELL_LENGTH)}… (${value.length} characters)`;
  return value;
}

function describeResult(result: QueryResult, limit: number): unknown {
  const rows = result.rows.slice(0, limit).map((row) => row.values.map(formatCell));
  const knownCount = !result.hasMore || result.count > result.rows.length;
  return {
    name: result.name,
    columns: describeColumns(result),
    rows,
    totalRows: knownCount ? result.count : null,
    hasMoreRows: knownCount ? result.count > rows.length : true,
  };
}

function queryTabFor(name: string, database: string | null): Tab | undefined {
  return topTabs.tabs.find((tab) => tab.kind === 'query' && tab.queryName === name && tab.database === database);
}

async function runQuery(args: Args): Promise<unknown> {
  const sql = requiredString(args, 'sql');
  const database = optionalDatabase(args)?.name ?? null;
  const name = optionalString(args, 'name') === null ? null : requiredString(args, 'name');
  const limit = Math.min(wholeNumber(args, 'max_rows', MCP_DEFAULT_ROWS), MCP_MAX_ROWS);
  const activate = optionalBoolean(args, 'activate', true);
  if (name !== null && database === null && csvTables.some((table) => table.name === name)) {
    throw new Error(`"${name}" is a Workspace table, so a query can't be saved under that name.`);
  }
  const tab = (name === null ? undefined : queryTabFor(name, database))
    ?? topTabs.add('query', name ?? 'New query', { sql, database, queryName: name ?? undefined }, activate);
  tab.sql = sql;
  topTabs.activate(tab.id, activate);
  return describeResult(await runTabQuery(tab, sql, activate), limit);
}

function describeTab(store: TabStore, tab: Tab, position: number): unknown {
  return {
    id: tab.id,
    position,
    title: tab.title,
    database: tab.database,
    active: store.activeId === tab.id,
    ...(tab.kind === 'query' ? { savedQuery: tab.queryName, sql: tab.sql, running: tab.running, error: tab.error } : {}),
  };
}

function describeTabIn(store: TabStore, tab: Tab): unknown {
  return describeTab(store, tab, store.tabs.indexOf(tab));
}

function listTabs(): unknown {
  return {
    queryTabs: topTabs.tabs.map((tab, index) => describeTab(topTabs, tab, index)),
    resultTabs: bottomTabs.tabs.map((tab, index) => describeTab(bottomTabs, tab, index)),
  };
}

function openQueryTabTool(args: Args): unknown {
  const db = optionalDatabase(args);
  const database = db?.name ?? null;
  const name = optionalString(args, 'name');
  const activate = optionalBoolean(args, 'activate', true);
  if (name !== null) {
    const query = requireQuery(db, name);
    return describeTabIn(topTabs, openQueryTab(query.name, query.sql, database, activate));
  }
  return describeTabIn(topTabs, topTabs.add('query', 'New query', { sql: optionalString(args, 'sql') ?? '', database }, activate));
}

async function openResultTab(args: Args): Promise<unknown> {
  const db = optionalDatabase(args);
  const name = requiredString(args, 'name');
  const activate = optionalBoolean(args, 'activate', true);
  let tab: Tab;
  if (db === null) {
    if (csvTables.some((table) => table.name === name)) tab = await openCsvResult(name, activate);
    else if (queries.some((query) => query.name === name)) tab = await openQueryResult(name, activate);
    else throw new Error(`There's no Workspace table or saved query named "${name}".`);
  } else if (db.tables.some((table) => table.name === name)) {
    tab = await openDbTableResult(db.name, name, activate);
  } else {
    const query = db.queries.find((candidate) => candidate.name === name);
    if (!query) throw new Error(`${db.name} has no table or saved query named "${name}". Call list_tables or list_queries to see them.`);
    tab = await openDbQueryResult(db.name, query.name, query.sql, activate);
  }
  return describeTabIn(bottomTabs, tab);
}

function findTab(args: Args): { store: TabStore; tab: Tab } {
  const id = wholeNumber(args, 'id');
  for (const store of [topTabs, bottomTabs]) {
    const tab = store.tabs.find((candidate) => candidate.id === id);
    if (tab) return { store, tab };
  }
  throw new Error(`There's no open tab with id ${id}. Call list_tabs to see the tabs.`);
}

function moveTab(args: Args): unknown {
  const { store, tab } = findTab(args);
  store.move(tab.id, wholeNumber(args, 'index'));
  return describeTabIn(store, tab);
}

function closeTab(args: Args): unknown {
  const { store, tab } = findTab(args);
  store.close(tab.id);
  return { closed: tab.id };
}

const TOOLS: Record<string, (args: Args) => unknown> = {
  list_sources: listSources,
  list_tables: listTables,
  import_csv: importCsv,
  rename_table: renameTable,
  delete_table: deleteTable,
  download_to_workspace: downloadToWorkspaceTool,
  list_queries: listQueries,
  rename_query: renameQuery,
  delete_query: deleteQuery,
  run_query: runQuery,
  list_tabs: listTabs,
  open_query_tab: openQueryTabTool,
  open_result_tab: openResultTab,
  move_tab: moveTab,
  close_tab: closeTab,
};

async function callTool(tool: string, args: Args): Promise<unknown> {
  await projectStarted();
  const run = TOOLS[tool];
  if (!run) throw new Error(`Unknown tool: ${tool}`);
  return run(args);
}

export function listenForMcpCalls(): () => void {
  return window.electron.onMcpCall(callTool);
}
