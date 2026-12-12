import type {Connection as CoreConnection} from 'mysql2'
import {reportError} from './errorReporting'
import mysql, {type Connection, type FieldPacket, type ResultSetHeader} from 'mysql2/promise'
import {buildInsertValues} from '../common/insert'
import {toColumnStats} from '../common/columnStats'
import {buildPivotSql, toPivotGroups, type PivotBucket, type PivotDialect, type PivotGroups, type PivotQuery} from '../common/pivot'
import type {ColumnStats, ColumnType, DatabaseQueryResult, DatabaseSource, DatabaseTableInfo, Filter, FilterOp, InsertValues, MysqlConnectionConfig, QueryColumn, QueryRow, QueryRowId, Sort, StatsColumn, TableRef} from '../common/types'
import type {StreamColumn} from './postgres'

const MAX_ROW_INITIAL_LOAD = 1000
const MAX_ROW_LOAD_MORE = 10000
const CONNECTION_TIMEOUT_MS = 10_000
const TIMESTAMP_CHAR_WIDTH = 25
const STREAM_BATCH_SIZE = 5000
const SYSTEM_SCHEMAS = ['mysql', 'information_schema', 'performance_schema', 'sys']

const TYPE = {
  decimal: 0,
  tiny: 1,
  short: 2,
  long: 3,
  float: 4,
  double: 5,
  timestamp: 7,
  longlong: 8,
  int24: 9,
  date: 10,
  datetime: 12,
  year: 13,
  newdate: 14,
  newdecimal: 246,
}

function toColumnType(type: number | undefined): ColumnType {
  switch (type) {
    case TYPE.tiny:
    case TYPE.short:
    case TYPE.long:
    case TYPE.longlong:
    case TYPE.int24:
    case TYPE.year:
      return 'bigint'
    case TYPE.float:
    case TYPE.double:
    case TYPE.decimal:
    case TYPE.newdecimal:
      return 'double'
    case TYPE.date:
    case TYPE.newdate:
    case TYPE.datetime:
    case TYPE.timestamp:
      return 'timestamp'
    default:
      return 'varchar'
  }
}

function toColumnTypeFromName(dataType: string): ColumnType {
  if (['tinyint', 'smallint', 'mediumint', 'int', 'bigint', 'year'].includes(dataType)) return 'bigint'
  if (['float', 'double', 'decimal'].includes(dataType)) return 'double'
  if (['date', 'datetime', 'timestamp'].includes(dataType)) return 'timestamp'
  return 'varchar'
}

function fieldType(field: FieldPacket): ColumnType {
  return toColumnType(field.columnType ?? field.type)
}

// Streaming needs the callback connection, which the promise wrapper keeps but doesn't declare in its types.
function core(client: Connection): CoreConnection {
  return (client as unknown as {connection: CoreConnection}).connection
}

// Without "Use SSL", TLS is still preferred, like the mysql client's default. MySQL 8's caching_sha2_password can't log in
// over plain TCP until the server has cached the password, so plain TCP is only the fallback for servers without TLS.
async function open(config: MysqlConnectionConfig): Promise<Connection> {
  const options = {
    host: config.host,
    port: config.port,
    database: config.database || undefined,
    user: config.user || undefined,
    password: config.password,
    connectTimeout: CONNECTION_TIMEOUT_MS,
    dateStrings: true,
    supportBigNumbers: true,
    multipleStatements: false,
  }
  try {
    return await mysql.createConnection({...options, ssl: {rejectUnauthorized: false}})
  } catch (error) {
    if (config.ssl || (error as {code?: string}).code !== 'HANDSHAKE_NO_SSL_SUPPORT') throw error
    return mysql.createConnection(options)
  }
}

async function connect(config: MysqlConnectionConfig): Promise<Connection> {
  const connection = await open(config)
  try {
    // Timestamps are shown and edited in UTC, like Postgres, so TIMESTAMP columns are read and written in UTC.
    await connection.query(`SET time_zone = '+00:00'`)
    return connection
  } catch (error) {
    connection.destroy()
    throw error
  }
}

