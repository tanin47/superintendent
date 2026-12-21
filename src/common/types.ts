import type {SavedChart} from './chart'


export const ColumnTypes = ['varchar', 'double', 'bigint', 'timestamp', 'boolean']
export type ColumnType = typeof ColumnTypes[number]

export interface QueryColumn {
  name: string
  maxCharWidthCount: number
  tpe: ColumnType
  nullable?: boolean
  defaultValue?: string | null
  generated?: boolean
}

export type QueryRowId = {[column: string]: any}

export interface QueryRow {
  rowId: QueryRowId | null
  values: Array<string | number | Date>
}

export type QueryResultType = 'csv' | 'query'

export type SortDirection = 'asc' | 'desc'

export interface Sort {
  name: string
  direction: SortDirection
}

export type FilterOp = 'is_not_null' | 'is_null' | 'eq' | 'gt' | 'lt' | 'gte' | 'lte'

export interface Filter {
  name: string
  op: FilterOp
  value: string | null
}

export interface QueryResult {
  name: string
  sql: string
  columns: QueryColumn[]
  rows: QueryRow[]
  count: number
  type: QueryResultType
  filters: Filter[]
  sorts: Sort[]
  hasMore?: boolean
  keyColumns?: string[] | null
  insertedRows?: QueryRow[]
}

export type InsertValue = string | null | {now: true}

export type InsertValues = {[column: string]: InsertValue}

export type PostgresSslMode = 'disable' | 'prefer' | 'require' | 'verify-full'

export interface PostgresConnectionConfig {
  host: string
  port: number
  database: string
  user: string
  password: string
  ssl: PostgresSslMode
}

export interface SqliteConnectionConfig {
  file: string
  bookmark?: string
}

export interface ClickhouseConnectionConfig {
  kind: 'clickhouse'
  host: string
  port: number
  database: string
  user: string
  password: string
  secure: boolean
}

export interface MysqlConnectionConfig {
  kind: 'mysql'
  host: string
  port: number
  database: string
  user: string
  password: string
  ssl: boolean
}

export interface SqlServerConnectionConfig {
  kind: 'sqlserver'
  host: string
  port: number
  database: string
  user: string
  password: string
  encrypt: boolean
}

export type SnowflakeAuth = 'token' | 'keypair'

export interface SnowflakeConnectionConfig {
  kind: 'snowflake'
  account: string
  user: string
  auth: SnowflakeAuth
  token: string
  privateKey: string
  privateKeyFile: string
  passphrase: string
  warehouse: string
  role: string
  database: string
  schema: string
}

export type DatabaseConnection = PostgresConnectionConfig | SqliteConnectionConfig | ClickhouseConnectionConfig | SnowflakeConnectionConfig | MysqlConnectionConfig | SqlServerConnectionConfig

export function isSqliteConnection(connection: DatabaseConnection): connection is SqliteConnectionConfig {
  return 'file' in connection
}

export function isClickhouseConnection(connection: DatabaseConnection): connection is ClickhouseConnectionConfig {
  return 'kind' in connection && connection.kind === 'clickhouse'
}

export function isSnowflakeConnection(connection: DatabaseConnection): connection is SnowflakeConnectionConfig {
  return 'kind' in connection && connection.kind === 'snowflake'
}

export function isMysqlConnection(connection: DatabaseConnection): connection is MysqlConnectionConfig {
  return 'kind' in connection && connection.kind === 'mysql'
}

export function isSqlServerConnection(connection: DatabaseConnection): connection is SqlServerConnectionConfig {
  return 'kind' in connection && connection.kind === 'sqlserver'
}

export type DatabaseEngine = 'postgresql' | 'sqlite' | 'mysql' | 'sqlserver' | 'snowflake' | 'clickhouse'

export interface SavedDatabase {
  id: string
  name: string
  engine: DatabaseEngine
  hue: number
  connection: DatabaseConnection
}

export interface TableRef {
  schema: string
  name: string
}

export type DatabaseSource = {kind: 'query', sql: string} | {kind: 'table', table: TableRef}

export interface DatabaseTableInfo {
  schema: string
  name: string
  kind: 'table' | 'view'
  columns: {name: string, tpe: ColumnType}[]
}

export interface DatabaseQueryResult {
  columns: QueryColumn[]
  rows: QueryRow[]
  hasMore: boolean
  count: number | null
  keyColumns: string[] | null
}

export type CsvExportSource =
  | {kind: 'workspace', table: string}
  | {kind: 'database', connection: DatabaseConnection, source: DatabaseSource}

export interface CsvExportResult {
  path: string
  rows: number
}

export interface CopyRange {
  start: number
  end: number
}

export interface CopySelection {
  rows: CopyRange | null
  cols: CopyRange | null
  includeColumnNames: boolean
  includeRowNumbers: boolean
}

export interface StatsColumn {
  name: string
  tpe: ColumnType
}

export interface ColumnStats {
  sum: string | null
  min: string | null
  max: string | null
}

export interface ClipboardContent {
  text: string
  html: string
}

export interface Preferences {
  importDelimiter: string | null
  exportDelimiter: string | null
  keymap: EditorKeymap
  reportEmail: string | null
}

export const EDITOR_KEYMAPS = ['normal', 'vim', 'emacs'] as const

export type EditorKeymap = typeof EDITOR_KEYMAPS[number]

export const PROJECT_FILE_VERSION = 2

export const PROJECT_EXTENSION = 'super'

export interface ProjectManifest {
  version: number
  databases?: SavedDatabase[]
  tables: {name: string, columns: string[], origin?: {database: string, name: string, downloadedAt: string}}[]
  queries: {name: string, sql: string, columns: string[]}[]
  charts?: SavedChart[]
  importDelimiter?: string
  exportDelimiter?: string
}

export interface HistoryEntry {
  id: string
  sql: string
  database: string | null
  queryName: string | null
  projectPath: string | null
  ranAt: number
  durationMs: number
  rows: number | null
  error: string | null
  agent: boolean
}

export interface HistoryScope {
  projectPath?: string | null
  database?: string | null
  queryName?: string | null
  ids?: string[]
}

export type HistoryChange =
  | {kind: 'add', entry: HistoryEntry}
  | {kind: 'remove', scope: HistoryScope}
  | {kind: 'rename', scope: HistoryScope, queryName: string}
  | {kind: 'move-project', from: string | null, to: string}

export interface ErrorReport {
  source: string;
  error: string | null;
  email: string | null;
  message: string;
}
