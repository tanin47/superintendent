import { reportError } from './errorReporting';
import { MCP_DEFAULT_ROWS, MCP_MAX_ROWS } from '../common/mcp';
import { isSnowflakeConnection, isSqliteConnection } from '../common/types';
import type { DatabaseConnection, Filter, FilterOp, QueryColumn, QueryResult, QueryResultType, QueryRow, Sort } from '../common/types';
import { projectStarted } from './projectFile.svelte';
import { cleanIpcError, databases, downloadToWorkspace, ENGINES, findDatabase, readDatabaseRows, refreshDatabase, requeryStoreResult, type Database } from './databaseStore.svelte';
import { queries } from './queryStore.svelte';
import { runTabQuery } from './queryRunner';
import { csvTables } from './tableStore.svelte';
import { bottomTabs, topTabs, type Tab, type TabSelection, type TabStore } from './tabStore.svelte';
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
import { track } from './tracking';
import { CHART_TYPES, fitChart, isNumericColumn, type ChartConfig, type ChartType } from '../common/chart';
import { pivotEnabled, resultView, savedChartConfig, savedPivotConfig, setChartConfig, setPivotConfig, setResultView } from './chartStore.svelte';
import { PIVOT_AGGREGATES, PIVOT_BUCKETS, fitPivot, guessPivot, needsNumber, type PivotAggregate, type PivotBucket, type PivotField, type PivotValue } from '../common/pivot';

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

async function importFile(args: Args): Promise<unknown> {
  const path = requiredString(args, 'path');
  const replacing = optionalString(args, 'replace_table');
  if (replacing !== null) requireWorkspaceTable(replacing);
  if (!(await window.electron.confirmAgentImport(path))) throw new Error('The user didn\'t allow importing this file.');
  let result: QueryResult;
  try {
    result = await window.electron.importCsv({
      path,
      withHeader: optionalBoolean(args, 'with_header', true),
      autoDetectTypes: true,
      delimiter: optionalString(args, 'delimiter') ?? (await window.electron.detectCsvDelimiter(path)) ?? ',',
      replaceTableName: replacing,
    });
  } catch (error) {
    throw cleanIpcError(error);
  }
  addImportedCsv(result, optionalBoolean(args, 'activate', true));
  return { name: result.name, columns: describeColumns(result), totalRows: result.count };
}

function requireNewWorkspaceName(name: string): void {
  if (workspaceNameTaken(name)) throw new Error(`The Workspace already has a table or query table named "${name}".`);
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
      throw new Error(`The Workspace already has a table or query table named "${target}". Pass a different new_name, or pass replace_table to replace a table.`);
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
  try {
    return describeResult(await runTabQuery(tab, sql, activate, tab.queryName, true), limit);
  } catch (error) {
    if (database === null) throw error;
    throw new Error(`${error instanceof Error ? error.message : String(error)}\n\nQueries from AI agents run read-only, so they can't change data. To change data, open a query tab with the SQL using open_query_tab and ask the user to review and run it.`);
  }
}

function describeTab(store: TabStore, tab: Tab, position: number): unknown {
  return {
    id: tab.id,
    position,
    title: tab.title,
    database: tab.database,
    active: store.activeId === tab.id,
    pinned: tab.pinned,
    ...(tab.kind === 'query' ? { savedQuery: tab.queryName, sql: tab.sql, unsaved: tab.dirty, running: tab.running, error: tab.error } : {}),
    ...(tab.result && tab.result.filters.length > 0 ? { filters: plainFilters(tab.result.filters) } : {}),
    ...(tab.result && tab.result.sorts.length > 0 ? { sorts: plainSorts(tab.result.sorts) } : {}),
    ...(tab.result && tab.selection ? { selection: describeSelection(tab.selection, tab.result.columns) } : {}),
    ...(tab.result && pivotEnabled(tab.database, tab.result.name) ? { pivot: describePivot(tab.database, tab.result) } : {}),
    ...(tab.result && resultView(tab.database, tab.result.name) === 'chart' ? { chart: describeChart(tab.database, tab.result) } : {}),
  };
}

function describeChart(database: string | null, result: QueryResult): unknown {
  const { type, x, y, splitBy, stacked, logScale } = fitChart(savedChartConfig(database, result.name), chartColumnsOf(result));
  if (pivotEnabled(database, result.name)) return { type, stacked, log_scale: logScale, plots: 'pivot' };
  return { type, x, y, split_by: splitBy, stacked, log_scale: logScale };
}