async function withConnection<T>(config: MysqlConnectionConfig, fn: (connection: Connection) => Promise<T>, signal?: AbortSignal): Promise<T> {
  let connection: Connection
  try {
    connection = await connect(config)
  } catch (error) {
    throw describeError(error)
  }
  const abort = (): void => connection.destroy()
  signal?.addEventListener('abort', abort)
  try {
    if (signal?.aborted) throw new Error('Canceled')
    return await fn(connection)
  } catch (error) {
    throw signal?.aborted ? new Error('Canceled') : describeError(error)
  } finally {
    signal?.removeEventListener('abort', abort)
    await connection.end().catch((error) => {
      reportError('Failed to close the MySQL connection', error)
      connection.destroy()
    })
  }
}

function describeError(error: unknown): Error {
  if (!(error instanceof Error)) return new Error(String(error))
  if (error instanceof AggregateError && error.errors.length > 0) return describeError(error.errors[0])
  if ((error as Error & {code?: string}).code === 'ER_PARSE_ERROR' && /;\s*\S/.test(error.message)) {
    return new Error(`${error.message}\n\nRun one statement at a time.`)
  }
  return error
}

// MySQL's "database" is a schema. A connection with a database lists only its tables; one without lists every schema it can see.
export async function loadTables({connection}: {connection: MysqlConnectionConfig}): Promise<DatabaseTableInfo[]> {
  return withConnection(connection, async (client) => {
    const scope = connection.database ? 'c.TABLE_SCHEMA = ?' : `c.TABLE_SCHEMA NOT IN (${SYSTEM_SCHEMAS.map(() => '?').join(', ')})`
    const [rows] = await client.query<mysql.RowDataPacket[]>(`
      SELECT c.TABLE_SCHEMA AS table_schema, c.TABLE_NAME AS table_name, t.TABLE_TYPE AS table_type, c.COLUMN_NAME AS column_name, c.DATA_TYPE AS data_type
      FROM information_schema.COLUMNS c
      JOIN information_schema.TABLES t ON t.TABLE_SCHEMA = c.TABLE_SCHEMA AND t.TABLE_NAME = c.TABLE_NAME
      WHERE ${scope}
      ORDER BY c.TABLE_SCHEMA, c.TABLE_NAME, c.ORDINAL_POSITION
    `, connection.database ? [connection.database] : SYSTEM_SCHEMAS)

    const tables = new Map<string, DatabaseTableInfo>()
    for (const row of rows) {
      const key = `${row.table_schema}.${row.table_name}`
      let table = tables.get(key)
      if (!table) {
        table = {schema: row.table_schema, name: row.table_name, kind: row.table_type === 'VIEW' ? 'view' : 'table', columns: []}
        tables.set(key, table)
      }
      table.columns.push({name: row.column_name, tpe: toColumnTypeFromName(String(row.data_type).toLowerCase())})
    }
    return [...tables.values()]
  })
}

function parseNaiveUtc(value: string, suffix: string): Date | string {
  const date = new Date(`${value.replace(' ', 'T')}${suffix}`)
  return Number.isNaN(date.getTime()) ? value : date
}

function toDisplayValue(value: unknown, tpe: ColumnType): QueryRow['values'][number] {
  if (value === null || value === undefined) return value as unknown as string
  if (tpe === 'timestamp' && typeof value === 'string') return parseNaiveUtc(value, value.length === 10 ? 'T00:00:00Z' : 'Z')
  if (typeof value === 'string' || typeof value === 'number' || value instanceof Date) return value
  if (typeof value === 'boolean' || typeof value === 'bigint') return String(value)
  if (Buffer.isBuffer(value)) return `\\x${value.toString('hex')}`
  return JSON.stringify(value)
}

// Downloads read rows as text in the Postgres format, which MySQL's date strings already match. A zero date has no
// equivalent, so it becomes NULL.
function toStreamText(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'string') return /^0000-00-00/.test(value) ? null : value
  if (typeof value === 'number' || typeof value === 'bigint') return String(value)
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
  return `\`${name.replaceAll('`', '``')}\``
}

function tableName(table: TableRef): string {
  return `${quoteIdentifier(table.schema)}.${quoteIdentifier(table.name)}`
}

type Value = string | number | null | Buffer
type Page = {limit: number, offset: number}
type Statement = {text: string, values: Value[]}

function buildWhereClause(filters: Filter[], alias: string, values: Value[]): string {
  const conditions = filters.map((filter) => {
    const column = `${alias}.${quoteIdentifier(filter.name)}`
    if (filter.op === 'is_null' || filter.op === 'is_not_null') return `${column} ${FILTER_OPERATORS[filter.op]}`
    values.push(filter.value ?? '')
    return `${column} ${FILTER_OPERATORS[filter.op]} ?`
  })
  return conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : ''
}

