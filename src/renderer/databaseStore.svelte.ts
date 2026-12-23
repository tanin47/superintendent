import { isClickhouseConnection, isMysqlConnection, isSnowflakeConnection, isSqliteConnection, isSqlServerConnection } from '../common/types';
import { isIpcError, reportError } from './errorReporting';
import { isReported, markReported } from '../common/reportedErrors';
import type { ClickhouseConnectionConfig, MysqlConnectionConfig, ColumnStats, ColumnType, CopySelection, DatabaseConnection, DatabaseEngine, CsvExportResult, CsvExportSource, DatabaseQueryResult, DatabaseTableInfo, Filter, InsertValues, PostgresConnectionConfig, DatabaseSource, SavedDatabase, PostgresSslMode, SnowflakeAuth, SnowflakeConnectionConfig, SqlServerConnectionConfig, TableRef, QueryColumn, QueryResult, QueryRow, QueryRowId, Sort, StatsColumn } from '../common/types';
import { getRandomName } from '../database/randomName';
import { queries } from './queryStore.svelte';
import { csvTables, saveCsvTable } from './tableStore.svelte';
import { bottomTabs, topTabs } from './tabStore.svelte';
import { markDirty } from './projectStore.svelte';
import { deleteDatabaseCharts, renameDatabaseCharts } from './chartStore.svelte';
import type { ChartRows } from '../common/chart';
import type { PivotGroups, PivotQuery } from '../common/pivot';
import { ONE_QUERY_AT_A_TIME } from '../common/queryErrorHints';

export type { DatabaseEngine };

export type EngineInfo = { label: string; icon: string; description: string; port: number | null; urlScheme: string | null; supported: boolean; editable: boolean };

export const ENGINES: Record<DatabaseEngine, EngineInfo> = {
  postgresql: { label: 'PostgreSQL', icon: 'ph-database', description: 'Also Supabase, Neon and CockroachDB', port: 5432, urlScheme: 'postgres', supported: true, editable: true },
  sqlite: { label: 'SQLite', icon: 'ph-file', description: 'A database file on this computer', port: null, urlScheme: null, supported: true, editable: true },
  mysql: { label: 'MySQL', icon: 'ph-database', description: 'Also MariaDB and PlanetScale', port: 3306, urlScheme: 'mysql', supported: true, editable: true },
  sqlserver: { label: 'SQL Server', icon: 'ph-database', description: 'Also Azure SQL Database', port: 1433, urlScheme: 'sqlserver', supported: true, editable: true },
  snowflake: { label: 'Snowflake', icon: 'ph-snowflake', description: 'Cloud data warehouse', port: null, urlScheme: null, supported: true, editable: false },
  clickhouse: { label: 'ClickHouse', icon: 'ph-lightning', description: 'Self-hosted or ClickHouse Cloud', port: 8443, urlScheme: 'https', supported: true, editable: false },
};

export type ConnectionConfig = {
  engine: DatabaseEngine;
  name: string;
  hue: number;
  host: string;
  port: string;
  database: string;
  user: string;
  password: string;
  ssl: string;
  account: string;
  warehouse: string;
  schema: string;
  role: string;
  auth: SnowflakeAuth;
  token: string;
  privateKey: string;
  privateKeyFile: string;
  passphrase: string;
  file: string;
  bookmark: string;
};
export type ColumnSpec = { name: string; tpe: ColumnType };
export type DatabaseTable = { name: string; columns: ColumnSpec[]; rowCount: number; source?: { schema: string; name: string } };
export type DatabaseQuery = { name: string; sql: string; columns: ColumnSpec[] };
export type Database = {
  id: string;
  name: string;
  engine: DatabaseEngine;
  hue: number;
  tables: DatabaseTable[];
  queries: DatabaseQuery[];
  connection?: DatabaseConnection;
  error?: string;
  loadingTables?: boolean;
};

export const DATABASE_HUES = [250, 25, 150, 195, 340];

export const databases = $state<Database[]>([]);

export function findDatabase(name: string | null): Database | undefined {
  return databases.find((database) => database.name === name);
}

export function nextDatabaseHue(): number {
  return DATABASE_HUES.find((hue) => !databases.some((database) => database.hue === hue)) ?? DATABASE_HUES[0];
}

function requireSupportedEngine(engine: DatabaseEngine): void {
  if (!ENGINES[engine].supported) throw new Error(`${ENGINES[engine].label} isn't supported yet.`);
}

function parsePort(config: ConnectionConfig): number {
  const port = Number(config.port);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error(`"${config.port}" isn't a valid port.`);
  return port;
}

