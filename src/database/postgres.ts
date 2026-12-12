import {Client, types, type ClientConfig, type FieldDef, Query} from 'pg'
import {reportError} from './errorReporting'
import Cursor from 'pg-cursor'
import {buildInsertValues} from '../common/insert'
import {toColumnStats} from '../common/columnStats'
import {buildPivotSql, toPivotGroups, type PivotDialect, type PivotGroups, type PivotQuery} from '../common/pivot'
import type {ColumnStats, ColumnType, DatabaseQueryResult, DatabaseTableInfo, Filter, FilterOp, InsertValues, PostgresConnectionConfig, DatabaseSource, TableRef, QueryColumn, QueryRow, QueryRowId, Sort, StatsColumn} from '../common/types'

const MAX_ROW_INITIAL_LOAD = 1000
const MAX_ROW_LOAD_MORE = 10000
const CONNECTION_TIMEOUT_MS = 10_000
const TIMESTAMP_CHAR_WIDTH = 25

const OID = {
  bool: 16,
  int8: 20,
  int2: 21,
  int4: 23,
  float4: 700,
  float8: 701,
  numeric: 1700,
  date: 1082,
  timestamp: 1114,
  timestamptz: 1184,
  interval: 1186,
}

export function toColumnType(oid: number): ColumnType {
  switch (oid) {
    case OID.int2:
    case OID.int4:
    case OID.int8:
      return 'bigint'
    case OID.float4:
    case OID.float8:
    case OID.numeric:
      return 'double'
    case OID.bool:
      return 'boolean'
    case OID.date:
    case OID.timestamp:
    case OID.timestamptz:
      return 'timestamp'
    default:
      return 'varchar'
  }
}

function toColumnTypeFromName(dataType: string): ColumnType {
  if (['smallint', 'integer', 'bigint'].includes(dataType)) return 'bigint'
  if (['real', 'double precision', 'numeric'].includes(dataType)) return 'double'
  if (dataType === 'boolean') return 'boolean'
  if (dataType === 'date' || dataType.startsWith('timestamp')) return 'timestamp'
  return 'varchar'
}

function parseNaiveUtc(value: string, suffix: string): Date | string {
  const date = new Date(`${value.replace(' ', 'T')}${suffix}`)
  return Number.isNaN(date.getTime()) ? value : date
}

// pg parses dates and timestamps without a time zone as local time. The result grid shows ISO strings, so they would
// appear shifted by the local offset. Parsing them as UTC keeps the values exactly as stored.
const typeParsers = {
  getTypeParser(oid: number, format?: 'text' | 'binary'): (value: string) => unknown {
    switch (oid) {
      case OID.int8:
        return (value) => (Number.isSafeInteger(Number(value)) ? Number(value) : value)
      case OID.date:
        return (value) => parseNaiveUtc(value, 'T00:00:00Z')
      case OID.timestamp:
        return (value) => parseNaiveUtc(value, 'Z')
      case OID.interval:
        return (value) => value
      default:
        return types.getTypeParser(oid, format ?? 'text')
    }
  },
}

function toClientConfig(config: PostgresConnectionConfig, ssl: ClientConfig['ssl']): ClientConfig {
  return {
    host: config.host,
    port: config.port,
    database: config.database || undefined,
    user: config.user || undefined,
    password: config.password,
    ssl,
    connectionTimeoutMillis: CONNECTION_TIMEOUT_MS,
    // Timestamps are shown and edited in UTC, so a timestamptz typed into the editor must be read as UTC too.
    // Downloads parse dates and timestamps from text, which needs the ISO output format.
    options: '-c TimeZone=UTC -c DateStyle=ISO',
  }
}

async function connect(config: PostgresConnectionConfig): Promise<Client> {
  const attempts: ClientConfig['ssl'][] = {
    'disable': [false],
    'prefer': [{rejectUnauthorized: false}, false],
    'require': [{rejectUnauthorized: false}],
    'verify-full': [true],
  }[config.ssl]

  for (const [index, ssl] of attempts.entries()) {
    const client = new Client(toClientConfig(config, ssl))
    try {
      await client.connect()
      return client
    } catch (error) {
      await client.end().catch((endError) => reportError('Failed to close the Postgres connection', endError))
      const isLast = index === attempts.length - 1
      if (isLast || !(error instanceof Error) || !/does not support SSL/i.test(error.message)) throw error
    }
  }
  throw new Error('Unable to connect')
}