function describePivot(database: string | null, result: QueryResult): unknown {
  const { enabled, rows, column, value } = fitPivot(savedPivotConfig(database, result.name), chartColumnsOf(result));
  return { enabled, rows, column, value: value.column === null ? { aggregate: value.aggregate } : value };
}

function chartColumnsOf(result: QueryResult): { name: string; tpe: QueryColumn['tpe'] }[] {
  return result.columns.map((column) => ({ name: column.name, tpe: column.tpe }));
}

function describeSelection({ selectedRowRange, selectedColRange }: TabSelection, columns: QueryColumn[]): unknown {
  return {
    rows: selectedRowRange === null ? 'all' : { from: selectedRowRange.start, to: selectedRowRange.end },
    columns: selectedColRange === null ? 'all' : columns.slice(selectedColRange.start, selectedColRange.end + 1).map((column) => column.name),
  };
}

function plainFilters(filters: Filter[]): Filter[] {
  return filters.map(({ name, op, value }) => ({ name, op, value }));
}

function plainSorts(sorts: Sort[]): Sort[] {
  return sorts.map(({ name, direction }) => ({ name, direction }));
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

type ResultSource = { name: string; database: string | null; type: QueryResultType; filters: Filter[]; sorts: Sort[] };
type ResultPage = { columns: QueryColumn[]; rows: QueryRow[]; total: number | null; hasMore: boolean };

function resultSource(args: Args): ResultSource {
  if (args.id !== undefined && args.id !== null) {
    if (optionalString(args, 'name') !== null) throw new Error('Pass either id or name, not both.');
    const id = wholeNumber(args, 'id');
    const tab = bottomTabs.tabs.find((candidate) => candidate.id === id);
    if (!tab?.result) throw new Error(`There's no result tab with id ${id}. Call list_tabs to see the result tabs.`);
    const { name, type, filters, sorts } = tab.result;
    return {
      name,
      database: tab.database,
      type,
      filters: plainFilters(filters),
      sorts: plainSorts(sorts),
    };
  }
  const db = optionalDatabase(args);
  const name = requiredString(args, 'name');
  if (db === null) {
    if (csvTables.some((table) => table.name === name)) return { name, database: null, type: 'csv', filters: [], sorts: [] };
    if (queries.some((query) => query.name === name)) return { name, database: null, type: 'query', filters: [], sorts: [] };
    throw new Error(`There's no Workspace table or saved query named "${name}".`);
  }
  if (!db.tables.some((table) => table.name === name) && !db.queries.some((query) => query.name === name)) {
    throw new Error(`${db.name} has no table or saved query named "${name}". Call list_tables or list_queries to see them.`);
  }
  return { name, database: db.name, type: 'query', filters: [], sorts: [] };
}

async function readWorkspacePage({ name, type, filters, sorts }: ResultSource, offset: number, limit: number): Promise<ResultPage> {
  try {
    const first = await window.electron.queryTable(name, type, filters, sorts);
    const loaded = offset + limit <= first.rows.length || first.rows.length >= first.count;
    const rows = loaded ? first.rows.slice(offset, offset + limit) : (await window.electron.loadMore(name, filters, sorts, offset)).slice(0, limit);
    return { columns: first.columns, rows, total: first.count, hasMore: offset + rows.length < first.count };
  } catch (error) {
    throw cleanIpcError(error);
  }
}

async function readDatabasePage({ name, database, filters, sorts }: ResultSource, offset: number, limit: number): Promise<ResultPage> {
  const result = await readDatabaseRows(database!, name, filters, sorts, offset);
  return { columns: result.columns, rows: result.rows.slice(0, limit), total: result.count, hasMore: result.hasMore || result.rows.length > limit };
}

async function readResult(args: Args): Promise<unknown> {
  const source = resultSource(args);
  const offset = wholeNumber(args, 'offset', 0);
  const limit = Math.min(wholeNumber(args, 'max_rows', MCP_DEFAULT_ROWS), MCP_MAX_ROWS);
  const page = source.database === null ? await readWorkspacePage(source, offset, limit) : await readDatabasePage(source, offset, limit);
  return {
    name: source.name,
    ...(source.database === null ? {} : { database: source.database }),
    ...(source.filters.length > 0 ? { filters: source.filters } : {}),
    ...(source.sorts.length > 0 ? { sorts: source.sorts } : {}),
    columns: page.columns.map((column) => ({ name: column.name, type: column.tpe })),
    offset,
    rows: page.rows.map((row) => row.values.map(formatCell)),
    totalRows: page.total,
    hasMoreRows: page.hasMore,
  };
}

const VALUE_OPS: FilterOp[] = ['eq', 'gt', 'lt', 'gte', 'lte'];
const NULL_OPS: FilterOp[] = ['is_null', 'is_not_null'];

function requireResultTab(args: Args): Tab & { result: QueryResult } {
  const id = wholeNumber(args, 'id');
  const tab = bottomTabs.tabs.find((candidate) => candidate.id === id);
  if (!tab?.result) throw new Error(`There's no result tab with id ${id}. Call list_tabs to see the result tabs.`);
  return tab as Tab & { result: QueryResult };
}

function requireColumn(columns: QueryColumn[], value: unknown, what: string): string {
  if (typeof value !== 'string' || !columns.some((column) => column.name === value)) {
    throw new Error(`${what} must name one of the columns: ${columns.map((column) => column.name).join(', ')}.`);
  }
  return value;
}

function parseFilters(value: unknown, columns: QueryColumn[]): Filter[] {
  if (!Array.isArray(value)) throw new Error('filters must be a list.');
  return value.map((entry: Record<string, unknown>) => {
    const name = requireColumn(columns, entry?.column, 'Each filter\'s column');
    const op = entry.op as FilterOp;
    if (NULL_OPS.includes(op)) return { name, op, value: null };
    if (!VALUE_OPS.includes(op)) throw new Error(`A filter's op must be one of: ${[...VALUE_OPS, ...NULL_OPS].join(', ')}.`);
    if (typeof entry.value !== 'string' && typeof entry.value !== 'number' && typeof entry.value !== 'boolean') {
      throw new Error(`The filter on ${name} needs a value.`);
    }
    return { name, op, value: String(entry.value) };
  });
}

function parseSorts(value: unknown, columns: QueryColumn[]): Sort[] {
  if (!Array.isArray(value)) throw new Error('sorts must be a list.');
  return value.map((entry: Record<string, unknown>) => {
    const name = requireColumn(columns, entry?.column, 'Each sort\'s column');
    const direction = entry.direction ?? 'asc';
    if (direction !== 'asc' && direction !== 'desc') throw new Error(`The sort on ${name} must be asc or desc.`);
    return { name, direction };
  });
}

async function setResultTabFilterAndSort(args: Args): Promise<unknown> {
  const tab = requireResultTab(args);
  const { result } = tab;
  const filters = args.filters === undefined || args.filters === null ? plainFilters(result.filters) : parseFilters(args.filters, result.columns);
  const sorts = args.sorts === undefined || args.sorts === null ? plainSorts(result.sorts) : parseSorts(args.sorts, result.columns);
  const limit = Math.min(wholeNumber(args, 'max_rows', MCP_DEFAULT_ROWS), MCP_MAX_ROWS);
  let requeried: QueryResult;
  try {
    requeried = await (requeryStoreResult(tab.database, result.name, filters, sorts) ?? window.electron.queryTable(result.name, result.type, filters, sorts));
  } catch (error) {
    throw cleanIpcError(error);
  }
  tab.result = requeried;
  bottomTabs.activate(tab.id, optionalBoolean(args, 'activate', true));
  return {
    id: tab.id,
    ...(filters.length > 0 ? { filters } : {}),
    ...(sorts.length > 0 ? { sorts } : {}),
    ...(describeResult(requeried, limit) as object),
  };
}

function parseRowRange(value: unknown, loaded: number): TabSelection['selectedRowRange'] {
  if (value === undefined || value === null) return null;
  const range = value as Args;
  const from = wholeNumber(range, 'from');
  const to = wholeNumber(range, 'to', from);
  if (to < from) throw new Error('rows.to must not be smaller than rows.from.');
  if (to >= loaded) {
    throw new Error(`The tab has loaded rows 0 to ${loaded - 1}. Filter or sort the tab so the rows to select come first.`);
  }
  return { start: from, end: to };
}

function parseColumnRange(value: unknown, columns: QueryColumn[]): TabSelection['selectedColRange'] {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value) || value.length === 0) throw new Error('columns must be a non-empty list of column names.');
  const indexes = value.map((name) => {
    const index = columns.findIndex((column) => column.name === name);
    if (index === -1) throw new Error(`columns must name the tab's columns: ${columns.map((column) => column.name).join(', ')}.`);
    return index;
  });
  const start = Math.min(...indexes);
  const end = Math.max(...indexes);
  if (end - start + 1 !== new Set(indexes).size) {
    throw new Error(`The selected columns must be next to each other. The tab's columns are, in order: ${columns.map((column) => column.name).join(', ')}.`);
  }
  return { start, end };
}

