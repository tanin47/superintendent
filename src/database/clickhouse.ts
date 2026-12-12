import {toColumnStats} from '../common/columnStats'
import {buildPivotSql, toPivotGroups, type PivotBucket, type PivotDialect, type PivotGroups, type PivotMeasure, type PivotQuery} from '../common/pivot'
import type {ClickhouseConnectionConfig, ColumnStats, ColumnType, DatabaseQueryResult, DatabaseSource, DatabaseTableInfo, Filter, FilterOp, QueryColumn, QueryRow, Sort, StatsColumn, TableRef} from '../common/types'
import {reportError} from './errorReporting'
import type {StreamColumn} from './postgres'

const MAX_ROW_INITIAL_LOAD = 1000
const MAX_ROW_LOAD_MORE = 10000
const STREAM_BATCH_SIZE = 5000
const TIMESTAMP_CHAR_WIDTH = 25
const EXCEPTION_MARKER = '__exception__'

export const EDITING_UNSUPPORTED_MESSAGE = 'Editing isn\'t supported for ClickHouse.'

// Rows come back as JSON arrays, one per line, after a line of column names and a line of column types. Dates and
// times are written in UTC ISO 8601 whatever the column's time zone, and 64-bit integers and decimals are quoted so
// they keep their precision. Closing the connection cancels a SELECT, which is how paging and Cancel stop a query.
const SETTINGS: Record<string, string> = {
  default_format: 'JSONCompactEachRowWithNamesAndTypes',
  date_time_output_format: 'iso',
  session_timezone: 'UTC',
  output_format_json_quote_64bit_integers: '1',
  output_format_json_quote_decimals: '1',
  cancel_http_readonly_queries_on_client_close: '1',
  http_write_exception_in_output_format: '0',
}

type Statement = {text: string, params: Record<string, string>, readOnly?: boolean}
type Page = {limit: number, offset: number}
type Column = {name: string, type: string}
type ResultStream = {columns: Column[], rows: AsyncGenerator<unknown[]>, close: () => void}

// An error that happens after rows were written is appended to them, after a marker line.
function errorMessage(body: string): string {
  const marker = body.lastIndexOf(EXCEPTION_MARKER)
  const text = marker === -1 ? body : body.slice(marker + EXCEPTION_MARKER.length)
  const code = text.indexOf('Code: ')
  return (code === -1 ? text : text.slice(code)).trim().replace(/\s*\(version [^\n]*\)$/, '')
}

function describeError(error: unknown): Error {
  if (!(error instanceof Error)) return new Error(String(error))
  const cause = (error as Error & {cause?: unknown}).cause
  if (error.message === 'fetch failed' && cause instanceof Error) return describeError(cause)
  if (error instanceof AggregateError && error.errors.length > 0) return describeError(error.errors[0])
  return error
}

function baseUrl(connection: ClickhouseConnectionConfig): string {
  const host = connection.host.includes(':') ? `[${connection.host}]` : connection.host
  return `${connection.secure ? 'https' : 'http'}://${host}:${connection.port}/`
}

// ClickHouse closes the connection right after writing an error that happens mid-stream. The error can arrive with the
// failed read, but fetch drops the chunks it hasn't handed over yet when the connection breaks, so it can also be lost.
async function* readLines(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for await (const chunk of body) {
      buffer += decoder.decode(chunk, {stream: true})
      let start = 0
      let newline: number
      while ((newline = buffer.indexOf('\n', start)) !== -1) {
        yield buffer.slice(start, newline)
        start = newline + 1
      }
      buffer = buffer.slice(start)
    }
  } catch (error) {
    if (!buffer.includes(EXCEPTION_MARKER)) {
      throw error instanceof TypeError && error.message === 'terminated'
        ? new Error('ClickHouse closed the connection before sending all the rows, so the query may have failed on the server.')
        : error
    }
  }
  buffer += decoder.decode()
  for (const line of buffer.split('\n')) {
    if (line !== '') yield line
  }
}