function toPostgresConnection(config: ConnectionConfig): PostgresConnectionConfig {
  const port = parsePort(config);
  return {
    host: config.host.trim(),
    port,
    database: config.database.trim(),
    user: config.user.trim(),
    password: config.password,
    ssl: config.ssl as PostgresSslMode,
  };
}

function toClickhouseConnection(config: ConnectionConfig): ClickhouseConnectionConfig {
  return {
    kind: 'clickhouse',
    host: config.host.trim(),
    port: parsePort(config),
    database: config.database.trim(),
    user: config.user.trim(),
    password: config.password,
    secure: config.ssl === 'on',
  };
}

function toMysqlConnection(config: ConnectionConfig): MysqlConnectionConfig {
  return {
    kind: 'mysql',
    host: config.host.trim(),
    port: parsePort(config),
    database: config.database.trim(),
    user: config.user.trim(),
    password: config.password,
    ssl: config.ssl === 'on',
  };
}

function toSqlServerConnection(config: ConnectionConfig): SqlServerConnectionConfig {
  return {
    kind: 'sqlserver',
    host: config.host.trim(),
    port: parsePort(config),
    database: config.database.trim(),
    user: config.user.trim(),
    password: config.password,
    encrypt: config.ssl === 'on',
  };
}

function toSnowflakeConnection(config: ConnectionConfig): SnowflakeConnectionConfig {
  const account = config.account.trim();
  if (account === '') throw new Error('Enter the Snowflake account identifier.');
  if (config.database.trim() === '') throw new Error('Enter the Snowflake database to connect to.');
  const keypair = config.auth === 'keypair';
  return {
    kind: 'snowflake',
    account,
    user: config.user.trim(),
    auth: config.auth,
    token: keypair ? '' : config.token.trim(),
    privateKey: keypair ? config.privateKey : '',
    privateKeyFile: keypair ? config.privateKeyFile : '',
    passphrase: keypair ? config.passphrase : '',
    warehouse: config.warehouse.trim(),
    role: config.role.trim(),
    database: config.database.trim(),
    schema: config.schema.trim(),
  };
}

function toConnection(config: ConnectionConfig): DatabaseConnection {
  if (config.engine === 'snowflake') return toSnowflakeConnection(config);
  if (config.engine === 'clickhouse') return toClickhouseConnection(config);
  if (config.engine === 'mysql') return toMysqlConnection(config);
  if (config.engine === 'sqlserver') return toSqlServerConnection(config);
  if (config.engine !== 'sqlite') return toPostgresConnection(config);
  const file = config.file.trim();
  if (file === '') throw new Error('Choose a SQLite database file.');
  return config.bookmark === '' ? { file } : { file, bookmark: config.bookmark };
}

function defaultSchemas(connection: DatabaseConnection): string[] {
  if (isClickhouseConnection(connection)) return [connection.database || 'default'];
  if (isSnowflakeConnection(connection)) return [(connection.schema || 'PUBLIC').toUpperCase()];
  if (isMysqlConnection(connection)) return connection.database ? [connection.database] : [];
  if (isSqlServerConnection(connection)) return ['dbo'];
  if (isSqliteConnection(connection)) return ['main'];
  return ['public'];
}

function toDatabaseTables(tables: DatabaseTableInfo[], connection: DatabaseConnection): DatabaseTable[] {
  const schemas = defaultSchemas(connection);
  return tables.map((table) => ({
    name: schemas.includes(table.schema) ? table.name : `${table.schema}.${table.name}`,
    columns: table.columns,
    rowCount: 0,
    source: { schema: table.schema, name: table.name },
  }));
}

export function cleanIpcError(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  const cleaned = new Error(message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
  return isReported(error) || isIpcError(error) ? markReported(cleaned) : cleaned;
}

async function loadTables(connection: DatabaseConnection): Promise<DatabaseTableInfo[]> {
  try {
    return await window.electron.databaseLoadTables(connection);
  } catch (error) {
    throw cleanIpcError(error);
  }
}

function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(new Error('Canceled')));
    promise.then(resolve, reject);
  });
}

type RemoteSource = { kind: 'query'; sql: string } | { kind: 'table'; sql: string; table: TableRef };

const remoteSources = new Map<string, RemoteSource>();

// Only the user's Run button may write. Loading more rows, filtering, sorting and agents run the saved SQL again read-only.
function fetchRemote(db: Database, source: RemoteSource, filters: Filter[], sorts: Sort[], offset: number, readOnly = true, reportErrors = true): Promise<DatabaseQueryResult> {
  const connection = $state.snapshot(db.connection!);
  const request = source.kind === 'table'
    ? window.electron.databaseViewTable(connection, source.table, filters, sorts, offset)
    : window.electron.databaseRunQuery(connection, source.sql, filters, sorts, offset, readOnly, reportErrors);
  return request.catch((error: unknown) => {
    throw cleanIpcError(error);
  });
}