function setResultTabSelection(args: Args): unknown {
  const tab = requireResultTab(args);
  const { result } = tab;
  const loaded = result.rows.length + (result.insertedRows?.length ?? 0);
  const selectedRowRange = parseRowRange(args.rows, loaded);
  const selectedColRange = parseColumnRange(args.columns, result.columns);
  tab.selection = selectedRowRange === null && selectedColRange === null ? null : { selectedRowRange, selectedColRange };
  tab.revealSelection = tab.selection !== null;
  if (tab.selection !== null) setResultView(tab.database, result.name, 'table');
  bottomTabs.activate(tab.id, optionalBoolean(args, 'activate', true));
  return { id: tab.id, selection: tab.selection === null ? null : describeSelection(tab.selection, result.columns) };
}

function optionalColumn(args: Args, key: string, columns: QueryColumn[], fallback: string | null): string | null {
  if (!(key in args) || args[key] === undefined) return fallback;
  if (args[key] === null) return null;
  return requireColumn(columns, args[key], key);
}

function setResultTabChart(args: Args): unknown {
  const tab = requireResultTab(args);
  const { result } = tab;
  const view = args.view ?? 'chart';
  if (view !== 'chart' && view !== 'table') throw new Error('view must be chart or table.');
  if (pivotEnabled(tab.database, result.name) && ['x', 'y', 'split_by'].some((key) => args[key] !== undefined)) {
    throw new Error('The tab is pivoted, so the chart plots the pivot. Change its rows, column and value with set_result_tab_pivot, or turn the pivot off first.');
  }
  const columns = chartColumnsOf(result);
  const current = fitChart(savedChartConfig(tab.database, result.name), columns);
  const type = (args.type ?? current.type) as ChartType;
  if (!CHART_TYPES.includes(type)) throw new Error(`type must be one of: ${CHART_TYPES.join(', ')}.`);
  let y = current.y;
  if (args.y !== undefined && args.y !== null) {
    if (!Array.isArray(args.y) || args.y.length === 0) throw new Error('y must be a non-empty list of column names.');
    const numeric = result.columns.filter((column) => isNumericColumn(column.tpe)).map((column) => column.name);
    y = args.y.map((name) => {
      if (typeof name !== 'string' || !numeric.includes(name)) {
        throw new Error(numeric.length === 0 ? 'The result has no number columns to plot.' : `y must name number columns: ${numeric.join(', ')}.`);
      }
      return name;
    });
  }
  const requested: ChartConfig = {
    type,
    x: optionalColumn(args, 'x', result.columns, current.x),
    y,
    splitBy: optionalColumn(args, 'split_by', result.columns, current.splitBy),
    stacked: optionalBoolean(args, 'stacked', current.stacked),
    logScale: optionalBoolean(args, 'log_scale', current.logScale),
  };
  setChartConfig(tab.database, result.name, fitChart(requested, columns));
  setResultView(tab.database, result.name, view);
  bottomTabs.activate(tab.id, optionalBoolean(args, 'activate', true));
  return { id: tab.id, view, chart: describeChart(tab.database, result) };
}