async function* readRows(lines: AsyncGenerator<string>): AsyncGenerator<unknown[]> {
  for await (const line of lines) {
    if (line.startsWith(EXCEPTION_MARKER)) {
      const rest: string[] = [line]
      try {
        for await (const more of lines) rest.push(more)
      } catch (error) {
        reportError('Failed to read the ClickHouse error', error)
      }
      throw new Error(errorMessage(rest.join('\n')))
    }
    if (line.trim() === '') continue
    yield JSON.parse(line) as unknown[]
  }
}

async function open(connection: ClickhouseConnectionConfig, statement: Statement, signal?: AbortSignal): Promise<ResultStream> {
  const controller = new AbortController()
  const abort = (): void => controller.abort()
  signal?.addEventListener('abort', abort)
  const close = (): void => {
    signal?.removeEventListener('abort', abort)
    controller.abort()
  }
  if (signal?.aborted) abort()

  try {
    const url = new URL(baseUrl(connection))
    if (connection.database !== '') url.searchParams.set('database', connection.database)
    for (const [key, value] of Object.entries(SETTINGS)) url.searchParams.set(key, value)
    // readonly=2 allows reading and changing settings, but not writing or changing readonly itself.
    if (statement.readOnly) url.searchParams.set('readonly', '2')
    for (const [key, value] of Object.entries(statement.params)) url.searchParams.set(`param_${key}`, value)

    const response = await fetch(url, {
      method: 'POST',
      body: statement.text,
      headers: {
        'X-ClickHouse-User': connection.user || 'default',
        'X-ClickHouse-Key': connection.password,
      },
      signal: controller.signal,
    })
    if (!response.ok) throw new Error(errorMessage(await response.text()))

    const rows = readRows(readLines(response.body!))
    const names = await rows.next()
    const types = names.done ? names : await rows.next()
    const columns = names.done || types.done
      ? []
      : (names.value as string[]).map((name, index) => ({name, type: (types.value as string[])[index]}))
    return {columns, rows, close}
  } catch (error) {
    close()
    throw signal?.aborted ? new Error('Canceled') : describeError(error)
  }
}

async function withResult<T>(
  connection: ClickhouseConnectionConfig,
  statement: Statement,
  fn: (result: ResultStream) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const result = await open(connection, statement, signal)
  try {
    return await fn(result)
  } catch (error) {
    throw signal?.aborted ? new Error('Canceled') : describeError(error)
  } finally {
    result.close()
  }
}

async function readAll(connection: ClickhouseConnectionConfig, statement: Statement): Promise<unknown[][]> {
  return withResult(connection, statement, async ({rows}) => {
    const all: unknown[][] = []
    for await (const row of rows) all.push(row)
    return all
  })
}

function unwrapType(type: string): string {
  const match = /^(?:Nullable|LowCardinality)\((.*)\)$/.exec(type)
  return match ? unwrapType(match[1]) : type
}