async function runRemote(db: Database, name: string, source: RemoteSource, filters: Filter[], sorts: Sort[], signal?: AbortSignal, readOnly = true, reportErrors = true): Promise<QueryResult> {
  const result = await abortable(fetchRemote(db, source, filters, sorts, 0, readOnly, reportErrors), signal);
  remoteSources.set(mockKey(db.name, name), source);
  return {
    name,
    sql: source.sql,
    columns: result.columns,
    rows: result.rows,
    count: result.count ?? result.rows.length,
    hasMore: result.hasMore,
    keyColumns: result.keyColumns,
    type: 'query',
    filters,
    sorts,
  };
}

function quoteIdentifier(name: string, engine?: DatabaseEngine): string {
  if (engine === 'mysql') return `\`${name.replaceAll('`', '``')}\``;
  if (engine === 'sqlserver') return `[${name.replaceAll(']', ']]')}]`;
  return `"${name.replaceAll('"', '""')}"`;
}

function pluralizeTables(count: number): string {
  return `${count.toLocaleString()} table${count === 1 ? '' : 's'}`;
}

export async function testConnection(config: ConnectionConfig): Promise<string> {
  requireSupportedEngine(config.engine);
  const tables = await loadTables(toConnection(config));
  return `Connected · ${pluralizeTables(tables.length)}`;
}

export async function addDatabase(config: ConnectionConfig): Promise<void> {
  if (findDatabase(config.name)) throw new Error(`A database named "${config.name}" already exists.`);
  requireSupportedEngine(config.engine);
  const connection = toConnection(config);
  const tables = toDatabaseTables(await loadTables(connection), connection);
  if (findDatabase(config.name)) throw new Error(`A database named "${config.name}" already exists.`);
  const db: Database = { id: crypto.randomUUID(), name: config.name, engine: config.engine, hue: config.hue, tables, queries: [], connection };
  databases.push(db);
  persistDatabase(db);
  window.electron.track('add_database', { engine: db.engine });
}

export function toConnectionConfig(db: Database): ConnectionConfig {
  const connection = db.connection!;
  const sqlite = isSqliteConnection(connection) ? connection : null;
  const clickhouse = isClickhouseConnection(connection) ? connection : null;
  const snowflake = isSnowflakeConnection(connection) ? connection : null;
  const mysql = isMysqlConnection(connection) ? connection : null;
  const sqlserver = isSqlServerConnection(connection) ? connection : null;
  const postgres = sqlite || clickhouse || snowflake || mysql || sqlserver ? null : connection as PostgresConnectionConfig;
  const server = postgres ?? clickhouse ?? mysql ?? sqlserver;
  return {
    engine: db.engine,
    name: db.name,
    hue: db.hue,
    host: server?.host ?? '',
    port: server ? String(server.port) : '',
    database: server?.database ?? snowflake?.database ?? '',
    user: server?.user ?? snowflake?.user ?? '',
    password: server?.password ?? '',
    ssl: clickhouse ? (clickhouse.secure ? 'on' : 'off') : mysql ? (mysql.ssl ? 'on' : 'off') : sqlserver ? (sqlserver.encrypt ? 'on' : 'off') : postgres?.ssl ?? '',
    account: snowflake?.account ?? '',
    warehouse: snowflake?.warehouse ?? '',
    schema: snowflake?.schema ?? '',
    role: snowflake?.role ?? '',
    auth: snowflake?.auth ?? 'token',
    token: snowflake?.token ?? '',
    privateKey: snowflake?.privateKey ?? '',
    privateKeyFile: snowflake?.privateKeyFile ?? '',
    passphrase: snowflake?.passphrase ?? '',
    file: sqlite?.file ?? '',
    bookmark: sqlite?.bookmark ?? '',
  };
}

export async function updateDatabase(name: string, config: ConnectionConfig): Promise<void> {
  requireAvailableName(config.name, name);
  requireSupportedEngine(config.engine);
  const connection = toConnection(config);
  const tables = toDatabaseTables(await loadTables(connection), connection);
  const db = findDatabase(name);
  if (!db) throw new Error(`Not connected to ${name}`);
  db.connection = connection;
  db.hue = config.hue;
  db.tables = tables;
  db.error = undefined;
  renameDatabase(name, config.name);
  persistDatabase(db);
}

