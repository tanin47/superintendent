import type { ColumnType, DatabaseTableInfo, Filter, PostgresConnectionConfig, PostgresSslMode, QueryColumn, QueryResult, QueryRow, Sort } from '../common/types';
import { getRandomName } from '../database/randomName';
import { queries } from './queryStore.svelte';
import { csvTables, saveCsvTable } from './tableStore.svelte';

export type DatabaseEngine = 'postgresql' | 'mysql' | 'snowflake' | 'clickhouse';

export type EngineInfo = { label: string; icon: string; description: string; port: number | null; urlScheme: string | null };

export const ENGINES: Record<DatabaseEngine, EngineInfo> = {
  postgresql: { label: 'PostgreSQL', icon: 'ph-database', description: 'Also Supabase, Neon and CockroachDB', port: 5432, urlScheme: 'postgres' },
  mysql: { label: 'MySQL', icon: 'ph-database', description: 'Also MariaDB and PlanetScale', port: 3306, urlScheme: 'mysql' },
  snowflake: { label: 'Snowflake', icon: 'ph-snowflake', description: 'Cloud data warehouse', port: null, urlScheme: null },
  clickhouse: { label: 'ClickHouse', icon: 'ph-lightning', description: 'Self-hosted or ClickHouse Cloud', port: 8443, urlScheme: 'https' },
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
  auth: 'password' | 'keypair';
  privateKeyPath: string;
  passphrase: string;
};
export type ColumnSpec = { name: string; tpe: ColumnType };
export type DatabaseTable = { name: string; columns: ColumnSpec[]; rowCount: number; source?: { schema: string; name: string } };
export type DatabaseQuery = { name: string; sql: string; columns: ColumnSpec[] };
export type Database = {
  name: string;
  engine: DatabaseEngine;
  hue: number;
  tables: DatabaseTable[];
  queries: DatabaseQuery[];
  connection?: PostgresConnectionConfig;
};

export const DATABASE_HUES = [250, 25, 150, 195, 340];

const col = (name: string, tpe: ColumnType): ColumnSpec => ({ name, tpe });

export const databases = $state<Database[]>([
  {
    name: 'analytics',
    engine: 'postgresql',
    hue: 250,
    tables: [
      { name: 'events', rowCount: 300, columns: [col('id', 'bigint'), col('user_id', 'bigint'), col('name', 'varchar'), col('occurred_at', 'timestamp')] },
      { name: 'sessions', rowCount: 240, columns: [col('id', 'bigint'), col('user_id', 'bigint'), col('started_at', 'timestamp'), col('duration_seconds', 'double')] },
      { name: 'page_views', rowCount: 300, columns: [col('id', 'bigint'), col('path', 'varchar'), col('referrer', 'varchar'), col('viewed_at', 'timestamp')] },
    ],
    queries: [
      {
        name: 'Daily signups',
        sql: "SELECT date_trunc('day', occurred_at) AS day, count(*) AS signups\nFROM events\nWHERE name = 'signup'\nGROUP BY 1\nORDER BY 1",
        columns: [col('day', 'timestamp'), col('signups', 'bigint')],
      },
    ],
  },
  {
    name: 'shop',
    engine: 'postgresql',
    hue: 25,
    tables: [
      { name: 'customers', rowCount: 120, columns: [col('id', 'bigint'), col('name', 'varchar'), col('email', 'varchar'), col('country', 'varchar'), col('created_at', 'timestamp')] },
      { name: 'orders', rowCount: 300, columns: [col('id', 'bigint'), col('customer_id', 'bigint'), col('total', 'double'), col('status', 'varchar'), col('ordered_at', 'timestamp')] },
      { name: 'order_items', rowCount: 300, columns: [col('id', 'bigint'), col('order_id', 'bigint'), col('product_id', 'bigint'), col('quantity', 'bigint'), col('price', 'double')] },
      { name: 'products', rowCount: 40, columns: [col('id', 'bigint'), col('name', 'varchar'), col('category', 'varchar'), col('price', 'double'), col('in_stock', 'boolean')] },
    ],
    queries: [
      {
        name: 'Top customers',
        sql: 'SELECT c.name, c.country, sum(o.total) AS revenue\nFROM customers c\nJOIN orders o ON o.customer_id = c.id\nGROUP BY 1, 2\nORDER BY revenue DESC',
        columns: [col('name', 'varchar'), col('country', 'varchar'), col('revenue', 'double')],
      },
    ],
  },
  {
    name: 'staging',
    engine: 'mysql',
    hue: 150,
    tables: [
      { name: 'imports', rowCount: 12, columns: [col('id', 'bigint'), col('file_name', 'varchar'), col('row_count', 'bigint'), col('imported_at', 'timestamp')] },
      { name: 'raw_orders', rowCount: 200, columns: [col('id', 'bigint'), col('payload', 'varchar'), col('received_at', 'timestamp')] },
    ],
    queries: [],
  },
]);