function buildOrderByClause(sorts: Sort[], alias: string): string {
  if (sorts.length === 0) return ''
  return ` ORDER BY ${sorts.map((sort) => `${alias}.${quoteIdentifier(sort.name)} ${sort.direction === 'asc' ? 'ASC' : 'DESC'}`).join(', ')}`
}

function buildLimitClause(page: Page | null, values: Value[]): string {
  if (page === null) return ''
  values.push(page.limit, page.offset)
  return ' LIMIT ? OFFSET ?'
}

function stripTrailingSemicolon(sql: string): string {
  return sql.trim().replace(/;(\s|--[^\n]*|#[^\n]*)*$/, '')
}

function buildStatement(sql: string, filters: Filter[], sorts: Sort[], page: Page | null = null): Statement {
  if (filters.length === 0 && sorts.length === 0 && page === null) return {text: sql.trim().replace(/;+$/, ''), values: []}
  const values: Value[] = []
  const where = buildWhereClause(filters, 'q', values)
  const orderBy = buildOrderByClause(sorts, 'q')
  const limit = buildLimitClause(page, values)
  // The newlines keep a trailing line comment in the user's SQL from swallowing the closing parenthesis.
  return {text: `SELECT * FROM (\n${stripTrailingSemicolon(sql)}\n) AS q${where}${orderBy}${limit}`, values}
}

function buildCountStatement(sql: string, filters: Filter[], select = 'count(*)'): Statement {
  const values: Value[] = []
  const where = buildWhereClause(filters, 'q', values)
  return {text: `SELECT ${select} FROM (\n${stripTrailingSemicolon(sql)}\n) AS q${where}`, values}
}

function buildTableCountStatement(table: TableRef, filters: Filter[], select = 'count(*)'): Statement {
  const values: Value[] = []
  const where = buildWhereClause(filters, 't', values)
  return {text: `SELECT ${select} FROM ${tableName(table)} AS t${where}`, values}
}

// MySQL returns rows in no particular order without ORDER BY, so table views end the order with the key columns, or every
// column when there's no key, to keep pages fetched with OFFSET from overlapping or skipping rows.
// With selectKeys, the key columns are selected again after the table's own columns to identify the row for edits.
function buildTableStatement(table: TableRef, keyColumns: string[], allColumns: string[], filters: Filter[], sorts: Sort[], page: Page | null = null, selectKeys = true): Statement {
  const values: Value[] = []
  const keys = selectKeys ? keyColumns.map((column) => `, t.${quoteIdentifier(column)}`).join('') : ''
  const where = buildWhereClause(filters, 't', values)
  const tiebreak = keyColumns.length > 0 ? keyColumns : allColumns
  const orderBy = buildOrderByClause([...sorts, ...tiebreak.filter((column) => !sorts.some((sort) => sort.name === column)).map((name): Sort => ({name, direction: 'asc'}))], 't')
  const limit = buildLimitClause(page, values)
  return {text: `SELECT t.*${keys} FROM ${tableName(table)} AS t${where}${orderBy}${limit}`, values}
}

// A unique index identifies a row only when none of its columns can be NULL. Functional indexes have no column name and
// are skipped. The primary key wins; otherwise the narrowest unique index does.
async function findKeyColumns(client: Connection, table: TableRef): Promise<string[] | null> {
  const [rows] = await client.query<mysql.RowDataPacket[]>(`
    SELECT s.INDEX_NAME AS index_name, s.COLUMN_NAME AS column_name, c.IS_NULLABLE AS nullable
    FROM information_schema.STATISTICS s
    LEFT JOIN information_schema.COLUMNS c ON c.TABLE_SCHEMA = s.TABLE_SCHEMA AND c.TABLE_NAME = s.TABLE_NAME AND c.COLUMN_NAME = s.COLUMN_NAME
    WHERE s.TABLE_SCHEMA = ? AND s.TABLE_NAME = ? AND s.NON_UNIQUE = 0
    ORDER BY s.INDEX_NAME, s.SEQ_IN_INDEX
  `, [table.schema, table.name])

  const indexes = new Map<string, {columns: string[], usable: boolean}>()
  for (const row of rows) {
    const index = indexes.get(row.index_name) ?? {columns: [], usable: true}
    if (row.column_name === null || row.nullable !== 'NO') index.usable = false
    index.columns.push(row.column_name)
    indexes.set(row.index_name, index)
  }
  const usable = [...indexes.entries()].filter(([, index]) => index.usable)
  usable.sort(([a, x], [b, y]) => Number(b === 'PRIMARY') - Number(a === 'PRIMARY') || x.columns.length - y.columns.length || a.localeCompare(b))
  return usable[0]?.[1].columns ?? null
}

type ColumnInfo = Pick<QueryColumn, 'nullable' | 'defaultValue' | 'generated'>

// MariaDB reports a column without a default as the text NULL rather than a NULL value.
function mariadbNull(value: string | null): string | null {
  return value === 'NULL' ? null : value
}

async function loadColumns(client: Connection, table: TableRef): Promise<Map<string, ColumnInfo>> {
  const [rows] = await client.query<mysql.RowDataPacket[]>(`
    SELECT COLUMN_NAME AS name, IS_NULLABLE AS nullable, COLUMN_DEFAULT AS column_default, EXTRA AS extra, GENERATION_EXPRESSION AS expression
    FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
    ORDER BY ORDINAL_POSITION
  `, [table.schema, table.name])
  return new Map(rows.map((row) => {
    const extra = String(row.extra ?? '').toUpperCase()
    const generated = /\b(VIRTUAL|STORED) GENERATED\b/.exec(extra)?.[1]
    return [row.name, {
      nullable: row.nullable === 'YES',
      defaultValue: generated ? `GENERATED ALWAYS AS (${row.expression}) ${generated}` : extra.includes('AUTO_INCREMENT') ? 'AUTO_INCREMENT' : mariadbNull(row.column_default),
      generated: generated !== undefined,
    }]
  }))
}

async function countRows(client: Connection, statement: Statement): Promise<number | null> {
  try {
    const [rows] = await client.query<mysql.RowDataPacket[]>({sql: statement.text, values: statement.values, rowsAsArray: true})
    return Number(rows[0][0])
  } catch (error) {
    reportError('Unable to count the rows', error)
    return null
  }
}

// Reading stops after maxRows, so a large result isn't transferred in full. The connection can't run another statement
// until the result is drained, so it's closed instead, and the caller counts on a new connection.
async function readRows(client: Connection, statement: Statement, maxRows: number): Promise<{rows: unknown[][], fields: FieldPacket[], complete: boolean}> {
  return new Promise((resolve, reject) => {
    const rows: unknown[][] = []
    let fields: FieldPacket[] = []
    let done = false
    const query = core(client).query({sql: statement.text, values: statement.values, rowsAsArray: true})
    query.on('fields', (received: FieldPacket[]) => {
      fields = received
    })
    query.on('result', (row: unknown) => {
      if (done || !Array.isArray(row)) return
      rows.push(row)
      if (rows.length > maxRows) {
        done = true
        client.destroy()
        resolve({rows, fields, complete: false})
      }
    })
    query.on('error', (error: Error) => {
      if (!done) reject(error)
      done = true
    })
    query.on('end', () => {
      if (!done) resolve({rows, fields, complete: true})
      done = true
    })
  })
}

function toQueryRow(row: unknown[], types: ColumnType[], keyColumns: string[] | null): QueryRow {
  return {
    rowId: keyColumns === null ? null : Object.fromEntries(keyColumns.map((column, index) => [column, toRowIdValue(row[types.length + index])])),
    values: row.slice(0, types.length).map((value, index) => toDisplayValue(value, types[index])),
  }
}

function toRowIdValue(value: unknown): unknown {
  return Buffer.isBuffer(value) ? {hex: value.toString('hex')} : value
}

// The row id crosses IPC to the renderer and back, so a binary key is kept as hex and turned back into bytes here.
function fromRowIdValue(value: unknown): Value {
  if (value !== null && typeof value === 'object' && 'hex' in value) return Buffer.from(String(value.hex), 'hex')
  return value as Value
}

async function execute(
  connection: MysqlConnectionConfig,
  prepare: (client: Connection) => Promise<{statement: Statement, countStatement: Statement | null, keyColumns: string[] | null, columnInfo?: Map<string, ColumnInfo>}>,
  maxRows: number,
  offset: number,
  readOnly: boolean,
): Promise<DatabaseQueryResult> {
  const {rows: rawRows, fields: allFields, complete, countStatement, keyColumns, columnInfo} = await withConnection(connection, async (client) => {
    if (readOnly) await client.query('SET SESSION TRANSACTION READ ONLY')
    const prepared = await prepare(client)
    return {...prepared, ...await readRows(client, prepared.statement, maxRows)}
  })
  const hasMore = !complete
  const count = complete
    ? offset + rawRows.length
    : countStatement !== null && allFields.length > 0
      ? await withConnection(connection, async (client) => {
        await client.query('SET SESSION TRANSACTION READ ONLY')
        return countRows(client, countStatement)
      })
      : null

  const fields = allFields.slice(0, allFields.length - (keyColumns?.length ?? 0))
  const types = fields.map(fieldType)
  const rows = rawRows.slice(0, maxRows).map((row) => toQueryRow(row, types, keyColumns))
  const columns: QueryColumn[] = fields.map((field, colIndex) => ({
    name: field.name,
    tpe: types[colIndex],
    maxCharWidthCount: types[colIndex] === 'timestamp'
      ? TIMESTAMP_CHAR_WIDTH
      : rows.reduce((max, row) => Math.max(max, charWidth(row.values[colIndex])), 0),
    ...columnInfo?.get(field.name),
  }))
  return {columns, rows, hasMore, count, keyColumns}
}

function pageAt(offset: number): {page: Page, maxRows: number} {
  const start = Math.max(0, Math.floor(offset))
  const maxRows = start === 0 ? MAX_ROW_INITIAL_LOAD : MAX_ROW_LOAD_MORE
  return {page: {limit: maxRows + 1, offset: start}, maxRows}
}

// A read-only session also blocks DDL, which a read-only transaction wouldn't: MySQL commits implicitly before DDL.
export async function runQuery({connection, sql, filters = [], sorts = [], offset = 0, readOnly = true}: {
  connection: MysqlConnectionConfig
  sql: string
  filters?: Filter[]
  sorts?: Sort[]
  offset?: number
  readOnly?: boolean
}): Promise<DatabaseQueryResult> {
  const {page, maxRows} = pageAt(offset)
  return execute(connection, async () => ({
    statement: buildStatement(sql, filters, sorts, page.offset === 0 ? null : page),
    countStatement: page.offset === 0 ? buildCountStatement(sql, filters) : null,
    keyColumns: null,
  }), maxRows, page.offset, readOnly)
}

export async function viewTable({connection, table, filters = [], sorts = [], offset = 0}: {
  connection: MysqlConnectionConfig
  table: TableRef
  filters?: Filter[]
  sorts?: Sort[]
  offset?: number
}): Promise<DatabaseQueryResult> {
  const {page, maxRows} = pageAt(offset)
  return execute(connection, async (client) => {
    const keyColumns = await findKeyColumns(client, table)
    const columnInfo = await loadColumns(client, table)
    return {
      statement: buildTableStatement(table, keyColumns ?? [], [...columnInfo.keys()], filters, sorts, page),
      countStatement: page.offset === 0 ? buildTableCountStatement(table, filters) : null,
      keyColumns,
      columnInfo: page.offset === 0 ? columnInfo : undefined,
    }
  }, maxRows, page.offset, true)
}

async function selectRow(client: Connection, table: TableRef, keyColumns: string[], keyValues: Value[]): Promise<QueryRow | null> {
  const where = keyColumns.map((key) => `t.${quoteIdentifier(key)} = ?`).join(' AND ')
  const keys = keyColumns.map((key) => `, t.${quoteIdentifier(key)}`).join('')
  const [rows, fields] = await client.query<mysql.RowDataPacket[]>({sql: `SELECT t.*${keys} FROM ${tableName(table)} AS t WHERE ${where}`, values: keyValues, rowsAsArray: true})
  if (rows.length !== 1) return null
  const types = fields.slice(0, fields.length - keyColumns.length).map(fieldType)
  return toQueryRow(rows[0] as unknown[], types, keyColumns)
}

async function inTransaction<T>(client: Connection, fn: () => Promise<T>): Promise<T> {
  await client.query('START TRANSACTION')
  try {
    const result = await fn()
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK').catch((rollbackError) => reportError('Failed to roll back', rollbackError))
    throw error
  }
}

function checkAffected(affected: number, verb: string): void {
  if (affected === 1) return
  throw new Error(affected === 0
    ? 'The row no longer exists. It may have been changed or deleted since it was loaded.'
    : `The ${verb} matched ${affected} rows instead of one, so it was rolled back.`)
}

export async function updateCell({connection, table, column, rowId, value}: {
  connection: MysqlConnectionConfig
  table: TableRef
  column: string
  rowId: QueryRowId
  value: string | null
}): Promise<QueryRow> {
  const keyColumns = Object.keys(rowId)
  if (keyColumns.length === 0) throw new Error('This row can\'t be edited because its table has no primary key or unique index.')

  const keyValues = keyColumns.map((key) => fromRowIdValue(rowId[key]))
  const where = keyColumns.map((key) => `${quoteIdentifier(key)} = ?`).join(' AND ')
  return withConnection(connection, (client) => inTransaction(client, async () => {
    const [result] = await client.query<ResultSetHeader>(`UPDATE ${tableName(table)} SET ${quoteIdentifier(column)} = ? WHERE ${where}`, [value, ...keyValues])
    checkAffected(result.affectedRows, 'update')
    const updatedKeys = keyColumns.map((key, index) => (key === column ? value : keyValues[index]))
    const row = await selectRow(client, table, keyColumns, updatedKeys)
    if (row === null) throw new Error('The row couldn\'t be read back after the update, so it was rolled back.')
    return row
  }))
}

export async function insertRow({connection, table, values}: {
  connection: MysqlConnectionConfig
  table: TableRef
  values: InsertValues
}): Promise<QueryRow> {
  const {columns, expressions, params} = buildInsertValues(values, 'CURRENT_TIMESTAMP(6)', () => '?')
  const insert = columns.length === 0
    ? `INSERT INTO ${tableName(table)} () VALUES ()`
    : `INSERT INTO ${tableName(table)} (${columns.map(quoteIdentifier).join(', ')}) VALUES (${expressions.join(', ')})`

  return withConnection(connection, (client) => inTransaction(client, async () => {
    const keyColumns = await findKeyColumns(client, table)
    const columnInfo = await loadColumns(client, table)
    const [result] = await client.query<ResultSetHeader>(insert, params)
    if (keyColumns === null) return emptyRow(client, table)

    // MySQL has no RETURNING, so the new row is read back by its key: the values given, or the AUTO_INCREMENT id.
    const keyValues: Value[] = []
    for (const key of keyColumns) {
      const given = values[key]
      if (typeof given === 'string') {
        keyValues.push(given)
      } else if (given === undefined && columnInfo.get(key)?.defaultValue === 'AUTO_INCREMENT' && result.insertId > 0) {
        keyValues.push(result.insertId)
      } else {
        return emptyRow(client, table)
      }
    }
    return await selectRow(client, table, keyColumns, keyValues) ?? emptyRow(client, table)
  }))
}

// When the new row can't be found by its key, it's shown with NULLs and can't be edited until the table is reloaded.
async function emptyRow(client: Connection, table: TableRef): Promise<QueryRow> {
  const [, fields] = await client.query({sql: `SELECT * FROM ${tableName(table)} LIMIT 0`, rowsAsArray: true})
  return {rowId: null, values: fields.map(() => null as unknown as string)}
}

export async function deleteRow({connection, table, rowId}: {
  connection: MysqlConnectionConfig
  table: TableRef
  rowId: QueryRowId
}): Promise<null> {
  const keyColumns = Object.keys(rowId)
  if (keyColumns.length === 0) throw new Error('This row can\'t be deleted because its table has no primary key or unique index.')

  const where = keyColumns.map((key) => `${quoteIdentifier(key)} = ?`).join(' AND ')
  return withConnection(connection, (client) => inTransaction(client, async () => {
    const [result] = await client.query<ResultSetHeader>(`DELETE FROM ${tableName(table)} WHERE ${where}`, keyColumns.map((key) => fromRowIdValue(rowId[key])))
    checkAffected(result.affectedRows, 'delete')
    return null
  }))
}

export async function streamRows({connection, source, filters, sorts, page = null, signal, onColumns, onRows}: {
  connection: MysqlConnectionConfig
  source: DatabaseSource
  filters: Filter[]
  sorts: Sort[]
  page?: Page | null
  signal: AbortSignal
  onColumns: (columns: StreamColumn[]) => Promise<void>
  onRows: (rows: (string | null)[][]) => Promise<void>
}): Promise<void> {
  await withConnection(connection, async (client) => {
    await client.query('SET SESSION TRANSACTION READ ONLY')
    await client.query('START TRANSACTION WITH CONSISTENT SNAPSHOT')
    const statement = source.kind === 'table'
      ? buildTableStatement(source.table, await findKeyColumns(client, source.table) ?? [], [...(await loadColumns(client, source.table)).keys()], filters, sorts, page, false)
      : buildStatement(source.sql, filters, sorts, page)
    const query = core(client).query({sql: statement.text, values: statement.values, rowsAsArray: true})
    let columnsSent = false
    const sendColumns = async (fields: FieldPacket[]): Promise<void> => {
      if (columnsSent) return
      columnsSent = true
      await onColumns(fields.map((field) => ({name: field.name, tpe: fieldType(field)})))
    }
    let fields: FieldPacket[] = []
    query.on('fields', (received: FieldPacket[]) => {
      fields = received
    })
    let batch: (string | null)[][] = []
    for await (const row of query.stream({highWaterMark: STREAM_BATCH_SIZE})) {
      if (signal.aborted) throw new Error('Canceled')
      await sendColumns(fields)
      batch.push((row as unknown[]).map(toStreamText))
      if (batch.length >= STREAM_BATCH_SIZE) {
        await onRows(batch)
        batch = []
      }
    }
    if (signal.aborted) throw new Error('Canceled')
    await sendColumns(fields)
    if (batch.length > 0) await onRows(batch)
    await client.query('COMMIT')
  }, signal)
}

export async function aggregateColumns({connection, source, filters, columns, signal}: {
  connection: MysqlConnectionConfig
  source: DatabaseSource
  filters: Filter[]
  columns: StatsColumn[]
  signal: AbortSignal
}): Promise<ColumnStats[]> {
  const select = columns
    .map(({name}) => ['SUM', 'MIN', 'MAX'].map((fn) => `CAST(${fn}(${quoteIdentifier(name)}) AS CHAR)`).join(', '))
    .join(', ')
  const statement = source.kind === 'table'
    ? buildTableCountStatement(source.table, filters, select)
    : buildCountStatement(source.sql, filters, select)
  return withConnection(connection, async (client) => {
    await client.query('SET SESSION TRANSACTION READ ONLY')
    const [rows] = await client.query<mysql.RowDataPacket[]>({sql: statement.text, values: statement.values, rowsAsArray: true})
    return toColumnStats(rows[0] as unknown as unknown[], columns)
  }, signal)
}

function mysqlBucket(column: string, bucket: PivotBucket): string {
  switch (bucket) {
    case 'day': return `DATE_FORMAT(${column}, '%Y-%m-%d')`
    case 'week': return `DATE_FORMAT(DATE_SUB(${column}, INTERVAL WEEKDAY(${column}) DAY), '%Y-%m-%d')`
    case 'month': return `DATE_FORMAT(${column}, '%Y-%m-01')`
    case 'quarter': return `CONCAT(YEAR(${column}), '-', LPAD((QUARTER(${column}) - 1) * 3 + 1, 2, '0'), '-01')`
    case 'year': return `DATE_FORMAT(${column}, '%Y-01-01')`
  }
}

const PIVOT_DIALECT: PivotDialect = {
  quote: quoteIdentifier,
  bucket: mysqlBucket,
  timestampText: (column) => `CAST(${column} AS CHAR)`,
}

export async function pivotGroups({connection, source, filters, query, signal}: {
  connection: MysqlConnectionConfig
  source: DatabaseSource
  filters: Filter[]
  query: PivotQuery
  signal: AbortSignal
}): Promise<PivotGroups> {
  const {select, groupBy, orderBy} = buildPivotSql(query, PIVOT_DIALECT)
  const statement = source.kind === 'table'
    ? buildTableCountStatement(source.table, filters, select)
    : buildCountStatement(source.sql, filters, select)
  return withConnection(connection, async (client) => {
    await client.query('SET SESSION TRANSACTION READ ONLY')
    const [rows] = await client.query<mysql.RowDataPacket[]>({sql: `${statement.text}${groupBy}${orderBy} LIMIT ${query.limit + 1}`, values: statement.values, rowsAsArray: true})
    return toPivotGroups(rows as unknown as unknown[][], query)
  }, signal)
}