function requireAvailableName(name: string, current: string | null): void {
  if (name === '') throw new Error('The name can\'t be empty.');
  if (name !== current && findDatabase(name)) throw new Error(`A database named "${name}" already exists.`);
}

function rekey<T>(map: Map<string, T>, from: string, to: string): void {
  const prefix = mockKey(from, '');
  for (const [key, value] of [...map]) {
    if (!key.startsWith(prefix)) continue;
    map.delete(key);
    map.set(mockKey(to, key.slice(prefix.length)), value);
  }
}

function renameDatabase(from: string, to: string): void {
  if (from === to) return;
  requireAvailableName(to, from);
  const db = findDatabase(from);
  if (!db) throw new Error(`Not connected to ${from}`);
  db.name = to;
  rekey(remoteSources, from, to);
  rekey(mockData, from, to);
  renameDatabaseCharts(from, to);
  for (const tab of [...topTabs.tabs, ...bottomTabs.tabs]) {
    if (tab.database === from) tab.database = to;
  }
  for (const table of csvTables) {
    if (table.origin?.database === from) table.origin.database = to;
  }
  markDirty();
}

export function disconnectDatabase(name: string): void {
  const index = databases.findIndex((database) => database.name === name);
  if (index === -1) return;
  databases.splice(index, 1);
  deleteDatabaseCharts(name);
  markDirty();
}

export function setDatabaseHue(name: string, hue: number): void {
  const db = findDatabase(name);
  if (!db) return;
  db.hue = hue;
  markDirty();
}

export async function refreshDatabase(name: string): Promise<void> {
  const db = findDatabase(name);
  if (!db?.connection) return delay(600);
  const connection = $state.snapshot(db.connection);
  db.loadingTables = true;
  try {
    db.tables = toDatabaseTables(await loadTables(connection), connection);
    db.error = undefined;
  } catch (error) {
    db.error = error instanceof Error ? error.message : String(error);
    throw error;
  } finally {
    db.loadingTables = false;
  }
}

export function savedDatabases(): SavedDatabase[] {
  return databases
    .filter((database) => database.connection)
    .map((database) => ({ id: database.id, name: database.name, engine: database.engine, hue: database.hue, connection: $state.snapshot(database.connection!) }));
}

export function replaceDatabases(saved: SavedDatabase[]): void {
  for (const map of [remoteSources, mockData]) {
    for (const key of [...map.keys()]) {
      if (!key.startsWith('\u0000')) map.delete(key);
    }
  }
  databases.splice(0, databases.length, ...saved.map(({ id, name, engine, hue, connection }) => ({ id, name, engine, hue, tables: [], queries: [], connection })));
  for (const { name } of saved) {
    refreshDatabase(name).catch((error) => reportError('Failed to load the tables of a database', error));
  }
}

function persistDatabase(db: Database): void {
  const saved = savedDatabases().filter((database) => database.id === db.id);
  window.electron.storeDatabaseSecrets(saved).catch((error) => reportError('Failed to save the database password', error));
  markDirty();
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(new Error('Canceled'));
    });
  });
}

function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}

function hash(text: string): number {
  let value = 7;
  for (const char of text) value = (value * 31 + char.charCodeAt(0)) >>> 0;
  return value;
}

const PEOPLE = ['Ada Lovelace', 'Alan Turing', 'Grace Hopper', 'Linus Torvalds', 'Margaret Hamilton', 'Ken Thompson', 'Barbara Liskov', 'Donald Knuth', 'Radia Perlman', 'Dennis Ritchie'];

const VALUES: Record<string, string[]> = {
  'events.name': ['signup', 'login', 'purchase', 'logout', 'page_view'],
  'products.name': ['Desk lamp', 'Notebook', 'Mechanical keyboard', 'Monitor arm', 'Coffee mug', 'Headphones'],
  name: PEOPLE,
  country: ['US', 'TH', 'DE', 'JP', 'BR', 'GB', 'IN'],
  status: ['pending', 'paid', 'shipped', 'refunded'],
  category: ['office', 'kitchen', 'audio', 'furniture'],
  path: ['/', '/pricing', '/docs', '/blog', '/signup', '/login'],
  referrer: ['google.com', 'news.ycombinator.com', 'github.com', 'twitter.com', 'direct'],
  file_name: ['orders_2026_11.csv', 'customers.csv', 'refunds.csv', 'inventory.csv'],
};

const NOW = Date.UTC(2026, 10, 18);
const DAY_MS = 24 * 60 * 60 * 1000;