export function findDatabase(name: string | null): Database | undefined {
  return databases.find((database) => database.name === name);
}

export function nextDatabaseHue(): number {
  return DATABASE_HUES.find((hue) => !databases.some((database) => database.hue === hue)) ?? DATABASE_HUES[0];
}

function requireConnectionFields(config: ConnectionConfig): void {
  const missing = config.engine === 'snowflake'
    ? [!config.account && 'account', !config.user && 'user']
    : [!config.host && 'host', !config.port && 'port'];
  const fields = missing.filter(Boolean);
  if (fields.length > 0) throw new Error(`Missing ${fields.join(' and ')}.`);
  if (/invalid|fail/i.test(config.host + config.account)) {
    throw new Error(`could not connect to ${config.host || config.account}: connection refused\n\nCheck the host and port, and that the database accepts connections from this computer.`);
  }
}

const SERVER_VERSIONS: Record<DatabaseEngine, string> = {
  postgresql: 'PostgreSQL 17.2',
  mysql: 'MySQL 8.4.3',
  snowflake: 'Snowflake 9.1.0',
  clickhouse: 'ClickHouse 25.3',
};

function toPostgresConnection(config: ConnectionConfig): PostgresConnectionConfig {
  const port = Number(config.port);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) throw new Error(`"${config.port}" isn't a valid port.`);
  return {
    host: config.host.trim(),
    port,
    database: config.database.trim(),
    user: config.user.trim(),
    password: config.password,
    ssl: config.ssl as PostgresSslMode,
  };
}

function toDatabaseTables(tables: DatabaseTableInfo[]): DatabaseTable[] {
  return tables.map((table) => ({
    name: table.schema === 'public' ? table.name : `${table.schema}.${table.name}`,
    columns: table.columns,
    rowCount: 0,
    source: { schema: table.schema, name: table.name },
  }));
}