function parsePivotField(value: unknown, columns: QueryColumn[], what: string): PivotField {
  if (typeof value !== 'object' || value === null) throw new Error(`${what} must be an object with a column.`);
  const { column, bucket } = value as { column?: unknown; bucket?: unknown };
  const name = requireColumn(columns, column, `${what}.column`);
  if (bucket !== undefined && bucket !== null && !PIVOT_BUCKETS.includes(bucket as PivotBucket)) throw new Error(`${what}.bucket must be one of: ${PIVOT_BUCKETS.join(', ')}.`);
  const isTime = columns.find((candidate) => candidate.name === name)!.tpe === 'timestamp';
  return { column: name, bucket: isTime ? ((bucket as PivotBucket | undefined) ?? 'day') : null };
}

function parsePivotValue(value: unknown, columns: QueryColumn[]): PivotValue {
  if (typeof value !== 'object' || value === null) throw new Error('value must be an object with an aggregate.');
  const { aggregate, column } = value as { aggregate?: unknown; column?: unknown };
  if (!PIVOT_AGGREGATES.includes(aggregate as PivotAggregate)) throw new Error(`aggregate must be one of: ${PIVOT_AGGREGATES.join(', ')}.`);
  if (aggregate === 'count') return { aggregate: 'count', column: null };
  const name = requireColumn(columns, column, `The column of ${aggregate}`);
  if (needsNumber(aggregate as PivotAggregate) && !isNumericColumn(columns.find((candidate) => candidate.name === name)!.tpe)) {
    const numeric = columns.filter((candidate) => isNumericColumn(candidate.tpe)).map((candidate) => candidate.name);
    throw new Error(numeric.length === 0 ? `The result has no number columns to ${aggregate}.` : `${aggregate} needs a number column: ${numeric.join(', ')}.`);
  }
  return { aggregate: aggregate as PivotAggregate, column: name };
}