function mockValue(table: string, column: ColumnSpec, index: number, random: () => number): string | number | Date {
  const pick = (values: string[]): string => values[Math.floor(random() * values.length)];
  switch (column.tpe) {
    case 'bigint':
      if (column.name === 'id') return index + 1;
      if (column.name === 'quantity') return 1 + Math.floor(random() * 5);
      if (column.name.endsWith('_id')) return 1 + Math.floor(random() * 500);
      return Math.floor(random() * 10000);
    case 'double':
      return Math.round(random() * 50000) / 100;
    case 'timestamp':
      return new Date(NOW - Math.floor(random() * 90 * DAY_MS));
    case 'boolean':
      return random() > 0.3 ? 'true' : 'false';
    default: {
      if (column.name === 'email') return `${pick(PEOPLE).toLowerCase().replace(' ', '.')}@example.com`;
      if (column.name === 'payload') return JSON.stringify({ order: index + 1, total: Math.round(random() * 50000) / 100 });
      const values = VALUES[`${table}.${column.name}`] ?? VALUES[column.name];
      return values ? pick(values) : `${column.name}_${index + 1}`;
    }
  }
}

function formatValue(value: string | number | Date): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

type MockData = { sql: string; columns: QueryColumn[]; rows: QueryRow[] };

function generate(table: string, sql: string, specs: ColumnSpec[], count: number): MockData {
  const random = seeded(hash(`${table}\u0000${sql}`));
  const rows: QueryRow[] = Array.from({ length: count }, (_, index) => ({
    rowId: null,
    values: specs.map((spec) => mockValue(table, spec, index, random)),
  }));
  const columns = specs.map((spec, colIndex) => ({
    name: spec.name,
    tpe: spec.tpe,
    maxCharWidthCount: rows.reduce((max, row) => Math.max(max, formatValue(row.values[colIndex]).length), 0),
  }));
  return { sql, columns, rows };
}

const mockData = new Map<string, MockData>();

function mockKey(database: string | null, name: string): string {
  return `${database ?? ''}\u0000${name}`;
}

function parseFilterValue(column: QueryColumn, value: string | null): string | number | Date | null {
  if (value === null) return null;
  if (column.tpe === 'bigint' || column.tpe === 'double') return Number(value);
  if (column.tpe === 'timestamp') return new Date(value);
  return value;
}

function compare(a: string | number | Date | null, b: string | number | Date | null): number {
  if (a instanceof Date) a = a.getTime();
  if (b instanceof Date) b = b.getTime();
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b));
}

function matches(row: QueryRow, columns: QueryColumn[], filter: Filter): boolean {
  const index = columns.findIndex((column) => column.name === filter.name);
  if (index === -1) return true;
  const value = row.values[index];
  if (filter.op === 'is_null') return value === null;
  if (filter.op === 'is_not_null') return value !== null;
  const diff = compare(value, parseFilterValue(columns[index], filter.value));
  switch (filter.op) {
    case 'eq':
      return diff === 0;
    case 'gt':
      return diff > 0;
    case 'lt':
      return diff < 0;
    case 'gte':
      return diff >= 0;
    case 'lte':
      return diff <= 0;
  }
}

function buildResult(database: string | null, name: string, data: MockData, filters: Filter[], sorts: Sort[]): QueryResult {
  const rows = data.rows.filter((row) => filters.every((filter) => matches(row, data.columns, filter)));
  const sortIndexes = sorts.map((sort) => ({ index: data.columns.findIndex((column) => column.name === sort.name), sign: sort.direction === 'asc' ? 1 : -1 }));
  rows.sort((a, b) => {
    for (const { index, sign } of sortIndexes) {
      const diff = compare(a.values[index], b.values[index]);
      if (diff !== 0) return diff * sign;
    }
    return 0;
  });
  return { name, sql: data.sql, columns: data.columns, rows, count: rows.length, type: database === null ? 'csv' : 'query', filters, sorts };
}

export async function openDatabaseTable(database: string, table: string): Promise<QueryResult> {
  const db = findDatabase(database);
  const spec = db?.tables.find((candidate) => candidate.name === table);
  if (!db || !spec) throw new Error(`relation "${table}" does not exist`);
  if (db.connection && spec.source) return runRemote(db, table, savedRemoteSource(db, table)!, [], []);
  await delay(400);
  const key = mockKey(database, table);
  if (!mockData.has(key)) mockData.set(key, generate(table, `SELECT * FROM ${table}`, spec.columns, spec.rowCount));
  return buildResult(database, table, mockData.get(key)!, [], []);
}