function cleanIpcError(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  return new Error(message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
}

async function loadPostgresTables(connection: PostgresConnectionConfig): Promise<DatabaseTableInfo[]> {
  try {
    return await window.electron.postgresLoadTables(connection);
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

const remoteSql = new Map<string, string>();

async function runPostgres(db: Database, name: string, sql: string, filters: Filter[], sorts: Sort[], signal?: AbortSignal): Promise<QueryResult> {
  const request = window.electron
    .postgresRunQuery($state.snapshot(db.connection!), sql, filters, sorts)
    .catch((error: unknown) => {
      throw cleanIpcError(error);
    });
  const result = await abortable(request, signal);
  remoteSql.set(mockKey(db.name, name), sql);
  return { name, sql, columns: result.columns, rows: result.rows, count: result.rows.length, hasMore: result.hasMore, type: 'query', filters, sorts };
}

function quoteIdentifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

function pluralizeTables(count: number): string {
  return `${count.toLocaleString()} table${count === 1 ? '' : 's'}`;
}

export async function testConnection(config: ConnectionConfig): Promise<string> {
  if (config.engine === 'postgresql') {
    const tables = await loadPostgresTables(toPostgresConnection(config));
    return `Connected · ${pluralizeTables(tables.length)}`;
  }
  await delay(800);
  requireConnectionFields(config);
  return `Connected · ${SERVER_VERSIONS[config.engine]}`;
}

export async function addDatabase(config: ConnectionConfig): Promise<void> {
  if (findDatabase(config.name)) throw new Error(`A database named "${config.name}" already exists.`);
  if (config.engine === 'postgresql') {
    const connection = toPostgresConnection(config);
    const tables = toDatabaseTables(await loadPostgresTables(connection));
    if (findDatabase(config.name)) throw new Error(`A database named "${config.name}" already exists.`);
    databases.push({ name: config.name, engine: config.engine, hue: config.hue, tables, queries: [], connection });
    return;
  }
  await delay(900);
  requireConnectionFields(config);
  databases.push({
    name: config.name,
    engine: config.engine,
    hue: config.hue,
    tables: [
      { name: 'users', rowCount: 150, columns: [col('id', 'bigint'), col('name', 'varchar'), col('email', 'varchar'), col('created_at', 'timestamp')] },
      { name: 'orders', rowCount: 300, columns: [col('id', 'bigint'), col('customer_id', 'bigint'), col('total', 'double'), col('status', 'varchar'), col('ordered_at', 'timestamp')] },
    ],
    queries: [],
  });
}

export function disconnectDatabase(name: string): void {
  const index = databases.findIndex((database) => database.name === name);
  if (index !== -1) databases.splice(index, 1);
}

export function refreshDatabase(): Promise<void> {
  return delay(600);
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
    rowId: String(index + 1),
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
  if (db.connection && spec.source) {
    return runPostgres(db, table, `SELECT * FROM ${quoteIdentifier(spec.source.schema)}.${quoteIdentifier(spec.source.name)}`, [], []);
  }
  await delay(400);
  const key = mockKey(database, table);
  if (!mockData.has(key)) mockData.set(key, generate(table, `SELECT * FROM ${table}`, spec.columns, spec.rowCount));
  return buildResult(database, table, mockData.get(key)!, [], []);
}

function referencedTables(sql: string): string[] {
  return [...sql.matchAll(/\b(?:from|join)\s+"?(\w+)"?/gi)].map((match) => match[1]);
}

function workspaceTableNames(): string[] {
  return [...csvTables.map((table) => table.name), ...queries.map((query) => query.name)];
}

function sourceTableNames(database: string | null): string[] {
  if (database === null) return workspaceTableNames();
  return findDatabase(database)?.tables.map((table) => table.name) ?? [];
}

export function crossSourceHint(sql: string, database: string | null): string | null {
  const available = sourceTableNames(database);
  for (const name of referencedTables(sql)) {
    if (available.includes(name)) continue;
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

export async function runDatabaseQuery(database: string, sql: string, queryName: string | null, signal?: AbortSignal): Promise<QueryResult> {
  const db = findDatabase(database);
  if (!db) throw new Error(`Not connected to ${database}`);

  if (db.connection) {
    const name = queryName ?? uniqueQueryName(db);
    let result: QueryResult;
    try {
      result = await runPostgres(db, name, sql, [], [], signal);
    } catch (error) {
      const hint = signal?.aborted ? null : crossSourceHint(sql, database);
      if (!hint) throw error;
      throw new Error(`${error instanceof Error ? error.message : String(error)}\n\n${hint}`);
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
      throw new Error(`relation "${table}" does not exist${hint ? `\n\n${hint}` : ''}`);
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

export function requeryStoreResult(database: string | null, name: string, filters: Filter[], sorts: Sort[]): Promise<QueryResult> | null {
  const sql = remoteSql.get(mockKey(database, name));
  const db = findDatabase(database);
  if (sql !== undefined && db?.connection) return runPostgres(db, name, sql, filters, sorts);
  const data = mockData.get(mockKey(database, name));
  if (!data) return null;
  return delay(database === null ? 50 : 300).then(() => buildResult(database, name, data, filters, sorts));
}

export function isMockResult(database: string | null, name: string): boolean {
  return mockData.has(mockKey(database, name));
}

export function renameStoreResult(database: string | null, from: string, to: string): boolean {
  const sql = remoteSql.get(mockKey(database, from));
  if (sql !== undefined) {
    remoteSql.delete(mockKey(database, from));
    remoteSql.set(mockKey(database, to), sql);
    return true;
  }
  const data = mockData.get(mockKey(database, from));
  if (!data) return false;
  mockData.delete(mockKey(database, from));
  mockData.set(mockKey(database, to), data);
  return true;
}

export function deleteStoreResult(database: string | null, name: string): boolean {
  return remoteSql.delete(mockKey(database, name)) || mockData.delete(mockKey(database, name));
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

async function transfer(total: number, onprogress: (done: number) => void, signal?: AbortSignal): Promise<void> {
  const steps = 15;
  for (let step = 1; step <= steps; step++) {
    await delay(120, signal);
    onprogress(Math.round((total * step) / steps));
  }
}

export async function downloadToWorkspace(
  database: string,
  result: QueryResult,
  name: string,
  onprogress: (done: number) => void,
  signal?: AbortSignal,
): Promise<QueryResult> {
  const rows = result.rows;
  await transfer(rows.length, onprogress, signal);
  mockData.set(mockKey(null, name), { sql: `SELECT * FROM ${name}`, columns: result.columns, rows });
  saveCsvTable(name, result.columns.map((column) => column.name), { database, name: result.name, downloadedAt: new Date() });
  return buildResult(null, name, mockData.get(mockKey(null, name))!, [], []);
}

export async function exportCsv(result: QueryResult, onprogress: (done: number) => void, signal?: AbortSignal): Promise<string> {
  await transfer(result.count, onprogress, signal);
  return `~/Downloads/${result.name}.csv`;
}