async function withClient<T>(config: PostgresConnectionConfig, fn: (client: Client) => Promise<T>, signal?: AbortSignal): Promise<T> {
  let client: Client
  try {
    client = await connect(config)
  } catch (error) {
    throw describeError(error)
  }
  let ending: Promise<void> | null = null
  const end = (): Promise<void> => (ending ??= client.end())
  const abort = (): void => void end().catch((error) => reportError('Failed to close the Postgres connection', error))
  signal?.addEventListener('abort', abort)
  try {
    if (signal?.aborted) throw new Error('Canceled')
    return await fn(client)
  } catch (error) {
    throw signal?.aborted ? new Error('Canceled') : describeError(error)
  } finally {
    signal?.removeEventListener('abort', abort)
    await end().catch((error) => reportError('Failed to close the Postgres connection', error))
  }
}

function describeError(error: unknown): Error {
  if (!(error instanceof Error)) return new Error(String(error))
  if (error instanceof AggregateError && error.errors.length > 0) return describeError(error.errors[0])
  if (/client password must be a string/.test(error.message)) return new Error('The server requires a password.')
  if (/cannot insert multiple commands into a prepared statement/.test(error.message)) {
    return new Error(`${error.message}\n\nRun one statement at a time.`)
  }
  const {detail, hint} = error as Error & {detail?: string, hint?: string}
  const lines = [error.message]
  if (detail) lines.push(`DETAIL: ${detail}`)
  if (hint) lines.push(`HINT: ${hint}`)
  return Object.assign(new Error(lines.join('\n')), {code: (error as Error & {code?: string}).code})
}

export async function loadTables({connection}: {connection: PostgresConnectionConfig}): Promise<DatabaseTableInfo[]> {
  return withClient(connection, async (client) => {
    const result = await client.query<{table_schema: string, table_name: string, table_type: string, column_name: string, data_type: string}>(`
      SELECT c.table_schema, c.table_name, t.table_type, c.column_name, c.data_type
      FROM information_schema.columns c
      JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
      WHERE c.table_schema NOT IN ('pg_catalog', 'information_schema') AND c.table_schema NOT LIKE 'pg\\_toast%'
      ORDER BY c.table_schema, c.table_name, c.ordinal_position
    `)

    const tables = new Map<string, DatabaseTableInfo>()
    for (const row of result.rows) {
      const key = `${row.table_schema}.${row.table_name}`
      let table = tables.get(key)
      if (!table) {
        table = {schema: row.table_schema, name: row.table_name, kind: row.table_type === 'VIEW' ? 'view' : 'table', columns: []}
        tables.set(key, table)
      }
      table.columns.push({name: row.column_name, tpe: toColumnTypeFromName(row.data_type)})
    }
    return [...tables.values()]
  })
}

function readCursor(cursor: Cursor, count: number): Promise<{rows: unknown[][], fields: FieldDef[]}> {
  return new Promise((resolve, reject) => {
    cursor.read(count, (error, rows, result) => {
      if (error) {
        reject(error)
      } else {
        resolve({rows: rows as unknown[][], fields: result?.fields ?? []})
      }
    })
  })
}

function toDisplayValue(value: unknown): QueryRow['values'][number] {
  if (value === null || value === undefined) return value as unknown as string
  if (typeof value === 'string' || typeof value === 'number' || value instanceof Date) return value
  if (typeof value === 'boolean' || typeof value === 'bigint') return String(value)
  if (Buffer.isBuffer(value)) return `\\x${value.toString('hex')}`
  return JSON.stringify(value)
}