function referencedTables(sql: string): string[] {
  return [...sql.matchAll(/\b(?:from|join)\s+["`[]?(\w+)["`\]]?/gi)].map((match) => match[1]);
}

function workspaceTableNames(): string[] {
  return [...csvTables.map((table) => table.name), ...queries.map((query) => query.name)];
}

export function isQueryNameTaken(database: string | null, name: string): boolean {
  const names = database === null ? workspaceTableNames() : (findDatabase(database)?.queries.map((query) => query.name) ?? []);
  return names.some((candidate) => candidate.toLowerCase() === name.toLowerCase());
}

function sourceTableNames(database: string | null): string[] {
  if (database === null) return workspaceTableNames();
  return findDatabase(database)?.tables.map((table) => table.name) ?? [];
}

export class HintedError extends Error {
  constructor(readonly original: string, readonly hint: string) {
    super(`${original}\n\n${hint}`);
  }
}

export function crossSourceHint(sql: string, database: string | null): string | null {
  const available = sourceTableNames(database);
  for (const name of referencedTables(sql)) {
    if (available.includes(name)) continue;
    if (database !== null && findDatabase(database)?.queries.some((query) => query.name === name)) {
      return `"${name}" is a saved query, not a table. A query on ${database} can only use ${database}'s tables, so use that query's SQL as a subquery instead.`;
    }
    if (database !== null && workspaceTableNames().includes(name)) {
      return `"${name}" is a Workspace table. A query on ${database} can only use ${database}'s tables. Download what you need to the Workspace and query it there.`;
    }
    const other = databases.find((candidate) => candidate.name !== database && candidate.tables.some((table) => table.name === name));
    if (other) {
      return database === null
        ? `"${name}" is a table in ${other.name}. Run this query on ${other.name}, or download ${other.name}.${name} to the Workspace first.`
        : `"${name}" is a table in ${other.name}. A query can only use tables from one source.`;
    }
  }
  return null;
}

function uniqueQueryName(database: Database): string {
  let name = getRandomName();
  while (database.queries.some((query) => query.name === name)) name = getRandomName();
  return name;
}

function saveDatabaseQuery(db: Database, name: string, sql: string, columns: ColumnSpec[]): void {
  const existing = db.queries.find((query) => query.name === name);
  if (existing) {
    existing.sql = sql;
    existing.columns = columns;
  } else {
    db.queries.push({ name, sql, columns });
  }
}

export async function runDatabaseQuery(database: string, sql: string, queryName: string | null, signal?: AbortSignal, readOnly = true, reportErrors = true): Promise<QueryResult> {
  const db = findDatabase(database);
  if (!db) throw new Error(`Not connected to ${database}`);

  if (db.connection) {
    const name = queryName ?? uniqueQueryName(db);
    let result: QueryResult;
    try {
      result = await runRemote(db, name, { kind: 'query', sql }, [], [], signal, readOnly, reportErrors);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const hint = signal?.aborted || cleanIpcError(error).message === ONE_QUERY_AT_A_TIME ? null : crossSourceHint(sql, database);
      if (!hint) throw error;
      const hinted = new HintedError(message, hint);
      throw isReported(error) ? markReported(hinted) : hinted;
    }
    saveDatabaseQuery(db, name, sql, result.columns.map((column) => ({ name: column.name, tpe: column.tpe })));
    return result;
  }

  await delay(900, signal);

  const tables = referencedTables(sql);
  if (tables.length === 0) throw new Error('This mock needs the query to select FROM a table.');
  for (const table of tables) {
    if (!db.tables.some((candidate) => candidate.name === table)) {
      const hint = crossSourceHint(sql, database);
      const message = `relation "${table}" does not exist`;
      throw hint ? new HintedError(message, hint) : new Error(message);
    }
  }

  const first = db.tables.find((table) => table.name === tables[0])!;
  const columns = db.queries.find((query) => query.sql.trim() === sql.trim())?.columns ?? first.columns;
  const name = queryName ?? uniqueQueryName(db);
  const data = generate(first.name, sql, columns, first.rowCount);
  mockData.set(mockKey(database, name), data);
  saveDatabaseQuery(db, name, sql, columns);
  return buildResult(database, name, data, [], []);
}

export function isDatabaseTable(database: string | null, name: string): boolean {
  return remoteSources.get(mockKey(database, name))?.kind === 'table';
}

export function updateStoreCell(database: string | null, name: string, column: string, rowId: QueryRowId, value: string | null): Promise<QueryRow> | null {
  const source = remoteSources.get(mockKey(database, name));
  const db = findDatabase(database);
  if (source?.kind !== 'table' || !db?.connection) return null;
  return window.electron.databaseUpdateCell($state.snapshot(db.connection), source.table, column, rowId, value).catch((error: unknown) => {
    throw cleanIpcError(error);
  });
}

export function insertStoreRow(database: string | null, name: string, values: InsertValues): Promise<QueryRow> | null {
  const source = remoteSources.get(mockKey(database, name));
  const db = findDatabase(database);
  if (source?.kind !== 'table' || !db?.connection) return null;
  return window.electron.databaseInsertRow($state.snapshot(db.connection), source.table, values).catch((error: unknown) => {
    throw cleanIpcError(error);
  });
}

export function deleteStoreRow(database: string | null, name: string, rowId: QueryRowId): Promise<void> | null {
  const source = remoteSources.get(mockKey(database, name));
  const db = findDatabase(database);
  if (source?.kind !== 'table' || !db?.connection) return null;
  return window.electron.databaseDeleteRow($state.snapshot(db.connection), source.table, rowId).catch((error: unknown) => {
    throw cleanIpcError(error);
  });
}

export function loadMoreStoreResult(database: string | null, result: QueryResult, filters: Filter[], sorts: Sort[]): Promise<DatabaseQueryResult> | null {
  const source = remoteSources.get(mockKey(database, result.name));
  const db = findDatabase(database);
  if (source === undefined || !db?.connection) return null;
  return fetchRemote(db, source, filters, sorts, result.rows.length);
}

export function readDatabaseRows(database: string, name: string, filters: Filter[], sorts: Sort[], offset: number): Promise<DatabaseQueryResult> {
  const db = findDatabase(database);
  const source = remoteSources.get(mockKey(database, name)) ?? (db ? savedRemoteSource(db, name) : undefined);
  if (!db?.connection || source === undefined) throw new Error(`${database} has no table or saved query named "${name}".`);
  return fetchRemote(db, source, filters, sorts, offset);
}

export function requeryStoreResult(database: string | null, name: string, filters: Filter[], sorts: Sort[]): Promise<QueryResult> | null {
  const source = remoteSources.get(mockKey(database, name));
  const db = findDatabase(database);
  if (source !== undefined && db?.connection) return runRemote(db, name, source, filters, sorts);
  const data = mockData.get(mockKey(database, name));
  if (!data) return null;
  return delay(database === null ? 50 : 300).then(() => buildResult(database, name, data, filters, sorts));
}

export function isMockResult(database: string | null, name: string): boolean {
  return mockData.has(mockKey(database, name));
}

export function renameStoreResult(database: string | null, from: string, to: string): boolean {
  const source = remoteSources.get(mockKey(database, from));
  if (source !== undefined) {
    remoteSources.delete(mockKey(database, from));
    remoteSources.set(mockKey(database, to), source);
    return true;
  }
  const data = mockData.get(mockKey(database, from));
  if (!data) return false;
  mockData.delete(mockKey(database, from));
  mockData.set(mockKey(database, to), data);
  return true;
}

export function deleteStoreResult(database: string | null, name: string): boolean {
  return remoteSources.delete(mockKey(database, name)) || mockData.delete(mockKey(database, name));
}

export function renameDatabaseQuery(database: string, from: string, to: string): void {
  const db = findDatabase(database)!;
  if (db.queries.some((query) => query.name === to)) throw new Error(`${database} already has a query named "${to}".`);
  const query = db.queries.find((candidate) => candidate.name === from);
  if (query) query.name = to;
  renameStoreResult(database, from, to);
}

export function deleteDatabaseQuery(database: string, name: string): void {
  const db = findDatabase(database)!;
  const index = db.queries.findIndex((query) => query.name === name);
  if (index !== -1) db.queries.splice(index, 1);
  deleteStoreResult(database, name);
}

async function runJob<T>(onprogress: (done: number) => void, signal: AbortSignal | undefined, start: (jobId: string) => Promise<T>): Promise<T> {
  const jobId = crypto.randomUUID();
  const unsubscribe = window.electron.onJobProgress(jobId, onprogress);
  const cancel = (): void => void window.electron.cancelJob(jobId);
  signal?.addEventListener('abort', cancel);
  try {
    return await start(jobId);
  } catch (error) {
    throw cleanIpcError(error);
  } finally {
    signal?.removeEventListener('abort', cancel);
    unsubscribe();
  }
}

function toDatabaseSource(remote: RemoteSource): DatabaseSource {
  return remote.kind === 'table' ? { kind: 'table', table: remote.table } : { kind: 'query', sql: remote.sql };
}

function savedRemoteSource(db: Database, name: string): RemoteSource | undefined {
  const table = db.tables.find((candidate) => candidate.name === name)?.source;
  if (table) return { kind: 'table', sql: `SELECT * FROM ${quoteIdentifier(table.schema, db.engine)}.${quoteIdentifier(table.name, db.engine)}`, table: { schema: table.schema, name: table.name } };
  const query = db.queries.find((candidate) => candidate.name === name);
  return query ? { kind: 'query', sql: query.sql } : undefined;
}

export async function downloadToWorkspace(
  database: string,
  result: Pick<QueryResult, 'name' | 'filters' | 'sorts'>,
  name: string,
  replace: boolean,
  onprogress: (done: number) => void,
  signal?: AbortSignal,
): Promise<QueryResult> {
  const db = findDatabase(database);
  const remote = remoteSources.get(mockKey(database, result.name)) ?? (db?.connection ? savedRemoteSource(db, result.name) : undefined);
  if (!db?.connection || !remote) throw new Error(`${database}.${result.name} can't be downloaded.`);
  const connection = db.connection;

  const downloaded = await runJob(onprogress, signal, (jobId) =>
    window.electron.databaseDownload(
      jobId,
      $state.snapshot(connection),
      toDatabaseSource(remote),
      $state.snapshot(result.filters),
      $state.snapshot(result.sorts),
      name,
      replace,
    ),
  );
  window.electron.track('download_to_workspace', { engine: db.engine, rows: downloaded.count });
  mockData.delete(mockKey(null, name));
  saveCsvTable(downloaded.name, downloaded.columns.map((column) => column.name), { database, name: result.name, downloadedAt: new Date() });
  return downloaded;
}

function toCsvExportSource(database: string | null, result: QueryResult): CsvExportSource {
  const label = database === null ? result.name : `${database}.${result.name}`;
  if (isMockResult(database, result.name)) throw new Error(`${label} is mock data and can't be exported.`);
  if (database === null) return { kind: 'workspace', table: result.name };
  const db = findDatabase(database);
  const remote = remoteSources.get(mockKey(database, result.name));
  if (!db?.connection || !remote) throw new Error(`${label} can't be exported.`);
  return { kind: 'database', connection: $state.snapshot(db.connection), source: toDatabaseSource(remote) };
}

export function chooseCsvPath(result: QueryResult): Promise<string | null> {
  return window.electron.chooseCsvPath(result.name);
}

export function exportCsv(
  database: string | null,
  result: QueryResult,
  path: string,
  delimiter: string,
  onprogress: (done: number) => void,
  signal?: AbortSignal,
): Promise<CsvExportResult> {
  const source = toCsvExportSource(database, result);
  return runJob(onprogress, signal, (jobId) =>
    window.electron.exportCsv(jobId, source, $state.snapshot(result.filters), $state.snapshot(result.sorts), path, delimiter),
  );
}

export function aggregateColumns(
  database: string | null,
  result: QueryResult,
  filters: Filter[],
  columns: StatsColumn[],
  signal: AbortSignal,
): Promise<ColumnStats[]> {
  const source = toCsvExportSource(database, result);
  return runJob(() => undefined, signal, (jobId) => window.electron.aggregateColumns(jobId, source, filters, columns));
}

export function canFetchChartRows(database: string | null, result: QueryResult): boolean {
  if (isMockResult(database, result.name)) return false;
  return database === null || (findDatabase(database)?.connection !== undefined && remoteSources.has(mockKey(database, result.name)));
}

export function fetchChartRows(database: string | null, result: QueryResult, columns: StatsColumn[], limit: number, signal: AbortSignal): Promise<ChartRows> {
  const source = toCsvExportSource(database, result);
  return runJob(() => undefined, signal, (jobId) =>
    window.electron.chartRows(jobId, source, $state.snapshot(result.filters), $state.snapshot(result.sorts), columns, limit),
  );
}

export function fetchPivotGroups(database: string | null, result: QueryResult, query: PivotQuery, signal: AbortSignal): Promise<PivotGroups> {
  const source = toCsvExportSource(database, result);
  return runJob(() => undefined, signal, (jobId) => window.electron.pivotGroups(jobId, source, $state.snapshot(result.filters), query));
}

export function copyCells(
  database: string | null,
  result: QueryResult,
  selection: CopySelection,
  onprogress: (done: number) => void,
  signal?: AbortSignal,
): Promise<void> {
  const source = toCsvExportSource(database, result);
  return runJob(onprogress, signal, (jobId) =>
    window.electron.copyCells(jobId, source, $state.snapshot(result.filters), $state.snapshot(result.sorts), selection),
  );
}