function setResultTabPivot(args: Args): unknown {
  const tab = requireResultTab(args);
  const { result } = tab;
  const columns = chartColumnsOf(result);
  const saved = savedPivotConfig(tab.database, result.name);
  const current = saved === null ? guessPivot(columns) : fitPivot(saved, columns);
  if (args.view !== undefined && args.view !== 'table' && args.view !== 'chart') throw new Error('view must be table or chart.');
  let rows = current.rows;
  if (args.rows !== undefined && args.rows !== null) {
    if (!Array.isArray(args.rows)) throw new Error('rows must be a list.');
    rows = args.rows.map((field, index) => ({ ...parsePivotField(field, result.columns, `rows[${index}]`), bucket: null }));
  }
  let column = current.column;
  if (args.column === null) column = null;
  else if (args.column !== undefined) column = parsePivotField(args.column, result.columns, 'column');
  if (column !== null && rows.some((field) => field.column === column!.column)) throw new Error(`${column.column} can't be both a row and the column.`);
  let value = current.value;
  if (args.value !== undefined && args.value !== null) value = parsePivotValue(args.value, result.columns);
  const enabled = optionalBoolean(args, 'enabled', true);
  setPivotConfig(tab.database, result.name, fitPivot({ enabled, rows, column, value }, columns));
  if (args.view !== undefined) setResultView(tab.database, result.name, args.view);
  bottomTabs.activate(tab.id, optionalBoolean(args, 'activate', true));
  return { id: tab.id, view: resultView(tab.database, result.name), pivot: describePivot(tab.database, result) };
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

function setTabPinned(args: Args): unknown {
  const { store, tab } = findTab(args);
  if (tab.pinned !== optionalBoolean(args, 'pinned', true)) store.togglePin(tab.id);
  return describeTabIn(store, tab);
}

function closeTab(args: Args): unknown {
  const { store, tab } = findTab(args);
  if (tab.pinned) throw new Error(`The tab "${tab.title}" is pinned, so it stays open. Leave it open unless the user asks to close it, in which case unpin it with set_tab_pinned first.`);
  store.close(tab.id);
  return { closed: tab.id };
}

const TOOLS: Record<string, (args: Args) => unknown> = {
  list_sources: listSources,
  list_tables: listTables,
  import_file: importFile,
  rename_table: renameTable,
  delete_table: deleteTable,
  download_to_workspace: downloadToWorkspaceTool,
  list_queries: listQueries,
  rename_query: renameQuery,
  delete_query: deleteQuery,
  run_query: runQuery,
  read_result: readResult,
  set_result_tab_filter_and_sort: setResultTabFilterAndSort,
  set_result_tab_selection: setResultTabSelection,
  set_result_tab_chart: setResultTabChart,
  set_result_tab_pivot: setResultTabPivot,
  list_tabs: listTabs,
  open_query_tab: openQueryTabTool,
  open_result_tab: openResultTab,
  move_tab: moveTab,
  set_tab_pinned: setTabPinned,
  close_tab: closeTab,
};

async function callTool(tool: string, args: Args): Promise<unknown> {
  await projectStarted();
  const run = TOOLS[tool];
  if (!run) throw new Error(`Unknown tool: ${tool}`);
  track('mcp_tool', { tool });
  try {
    return await run(args);
  } catch (error) {
    reportError('Failed to run an MCP tool', error);
    throw error;
  }
}

export function listenForMcpCalls(): () => void {
  return window.electron.onMcpCall(callTool);
}