function charWidth(value: QueryRow['values'][number]): number {
  if (value === null || value === undefined) return 0
  const text = value instanceof Date ? value.toISOString() : String(value)
  const newline = text.indexOf('\n')
  return newline === -1 ? text.length : newline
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

function quoteIdentifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`
}

type Page = {limit: number, offset: number}
type Statement = {text: string, values: (string | number)[]}

function buildWhereClause(filters: Filter[], alias: string, values: (string | number)[]): string {
  const conditions = filters.map((filter) => {
    const column = `${alias}.${quoteIdentifier(filter.name)}`
    if (filter.op === 'is_null' || filter.op === 'is_not_null') return `${column} ${FILTER_OPERATORS[filter.op]}`
    values.push(filter.value ?? '')
    return `${column} ${FILTER_OPERATORS[filter.op]} $${values.length}`
  })
  return conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : ''
}

function buildOrderByClause(sorts: Sort[], alias: string): string {
  if (sorts.length === 0) return ''
  return ` ORDER BY ${sorts.map((sort) => `${alias}.${quoteIdentifier(sort.name)} ${sort.direction === 'asc' ? 'ASC' : 'DESC'}`).join(', ')}`
}

function buildLimitClause(page: Page | null, values: (string | number)[]): string {
  if (page === null) return ''
  values.push(page.limit, page.offset)
  return ` LIMIT $${values.length - 1} OFFSET $${values.length}`
}

function stripTrailingSemicolon(sql: string): string {
  return sql.trim().replace(/;(\s|--[^\n]*)*$/, '')
}

function buildStatement(sql: string, filters: Filter[], sorts: Sort[], page: Page | null = null): Statement {
  if (filters.length === 0 && sorts.length === 0 && page === null) return {text: sql.trim().replace(/;+$/, ''), values: []}
  const statement = stripTrailingSemicolon(sql)

  const values: (string | number)[] = []
  const where = buildWhereClause(filters, 'q', values)
  const orderBy = buildOrderByClause(sorts, 'q')
  const limit = buildLimitClause(page, values)
  // The newlines keep a trailing line comment in the user's SQL from swallowing the closing parenthesis.
  return {text: `SELECT * FROM (\n${statement}\n) AS q${where}${orderBy}${limit}`, values}
}

function buildCountStatement(sql: string, filters: Filter[], select = 'count(*)'): Statement {
  const values: (string | number)[] = []
  const where = buildWhereClause(filters, 'q', values)
  return {text: `SELECT ${select} FROM (\n${stripTrailingSemicolon(sql)}\n) AS q${where}`, values}
}

function buildTableCountStatement(table: TableRef, filters: Filter[], select = 'count(*)'): Statement {
  const values: (string | number)[] = []
  const where = buildWhereClause(filters, 't', values)
  return {text: `SELECT ${select} FROM ${quoteIdentifier(table.schema)}.${quoteIdentifier(table.name)} AS t${where}`, values}
}

// Postgres returns rows in no particular order without ORDER BY, so table views end the order with the key columns to keep
// pages fetched with OFFSET from overlapping or skipping rows. The key's index lets Postgres read only the first rows of a
// page instead of sorting the whole table. A table without a key is ordered by the whole row, which needs a full sort.
// The "C" collation makes that order independent of locale. It's (t.*)::text rather than t::text because a bare t means
// the column t when the table has a column with that name.
// With selectKeys, the key columns are selected again as text after the table's own columns. Text works as a query
// parameter for any column type, so the row id can later identify the row in an UPDATE without depending on how values
// were parsed.
function buildTableStatement(table: TableRef, keyColumns: string[], filters: Filter[], sorts: Sort[], page: Page | null = null, selectKeys = true): Statement {
  const values: (string | number)[] = []
  const keys = selectKeys ? keyColumns.map((column) => `, t.${quoteIdentifier(column)}::text`).join('') : ''
  const where = buildWhereClause(filters, 't', values)
  const orderBy = keyColumns.length > 0
    ? buildOrderByClause([...sorts, ...keyColumns.filter((column) => !sorts.some((sort) => sort.name === column)).map((name): Sort => ({name, direction: 'asc'}))], 't')
    : sorts.length > 0 ? buildOrderByClause(sorts, 't') : ' ORDER BY (t.*)::text COLLATE "C"'
  const limit = buildLimitClause(page, values)
  return {text: `SELECT t.*${keys} FROM ${quoteIdentifier(table.schema)}.${quoteIdentifier(table.name)} AS t${where}${orderBy}${limit}`, values}
}

// A unique index identifies a row only when none of its columns can be NULL, because a unique index allows many NULLs.
// Partial and expression indexes are skipped as well. The primary key wins; otherwise the narrowest unique index does.
async function findKeyColumns(client: Client, table: TableRef): Promise<string[] | null> {
  const result = await client.query<{columns: string[]}>(`
    SELECT array_agg(a.attname::text ORDER BY k.ord) AS columns
    FROM pg_index i
    CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)
    JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
    WHERE i.indrelid = $1::regclass
      AND (i.indisprimary OR i.indisunique)
      AND i.indisvalid
      AND i.indpred IS NULL
      AND i.indexprs IS NULL
    GROUP BY i.indexrelid, i.indisprimary
    HAVING bool_and(a.attnotnull)
    ORDER BY i.indisprimary DESC, count(*), i.indexrelid
    LIMIT 1
  `, [`${quoteIdentifier(table.schema)}.${quoteIdentifier(table.name)}`])
  return result.rows[0]?.columns ?? null
}

async function countRows(client: Client, statement: Statement): Promise<number | null> {
  try {
    const result = await client.query<{count: string}>(statement.text, statement.values)
    return Number(result.rows[0].count)
  } catch (error) {
    reportError('Unable to count the rows', error)
    return null
  }
}

type ColumnInfo = Pick<QueryColumn, 'nullable' | 'defaultValue' | 'generated'>

type Prepared = {statement: Statement, countStatement: Statement | null, keyColumns: string[] | null, columnInfo?: Map<string, ColumnInfo>}

async function loadColumnInfo(client: Client, table: TableRef): Promise<Map<string, ColumnInfo>> {
  const result = await client.query<{name: string, nullable: boolean, expression: string | null, identity: string, generated: string}>(`
    SELECT a.attname AS name, NOT a.attnotnull AS nullable, pg_get_expr(d.adbin, d.adrelid) AS expression,
      a.attidentity AS identity, a.attgenerated AS generated
    FROM pg_attribute a
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped
  `, [`${quoteIdentifier(table.schema)}.${quoteIdentifier(table.name)}`])
  return new Map(result.rows.map((row) => [row.name, {
    nullable: row.nullable,
    defaultValue: describeDefault(row.expression, row.identity, row.generated),
    generated: row.identity === 'a' || row.generated !== '',
  }]))
}

function describeDefault(expression: string | null, identity: string, generated: string): string | null {
  if (identity === 'a') return 'GENERATED ALWAYS AS IDENTITY'
  if (identity === 'd') return 'GENERATED BY DEFAULT AS IDENTITY'
  if (generated === 's') return `GENERATED ALWAYS AS (${expression}) STORED`
  if (generated === 'v') return `GENERATED ALWAYS AS (${expression}) VIRTUAL`
  return expression
}

async function execute(
  connection: PostgresConnectionConfig,
  prepare: (client: Client) => Promise<Prepared>,
  maxRows: number,
  offset: number,
): Promise<DatabaseQueryResult> {
  return withClient(connection, async (client) => {
    const {statement, countStatement, keyColumns, columnInfo} = await prepare(client)
    const cursor = client.query(new Cursor(statement.text, statement.values, {rowMode: 'array', types: typeParsers}))
    const {rows: rawRows, fields: allFields} = await readCursor(cursor, maxRows + 1)
    const hasMore = rawRows.length > maxRows
    await cursor.close()
    const count = !hasMore ? offset + rawRows.length : countStatement !== null && allFields.length > 0 ? await countRows(client, countStatement) : null

    const fields = allFields.slice(0, allFields.length - (keyColumns?.length ?? 0))
    const rows = rawRows.slice(0, maxRows).map((row) => toQueryRow(row, fields.length, keyColumns))

    const columns: QueryColumn[] = fields.map((field, colIndex) => {
      const tpe = toColumnType(field.dataTypeID)
      return {
        name: field.name,
        tpe,
        maxCharWidthCount: tpe === 'timestamp'
          ? TIMESTAMP_CHAR_WIDTH
          : rows.reduce((max, row) => Math.max(max, charWidth(row.values[colIndex])), 0),
        ...columnInfo?.get(field.name),
      }
    })

    return {columns, rows, hasMore, count, keyColumns}
  })
}

function toQueryRow(row: unknown[], fieldCount: number, keyColumns: string[] | null): QueryRow {
  return {
    rowId: keyColumns === null ? null : Object.fromEntries(keyColumns.map((column, index) => [column, row[fieldCount + index]])),
    values: row.slice(0, fieldCount).map(toDisplayValue),
  }
}

function pageAt(offset: number): {page: Page, maxRows: number} {
  const start = Math.max(0, Math.floor(offset))
  const maxRows = start === 0 ? MAX_ROW_INITIAL_LOAD : MAX_ROW_LOAD_MORE
  return {page: {limit: maxRows + 1, offset: start}, maxRows}
}

export async function runQuery({connection, sql, filters = [], sorts = [], offset = 0, readOnly = true}: {
  connection: PostgresConnectionConfig
  sql: string
  filters?: Filter[]
  sorts?: Sort[]
  offset?: number
  readOnly?: boolean
}): Promise<DatabaseQueryResult> {
  const {page, maxRows} = pageAt(offset)
  return execute(connection, async (client) => {
    if (readOnly) await client.query('BEGIN READ ONLY')
    return {
      statement: buildStatement(sql, filters, sorts, page.offset === 0 ? null : page),
      countStatement: page.offset === 0 ? buildCountStatement(sql, filters) : null,
      keyColumns: null,
    }
  }, maxRows, page.offset)
}

export async function viewTable({connection, table, filters = [], sorts = [], offset = 0}: {
  connection: PostgresConnectionConfig
  table: TableRef
  filters?: Filter[]
  sorts?: Sort[]
  offset?: number
}): Promise<DatabaseQueryResult> {
  const {page, maxRows} = pageAt(offset)
  return execute(connection, async (client) => {
    const keyColumns = await findKeyColumns(client, table)
    return {
      statement: buildTableStatement(table, keyColumns ?? [], filters, sorts, page),
      countStatement: page.offset === 0 ? buildTableCountStatement(table, filters) : null,
      keyColumns,
      columnInfo: page.offset === 0 ? await loadColumnInfo(client, table) : undefined,
    }
  }, maxRows, page.offset)
}

export async function updateCell({connection, table, column, rowId, value}: {
  connection: PostgresConnectionConfig
  table: TableRef
  column: string
  rowId: QueryRowId
  value: string | null
}): Promise<QueryRow> {
  const keyColumns = Object.keys(rowId)
  if (keyColumns.length === 0) throw new Error('This row can\'t be edited because its table has no primary key or unique index.')

  const where = keyColumns.map((key, index) => `t.${quoteIdentifier(key)} = $${index + 2}`).join(' AND ')
  const keys = keyColumns.map((key) => `, t.${quoteIdentifier(key)}::text`).join('')
  const text = `UPDATE ${quoteIdentifier(table.schema)}.${quoteIdentifier(table.name)} AS t SET ${quoteIdentifier(column)} = $1 WHERE ${where} RETURNING t.*${keys}`
  const values = [value, ...keyColumns.map((key) => rowId[key])]

  return withClient(connection, async (client) => {
    await client.query('BEGIN')
    try {
      const result = await client.query<unknown[]>({text, values, rowMode: 'array', types: typeParsers})
      if (result.rows.length !== 1) {
        throw new Error(result.rows.length === 0
          ? 'The row no longer exists. It may have been changed or deleted since it was loaded.'
          : `The update matched ${result.rows.length} rows instead of one, so it was rolled back.`)
      }
      await client.query('COMMIT')
      return toQueryRow(result.rows[0], result.fields.length - keyColumns.length, keyColumns)
    } catch (error) {
      await client.query('ROLLBACK').catch((rollbackError) => reportError('Failed to roll back', rollbackError))
      throw error
    }
  })
}

export async function insertRow({connection, table, values}: {
  connection: PostgresConnectionConfig
  table: TableRef
  values: InsertValues
}): Promise<QueryRow> {
  const {columns, expressions, params} = buildInsertValues(values, 'now()')
  const target = `${quoteIdentifier(table.schema)}.${quoteIdentifier(table.name)}`

  return withClient(connection, async (client) => {
    const keyColumns = await findKeyColumns(client, table)
    const keys = (keyColumns ?? []).map((key) => `, t.${quoteIdentifier(key)}::text`).join('')
    const insert = columns.length === 0
      ? `INSERT INTO ${target} AS t DEFAULT VALUES`
      : `INSERT INTO ${target} AS t (${columns.map(quoteIdentifier).join(', ')}) VALUES (${expressions.join(', ')})`
    const result = await client.query<unknown[]>({
      text: `${insert} RETURNING t.*${keys}`,
      values: params,
      rowMode: 'array',
      types: typeParsers,
    })
    return toQueryRow(result.rows[0], result.fields.length - (keyColumns?.length ?? 0), keyColumns)
  })
}

export async function deleteRow({connection, table, rowId}: {
  connection: PostgresConnectionConfig
  table: TableRef
  rowId: QueryRowId
}): Promise<null> {
  const keyColumns = Object.keys(rowId)
  if (keyColumns.length === 0) throw new Error('This row can\'t be deleted because its table has no primary key or unique index.')

  const where = keyColumns.map((key, index) => `t.${quoteIdentifier(key)} = $${index + 1}`).join(' AND ')
  const text = `DELETE FROM ${quoteIdentifier(table.schema)}.${quoteIdentifier(table.name)} AS t WHERE ${where}`
  const values = keyColumns.map((key) => rowId[key])

  return withClient(connection, async (client) => {
    await client.query('BEGIN')
    try {
      const result = await client.query({text, values})
      if (result.rowCount !== 1) {
        throw new Error(result.rowCount === 0
          ? 'The row no longer exists. It may have been changed or deleted since it was loaded.'
          : `The delete matched ${result.rowCount} rows instead of one, so it was rolled back.`)
      }
      await client.query('COMMIT')
      return null
    } catch (error) {
      await client.query('ROLLBACK').catch((rollbackError) => reportError('Failed to roll back', rollbackError))
      throw error
    }
  })
}

const STREAM_BATCH_SIZE = 5000

const rawTextParsers = {
  getTypeParser(): (value: string) => string {
    return (value) => value
  },
}

export type StreamColumn = {name: string, tpe: ColumnType}

export async function streamRows({connection, source, filters, sorts, page = null, signal, onColumns, onRows}: {
  connection: PostgresConnectionConfig
  source: DatabaseSource
  filters: Filter[]
  sorts: Sort[]
  page?: Page | null
  signal: AbortSignal
  onColumns: (columns: StreamColumn[]) => Promise<void>
  onRows: (rows: (string | null)[][]) => Promise<void>
}): Promise<void> {
  await withClient(connection, async (client) => {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const statement = source.kind === 'table'
      ? buildTableStatement(source.table, await findKeyColumns(client, source.table) ?? [], filters, sorts, page, false)
      : buildStatement(source.sql, filters, sorts, page)
    const cursor = client.query(new Cursor(statement.text, statement.values, {rowMode: 'array', types: rawTextParsers}))
    let columnsSent = false
    while (true) {
      const {rows, fields} = await readCursor(cursor, STREAM_BATCH_SIZE)
      if (signal.aborted) throw new Error('Canceled')
      if (!columnsSent) {
        await onColumns(fields.map((field) => ({name: field.name, tpe: toColumnType(field.dataTypeID)})))
        columnsSent = true
      }
      if (rows.length === 0) break
      await onRows(rows as (string | null)[][])
    }
    await cursor.close()
    await client.query('COMMIT')
  }, signal)
}

export async function aggregateColumns({connection, source, filters, columns, signal}: {
  connection: PostgresConnectionConfig
  source: DatabaseSource
  filters: Filter[]
  columns: StatsColumn[]
  signal: AbortSignal
}): Promise<ColumnStats[]> {
  const select = columns
    .map(({name}) => ['SUM', 'MIN', 'MAX'].map((fn) => `${fn}(${quoteIdentifier(name)})::text`).join(', '))
    .join(', ')
  return withClient(connection, async (client) => {
    await client.query('BEGIN READ ONLY')
    const statement = source.kind === 'table'
      ? buildTableCountStatement(source.table, filters, select)
      : buildCountStatement(source.sql, filters, select)
    const result = await client.query({text: statement.text, values: statement.values, rowMode: 'array'})
    return toColumnStats(result.rows[0], columns)
  }, signal)
}

const PIVOT_DIALECT: PivotDialect = {
  quote: quoteIdentifier,
  bucket: (column, bucket) => `CAST(date_trunc('${bucket}', CAST(${column} AS timestamp)) AS text)`,
  timestampText: (column) => `CAST(${column} AS text)`,
}

export async function pivotGroups({connection, source, filters, query, signal}: {
  connection: PostgresConnectionConfig
  source: DatabaseSource
  filters: Filter[]
  query: PivotQuery
  signal: AbortSignal
}): Promise<PivotGroups> {
  const {select, groupBy, orderBy} = buildPivotSql(query, PIVOT_DIALECT)
  return withClient(connection, async (client) => {
    await client.query('BEGIN READ ONLY')
    const statement = source.kind === 'table'
      ? buildTableCountStatement(source.table, filters, select)
      : buildCountStatement(source.sql, filters, select)
    const result = await client.query({text: `${statement.text}${groupBy}${orderBy} LIMIT ${query.limit + 1}`, values: statement.values, rowMode: 'array', types: rawTextParsers})
    return toPivotGroups(result.rows, query)
  }, signal)
}