function toColumnType(type: string): ColumnType {
  const base = unwrapType(type)
  if (/^U?Int(8|16|32|64)$/.test(base)) return 'bigint'
  if (/^(Float(32|64)|BFloat16|Decimal)/.test(base)) return 'double'
  if (base === 'Bool') return 'boolean'
  if (/^(Date|Date32|DateTime|DateTime64)(\(|$)/.test(base)) return 'timestamp'
  return 'varchar'
}

function toDate(value: string): Date | string {
  const date = new Date(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00Z` : value)
  return Number.isNaN(date.getTime()) ? value : date
}

function toDisplayValue(value: unknown, tpe: ColumnType): QueryRow['values'][number] {
  if (value === null || value === undefined) return value as unknown as string
  if (tpe === 'timestamp' && typeof value === 'string') return toDate(value)
  if (tpe === 'bigint' && typeof value === 'string') return Number.isSafeInteger(Number(value)) ? Number(value) : value
  if (typeof value === 'string' || typeof value === 'number') return value
  if (typeof value === 'boolean') return String(value)
  return JSON.stringify(value)
}

// Downloads, exports, and copies read rows as text in the Postgres format, so booleans become t or f and timestamps lose
// the ISO T and Z, which means UTC there too. Postgres keeps at most microseconds.
function toStreamText(value: unknown, tpe: ColumnType): string | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'boolean') return value ? 't' : 'f'
  if (tpe === 'timestamp' && typeof value === 'string') {
    const match = /^(\d{4,}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})(?:\.(\d+))?Z$/.exec(value)
    if (match) return `${match[1]} ${match[2]}${match[3] ? `.${match[3].slice(0, 6)}` : ''}`
    return value
  }
  if (typeof value === 'string') return value
  if (typeof value === 'number') return String(value)
  return JSON.stringify(value)
}

function charWidth(value: QueryRow['values'][number]): number {
  if (value === null || value === undefined) return 0
  const text = value instanceof Date ? value.toISOString() : String(value)
  const newline = text.indexOf('\n')
  return newline === -1 ? text.length : newline
}

function quoteIdentifier(name: string): string {
  return `\`${name.replaceAll('\\', '\\\\').replaceAll('`', '\\`')}\``
}

function quoteString(value: string): string {
  return `'${value.replaceAll('\\', '\\\\').replaceAll('\'', '\\\'')}'`
}

function tableName(table: TableRef): string {
  return `${quoteIdentifier(table.schema)}.${quoteIdentifier(table.name)}`
}

function stripTrailingSemicolon(sql: string): string {
  return sql.trim().replace(/;(\s|--[^\n]*)*$/, '')
}

const FILTER_OPERATORS: Record<FilterOp, string> = {
  is_null: 'IS NULL',
  is_not_null: 'IS NOT NULL',
  eq: '=',
  gt: '>',
  lt: '<',
  gte: '>=',
  lte: '<=',
}

// A String parameter doesn't compare with numbers or dates, so the value is cast to the column's type. Timestamps are
// parsed instead because the filter dialog sends values like 2024-01-15T10:30, which CAST rejects.
function filterValue(param: string, type: string | undefined): string {
  if (type === undefined) return `{${param}:String}`
  if (toColumnType(type) === 'timestamp') return `parseDateTime64BestEffort({${param}:String}, 6, 'UTC')`
  return `CAST({${param}:String}, ${quoteString(type)})`
}

function buildWhereClause(filters: Filter[], alias: string, types: Map<string, string>, params: Record<string, string>): string {
  const conditions = filters.map((filter) => {
    const column = `${alias}.${quoteIdentifier(filter.name)}`
    if (filter.op === 'is_null' || filter.op === 'is_not_null') return `${column} ${FILTER_OPERATORS[filter.op]}`
    const param = `p${Object.keys(params).length}`
    params[param] = filter.value ?? ''
    return `${column} ${FILTER_OPERATORS[filter.op]} ${filterValue(param, types.get(filter.name))}`
  })
  return conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : ''
}

function buildOrderByClause(sorts: Sort[], alias: string): string {
  if (sorts.length === 0) return ''
  return ` ORDER BY ${sorts.map((sort) => `${alias}.${quoteIdentifier(sort.name)} ${sort.direction === 'asc' ? 'ASC' : 'DESC'}`).join(', ')}`
}

function buildLimitClause(page: Page | null): string {
  return page === null ? '' : ` LIMIT ${page.limit} OFFSET ${page.offset}`
}

function buildStatement(sql: string, types: Map<string, string>, filters: Filter[], sorts: Sort[], page: Page | null = null): Statement {
  if (filters.length === 0 && sorts.length === 0 && page === null) return {text: sql.trim().replace(/;+$/, ''), params: {}}
  const params: Record<string, string> = {}
  const where = buildWhereClause(filters, 'q', types, params)
  // The newlines keep a trailing line comment in the user's SQL from swallowing the closing parenthesis.
  return {text: `SELECT * FROM (\n${stripTrailingSemicolon(sql)}\n) AS q${where}${buildOrderByClause(sorts, 'q')}${buildLimitClause(page)}`, params}
}

function buildCountStatement(sql: string, types: Map<string, string>, filters: Filter[], select = 'count()'): Statement {
  const params: Record<string, string> = {}
  const where = buildWhereClause(filters, 'q', types, params)
  return {text: `SELECT ${select} FROM (\n${stripTrailingSemicolon(sql)}\n) AS q${where}`, params}
}

type TableInfo = {types: Map<string, string>, sortingKey: string}

// ClickHouse returns rows in no particular order without ORDER BY, so unsorted table views order by the table's
// sorting key to keep pages fetched with OFFSET from overlapping or skipping rows where it can.
function buildTableStatement(table: TableRef, info: TableInfo, filters: Filter[], sorts: Sort[], page: Page | null = null): Statement {
  const params: Record<string, string> = {}
  const where = buildWhereClause(filters, 't', info.types, params)
  const orderBy = sorts.length > 0 ? buildOrderByClause(sorts, 't') : info.sortingKey !== '' ? ` ORDER BY ${info.sortingKey}` : ''
  return {text: `SELECT * FROM ${tableName(table)} AS t${where}${orderBy}${buildLimitClause(page)}`, params}
}

function buildTableCountStatement(table: TableRef, info: TableInfo, filters: Filter[], select = 'count()'): Statement {
  const params: Record<string, string> = {}
  return {text: `SELECT ${select} FROM ${tableName(table)} AS t${buildWhereClause(filters, 't', info.types, params)}`, params}
}

async function loadTableInfo(connection: ClickhouseConnectionConfig, table: TableRef): Promise<TableInfo> {
  const rows = await readAll(connection, {
    text: `
      SELECT c.name, c.type, t.sorting_key
      FROM system.columns AS c
      INNER JOIN system.tables AS t ON t.database = c.database AND t.name = c.table
      WHERE c.database = {schema:String} AND c.table = {name:String}
      ORDER BY c.position
    `,
    params: {schema: table.schema, name: table.name},
  })
  return {types: new Map(rows.map((row) => [row[0] as string, row[1] as string])), sortingKey: (rows[0]?.[2] as string | undefined) ?? ''}
}

async function describeQuery(connection: ClickhouseConnectionConfig, sql: string, filters: Filter[]): Promise<Map<string, string>> {
  if (!filters.some((filter) => filter.op !== 'is_null' && filter.op !== 'is_not_null')) return new Map()
  const rows = await readAll(connection, {text: `DESCRIBE TABLE (\n${stripTrailingSemicolon(sql)}\n)`, params: {}})
  return new Map(rows.map((row) => [row[0] as string, row[1] as string]))
}

async function countRows(connection: ClickhouseConnectionConfig, statement: Statement): Promise<number | null> {
  try {
    const rows = await readAll(connection, statement)
    return Number(rows[0][0])
  } catch (error) {
    reportError('Unable to count the rows', error)
    return null
  }
}

async function execute(connection: ClickhouseConnectionConfig, statement: Statement, countStatement: Statement | null, maxRows: number, offset: number): Promise<DatabaseQueryResult> {
  const {fields, rawRows} = await withResult(connection, statement, async ({columns, rows}) => {
    const rawRows: unknown[][] = []
    for await (const row of rows) {
      rawRows.push(row)
      if (rawRows.length > maxRows) break
    }
    return {fields: columns, rawRows}
  })
  const hasMore = rawRows.length > maxRows
  const count = !hasMore ? offset + rawRows.length : countStatement !== null && fields.length > 0 ? await countRows(connection, countStatement) : null

  const types = fields.map((field) => toColumnType(field.type))
  const rows: QueryRow[] = rawRows.slice(0, maxRows).map((row) => ({rowId: null, values: row.map((value, index) => toDisplayValue(value, types[index]))}))
  const columns: QueryColumn[] = fields.map((field, colIndex) => ({
    name: field.name,
    tpe: types[colIndex],
    maxCharWidthCount: types[colIndex] === 'timestamp'
      ? TIMESTAMP_CHAR_WIDTH
      : rows.reduce((max, row) => Math.max(max, charWidth(row.values[colIndex])), 0),
    nullable: field.type.startsWith('Nullable(') || field.type.startsWith('LowCardinality(Nullable('),
  }))
  return {columns, rows, hasMore, count, keyColumns: null}
}

function pageAt(offset: number): {page: Page, maxRows: number} {
  const start = Math.max(0, Math.floor(offset))
  const maxRows = start === 0 ? MAX_ROW_INITIAL_LOAD : MAX_ROW_LOAD_MORE
  return {page: {limit: maxRows + 1, offset: start}, maxRows}
}

const VIEW_ENGINES = new Set(['View', 'MaterializedView', 'LiveView', 'WindowView'])

export async function loadTables({connection}: {connection: ClickhouseConnectionConfig}): Promise<DatabaseTableInfo[]> {
  const rows = await readAll(connection, {
    text: `
      SELECT c.database, c.table, t.engine, c.name, c.type
      FROM system.columns AS c
      INNER JOIN system.tables AS t ON t.database = c.database AND t.name = c.table
      WHERE c.database NOT IN ('system', 'INFORMATION_SCHEMA', 'information_schema') AND NOT t.is_temporary
      ORDER BY c.database, c.table, c.position
    `,
    params: {},
  })
  const tables = new Map<string, DatabaseTableInfo>()
  for (const [schema, name, engine, column, type] of rows as string[][]) {
    const key = JSON.stringify([schema, name])
    let table = tables.get(key)
    if (!table) {
      table = {schema, name, kind: VIEW_ENGINES.has(engine) ? 'view' : 'table', columns: []}
      tables.set(key, table)
    }
    table.columns.push({name: column, tpe: toColumnType(type)})
  }
  return [...tables.values()]
}

export async function runQuery({connection, sql, filters = [], sorts = [], offset = 0, readOnly = true}: {
  connection: ClickhouseConnectionConfig
  sql: string
  filters?: Filter[]
  sorts?: Sort[]
  offset?: number
  readOnly?: boolean
}): Promise<DatabaseQueryResult> {
  const {page, maxRows} = pageAt(offset)
  const types = await describeQuery(connection, sql, filters)
  const count = page.offset === 0 ? buildCountStatement(sql, types, filters) : null
  return execute(
    connection,
    {...buildStatement(sql, types, filters, sorts, page.offset === 0 ? null : page), readOnly},
    count && {...count, readOnly},
    maxRows,
    page.offset,
  )
}

export async function viewTable({connection, table, filters = [], sorts = [], offset = 0}: {
  connection: ClickhouseConnectionConfig
  table: TableRef
  filters?: Filter[]
  sorts?: Sort[]
  offset?: number
}): Promise<DatabaseQueryResult> {
  const {page, maxRows} = pageAt(offset)
  const info = await loadTableInfo(connection, table)
  return execute(
    connection,
    buildTableStatement(table, info, filters, sorts, page),
    page.offset === 0 ? buildTableCountStatement(table, info, filters) : null,
    maxRows,
    page.offset,
  )
}

export async function updateCell(): Promise<QueryRow> {
  throw new Error(EDITING_UNSUPPORTED_MESSAGE)
}

export async function insertRow(): Promise<QueryRow> {
  throw new Error(EDITING_UNSUPPORTED_MESSAGE)
}

export async function deleteRow(): Promise<null> {
  throw new Error(EDITING_UNSUPPORTED_MESSAGE)
}

export async function streamRows({connection, source, filters, sorts, page = null, signal, onColumns, onRows}: {
  connection: ClickhouseConnectionConfig
  source: DatabaseSource
  filters: Filter[]
  sorts: Sort[]
  page?: Page | null
  signal: AbortSignal
  onColumns: (columns: StreamColumn[]) => Promise<void>
  onRows: (rows: (string | null)[][]) => Promise<void>
}): Promise<void> {
  const statement = source.kind === 'table'
    ? buildTableStatement(source.table, await loadTableInfo(connection, source.table), filters, sorts, page)
    : {...buildStatement(source.sql, await describeQuery(connection, source.sql, filters), filters, sorts, page), readOnly: true}
  await withResult(connection, statement, async ({columns, rows}) => {
    const types = columns.map((column) => toColumnType(column.type))
    await onColumns(columns.map((column, index) => ({name: column.name, tpe: types[index]})))
    let batch: (string | null)[][] = []
    for await (const row of rows) {
      if (signal.aborted) throw new Error('Canceled')
      batch.push(row.map((value, index) => toStreamText(value, types[index])))
      if (batch.length >= STREAM_BATCH_SIZE) {
        await onRows(batch)
        batch = []
      }
    }
    if (signal.aborted) throw new Error('Canceled')
    if (batch.length > 0) await onRows(batch)
  }, signal)
}

// Aggregates of no rows return the type's default, such as 0, so the OrNull variants are used. Integer sums wrap around
// on overflow, so they are summed as Int256.
function clickhouseAggregates({name, tpe}: StatsColumn): string {
  const column = quoteIdentifier(name)
  const sum = tpe === 'bigint' ? `sumOrNull(toInt256(${column}))` : `sumOrNull(${column})`
  return [sum, `minOrNull(${column})`, `maxOrNull(${column})`].map((aggregate) => `toString(${aggregate})`).join(', ')
}

export async function aggregateColumns({connection, source, filters, columns, signal}: {
  connection: ClickhouseConnectionConfig
  source: DatabaseSource
  filters: Filter[]
  columns: StatsColumn[]
  signal: AbortSignal
}): Promise<ColumnStats[]> {
  const select = columns.map(clickhouseAggregates).join(', ')
  const statement = source.kind === 'table'
    ? buildTableCountStatement(source.table, await loadTableInfo(connection, source.table), filters, select)
    : {...buildCountStatement(source.sql, await describeQuery(connection, source.sql, filters), filters, select), readOnly: true}
  return withResult(connection, statement, async ({rows}) => {
    const first = await rows.next()
    return toColumnStats(first.done ? [] : first.value, columns)
  }, signal)
}

const CLICKHOUSE_BUCKETS: Record<PivotBucket, string> = {
  day: 'toDate',
  week: 'toMonday',
  month: 'toStartOfMonth',
  quarter: 'toStartOfQuarter',
  year: 'toStartOfYear',
}

// Aggregates of no values return the type's default, such as 0, so the OrNull variants are used. Integer sums wrap
// around on overflow, so they are summed as Int256.
function clickhouseMeasure(measure: PivotMeasure, column: string): string {
  switch (measure.kind) {
    case 'count': return 'count()'
    case 'count_column': return `count(${column})`
    case 'sum': return measure.tpe === 'bigint' ? `toString(sumOrNull(toInt256(${column})))` : `sumOrNull(${column})`
    case 'min': return `minOrNull(${column})`
    case 'max': return `maxOrNull(${column})`
    case 'count_distinct': return `uniqExact(${column})`
  }
}

const PIVOT_DIALECT: PivotDialect = {
  quote: quoteIdentifier,
  bucket: (column, bucket) => `toString(${CLICKHOUSE_BUCKETS[bucket]}(${column}))`,
  timestampText: (column) => `toString(${column})`,
  measure: clickhouseMeasure,
}

export async function pivotGroups({connection, source, filters, query, signal}: {
  connection: ClickhouseConnectionConfig
  source: DatabaseSource
  filters: Filter[]
  query: PivotQuery
  signal: AbortSignal
}): Promise<PivotGroups> {
  const {select, groupBy, orderBy} = buildPivotSql(query, PIVOT_DIALECT)
  const statement = source.kind === 'table'
    ? buildTableCountStatement(source.table, await loadTableInfo(connection, source.table), filters, select)
    : {...buildCountStatement(source.sql, await describeQuery(connection, source.sql, filters), filters, select), readOnly: true}
  return withResult(connection, {...statement, text: `${statement.text}${groupBy}${orderBy} LIMIT ${query.limit + 1}`}, async ({rows}) => {
    const all: unknown[][] = []
    for await (const row of rows) all.push(row)
    return toPivotGroups(all, query)
  }, signal)
}
