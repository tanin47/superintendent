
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

export type DatabaseEngine = 'postgresql' | 'mysql' | 'snowflake' | 'clickhouse'

export interface SavedDatabase {
  name: string
  engine: DatabaseEngine
  hue: number
  connection: PostgresConnectionConfig
}

export interface PostgresTableRef {
  schema: string
  name: string
}

export type PostgresSource = {kind: 'query', sql: string} | {kind: 'table', table: PostgresTableRef}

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
  | {kind: 'postgres', connection: PostgresConnectionConfig, source: PostgresSource}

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

export interface ClipboardContent {
  text: string
  html: string
}

export interface Preferences {
  importDelimiter: string | null
  exportDelimiter: string | null
  vimMode: boolean
}

export const WORKSPACE_FILE_VERSION = 1

export const WORKSPACE_EXTENSION = 'superdb'

export interface WorkspaceManifest {
  version: number
  tables: {name: string, columns: string[], origin?: {database: string, name: string, downloadedAt: string}}[]
  queries: {name: string, sql: string, columns: string[]}[]
  importDelimiter?: string
  exportDelimiter?: string
}
