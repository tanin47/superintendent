import sql from 'mssql'
import {reportError} from './errorReporting'
import {buildInsertValues} from '../common/insert'
import {ONE_QUERY_AT_A_TIME} from '../common/queryErrorHints'
import {toColumnStats} from '../common/columnStats'
import {buildPivotSql, toPivotGroups, type PivotBucket, type PivotDialect, type PivotGroups, type PivotMeasure, type PivotQuery} from '../common/pivot'
import type {ColumnStats, ColumnType, DatabaseQueryResult, DatabaseSource, DatabaseTableInfo, Filter, FilterOp, InsertValues, QueryColumn, QueryRow, QueryRowId, Sort, SqlServerConnectionConfig, StatsColumn, TableRef} from '../common/types'
import type {StreamColumn} from './postgres'

const MAX_ROW_INITIAL_LOAD = 1000
const MAX_ROW_LOAD_MORE = 10000
const CONNECTION_TIMEOUT_MS = 10_000
const TIMESTAMP_CHAR_WIDTH = 25
const STREAM_BATCH_SIZE = 5000
const ORDER_BY_IN_SUBQUERY = 1033
const SHOWPLAN_DENIED = 262
const READ_ONLY_STATEMENTS = ['SELECT', 'SELECT WITHOUT QUERY']
const TEMPORAL_TYPES = ['date', 'datetime', 'datetime2', 'smalldatetime', 'datetimeoffset', 'time']
const BINARY_TYPES = ['binary', 'varbinary', 'image', 'timestamp']
const UNORDERABLE_TYPES = ['text', 'ntext', 'image', 'xml', 'geography', 'geometry']

type Parent = sql.ConnectionPool | sql.Transaction
type Column = {name: string, declaration: string}

function toColumnType(declaration: string): ColumnType {
  if (['tinyint', 'smallint', 'int', 'bigint'].includes(declaration)) return 'bigint'
  if (['float', 'real', 'decimal', 'numeric', 'money', 'smallmoney'].includes(declaration)) return 'double'
  if (['date', 'datetime', 'datetime2', 'smalldatetime', 'datetimeoffset'].includes(declaration)) return 'timestamp'
  if (declaration === 'bit') return 'boolean'
  return 'varchar'
}

function toColumns(metadata: sql.IColumnMetadata | sql.IColumn[]): Column[] {
  const columns = Array.isArray(metadata) ? metadata : Object.values(metadata).sort((a, b) => a.index - b.index)
  return columns.map((column) => ({name: column.name, declaration: String((column.type as {declaration?: string} | undefined)?.declaration ?? '')}))
}

// FOR XML and FOR JSON results arrive as one object row even in array row mode.
function toArrayRow(row: unknown): unknown[] {
  return Array.isArray(row) ? row : Object.values(row as Record<string, unknown>)
}

// A host like "server\SQLEXPRESS" names an instance, which the SQL Server Browser resolves to its port.
function poolConfig(config: SqlServerConnectionConfig): sql.config {
  const [server, instanceName] = config.host.split('\\', 2)
  return {
    server,
    port: config.port,
    database: config.database || undefined,
    user: config.user || undefined,
    password: config.password,
    connectionTimeout: CONNECTION_TIMEOUT_MS,
    requestTimeout: 0,
    pool: {min: 0, max: 1},
    options: {
      encrypt: config.encrypt,
      trustServerCertificate: true,
      useUTC: true,
      instanceName: instanceName || undefined,
    },
  }
}

async function withPool<T>(config: SqlServerConnectionConfig, fn: (pool: sql.ConnectionPool) => Promise<T>, signal?: AbortSignal): Promise<T> {
  const pool = new sql.ConnectionPool(poolConfig(config))
  pool.on('error', () => undefined)
  try {
    await pool.connect()
  } catch (error) {
    throw describeError(error)
  }
  const abort = (): void => void pool.close().catch((error) => reportError('Failed to close the SQL Server connection', error))
  signal?.addEventListener('abort', abort)
  try {
    if (signal?.aborted) throw new Error('Canceled')
    return await fn(pool)
  } catch (error) {
    throw signal?.aborted ? new Error('Canceled') : describeError(error)
  } finally {
    signal?.removeEventListener('abort', abort)
    await pool.close().catch((error) => reportError('Failed to close the SQL Server connection', error))
  }
}

async function inTransaction<T>(pool: sql.ConnectionPool, fn: (transaction: sql.Transaction) => Promise<T>, commit = true): Promise<T> {
  const transaction = new sql.Transaction(pool)
  await transaction.begin()
  try {
    const result = await fn(transaction)
    if (commit) await transaction.commit()
    else await transaction.rollback()
    return result
  } catch (error) {
    await transaction.rollback().catch((rollbackError) => reportError('Failed to roll back', rollbackError))
    throw error
  }
}

function errorNumber(error: unknown): number | undefined {
  return (error as {number?: number} | null)?.number
}

function describeError(error: unknown): Error {
  if (!(error instanceof Error)) return new Error(String(error))
  if (error instanceof AggregateError && error.errors.length > 0) return describeError(error.errors[0])
  const original = (error as {originalError?: unknown}).originalError
  if (error.message === '' && original instanceof Error) return describeError(original)
  return error
}

function quoteIdentifier(name: string): string {
  return `[${name.replaceAll(']', ']]')}]`
}

function tableName(table: TableRef): string {
  return `${quoteIdentifier(table.schema)}.${quoteIdentifier(table.name)}`
}

type Value = string | number | boolean | null | Buffer | Date
type Page = {limit: number, offset: number}
type Statement = {text: string, values: Value[]}

function request(parent: Parent, values: Value[] = []): sql.Request {
  const req = new sql.Request(parent as sql.ConnectionPool)
  values.forEach((value, index) => req.input(`p${index + 1}`, value))
  return req
}

async function queryRows<T = Record<string, unknown>>(parent: Parent, text: string, values: Value[] = []): Promise<T[]> {
  const result = await request(parent, values).query(text)
  return (result.recordset ?? []) as T[]
}

export async function loadTables({connection}: {connection: SqlServerConnectionConfig}): Promise<DatabaseTableInfo[]> {
  return withPool(connection, async (pool) => {
    const rows = await queryRows<{table_schema: string, table_name: string, table_type: string, column_name: string, data_type: string}>(pool, `
      SELECT c.TABLE_SCHEMA AS table_schema, c.TABLE_NAME AS table_name, t.TABLE_TYPE AS table_type, c.COLUMN_NAME AS column_name, c.DATA_TYPE AS data_type
      FROM INFORMATION_SCHEMA.COLUMNS c
      JOIN INFORMATION_SCHEMA.TABLES t ON t.TABLE_SCHEMA = c.TABLE_SCHEMA AND t.TABLE_NAME = c.TABLE_NAME
      ORDER BY c.TABLE_SCHEMA, c.TABLE_NAME, c.ORDINAL_POSITION
    `)
    const tables = new Map<string, DatabaseTableInfo>()
    for (const row of rows) {
      const key = `${row.table_schema}.${row.table_name}`
      let table = tables.get(key)
      if (!table) {
        table = {schema: row.table_schema, name: row.table_name, kind: row.table_type === 'VIEW' ? 'view' : 'table', columns: []}
        tables.set(key, table)
      }
      table.columns.push({name: row.column_name, tpe: toColumnType(String(row.data_type).toLowerCase())})
    }
    return [...tables.values()]
  })
}

function pad(value: number, length = 2): string {
  return String(value).padStart(length, '0')
}

function formatTime(value: Date): string {
  return `${pad(value.getUTCHours())}:${pad(value.getUTCMinutes())}:${pad(value.getUTCSeconds())}.${pad(value.getUTCMilliseconds(), 3)}`
}

function formatTimestamp(value: Date, declaration: string): string {
  const date = `${pad(value.getUTCFullYear(), 4)}-${pad(value.getUTCMonth() + 1)}-${pad(value.getUTCDate())}`
  return declaration === 'date' ? date : `${date} ${formatTime(value)}`
}

function toDisplayValue(value: unknown, column: Column): QueryRow['values'][number] {
  if (value === null || value === undefined) return value as unknown as string
  if (value instanceof Date) return column.declaration === 'time' ? formatTime(value) : value
  if (column.declaration === 'bigint' && typeof value === 'string') return Number.isSafeInteger(Number(value)) ? Number(value) : value
  if (typeof value === 'string' || typeof value === 'number') return value
  if (typeof value === 'boolean' || typeof value === 'bigint') return String(value)
  if (Buffer.isBuffer(value)) return `\\x${value.toString('hex')}`
  return JSON.stringify(value)
}

// Downloads, exports, and copies read rows as text in the Postgres format, so bits become t or f and timestamps are
// written in UTC without the ISO T and Z.
function toStreamText(value: unknown, column: Column): string | null {
  if (value === null || value === undefined) return null
  if (value instanceof Date) return column.declaration === 'time' ? formatTime(value) : formatTimestamp(value, column.declaration)
  if (typeof value === 'boolean') return value ? 't' : 'f'
  if (typeof value === 'string') return value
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

function placeholder(values: Value[], value: Value): string {
  values.push(value)
  return `@p${values.length}`
}

function buildWhereClause(filters: Filter[], alias: string, values: Value[]): string {
  const conditions = filters.map((filter) => {
    const column = `${alias}.${quoteIdentifier(filter.name)}`
    if (filter.op === 'is_null' || filter.op === 'is_not_null') return `${column} ${FILTER_OPERATORS[filter.op]}`
    return `${column} ${FILTER_OPERATORS[filter.op]} ${placeholder(values, filter.value ?? '')}`
  })
  return conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : ''
}

function buildOrderByClause(sorts: Sort[], alias: string): string {
  if (sorts.length === 0) return ''
  return ` ORDER BY ${sorts.map((sort) => `${alias}.${quoteIdentifier(sort.name)} ${sort.direction === 'asc' ? 'ASC' : 'DESC'}`).join(', ')}`
}

function stripTrailingSemicolon(text: string): string {
  return text.trim().replace(/;(\s|--[^\n]*)*$/, '')
}

// SQL Server rejects ORDER BY in a subquery unless it also has TOP or OFFSET, so a query that ends with ORDER BY is
// retried with OFFSET 0 ROWS, which keeps every row.
function subquery(text: string, ordered: boolean): string {
  return `(\n${stripTrailingSemicolon(text)}${ordered ? '\nOFFSET 0 ROWS' : ''}\n) AS q`
}

function buildStatement(text: string, filters: Filter[], sorts: Sort[], ordered: boolean): Statement {
  if (filters.length === 0 && sorts.length === 0) return {text: text.trim(), values: []}
  const values: Value[] = []
  const where = buildWhereClause(filters, 'q', values)
  return {text: `SELECT * FROM ${subquery(text, ordered)}${where}${buildOrderByClause(sorts, 'q')}`, values}
}

function buildCountStatement(text: string, filters: Filter[], ordered: boolean, select = 'count_big(*)'): Statement {
  const values: Value[] = []
  const where = buildWhereClause(filters, 'q', values)
  return {text: `SELECT ${select} FROM ${subquery(text, ordered)}${where}`, values}
}

async function withOrderedRetry<T>(run: (ordered: boolean) => Promise<T>): Promise<T> {
  try {
    return await run(false)
  } catch (error) {
    if (errorNumber(error) !== ORDER_BY_IN_SUBQUERY) throw error
    return run(true)
  }
}

type ColumnInfo = Pick<QueryColumn, 'nullable' | 'defaultValue' | 'generated'> & {dataType: string}

async function loadColumns(parent: Parent, table: TableRef): Promise<Map<string, ColumnInfo>> {
  const rows = await queryRows<{name: string, nullable: boolean, identity: boolean, computed: string | null, persisted: boolean | null, column_default: string | null, data_type: string | null}>(parent, `
    SELECT c.name, c.is_nullable AS nullable, c.is_identity AS [identity], cc.definition AS computed, cc.is_persisted AS persisted,
      dc.definition AS column_default, TYPE_NAME(c.system_type_id) AS data_type
    FROM sys.columns c
    LEFT JOIN sys.computed_columns cc ON cc.object_id = c.object_id AND cc.column_id = c.column_id
    LEFT JOIN sys.default_constraints dc ON dc.object_id = c.default_object_id
    WHERE c.object_id = OBJECT_ID(@p1)
    ORDER BY c.column_id
  `, [tableName(table)])
  return new Map(rows.map((row) => {
    const dataType = String(row.data_type ?? '').toLowerCase()
    const rowversion = dataType === 'timestamp'
    return [row.name, {
      nullable: row.nullable,
      defaultValue: row.computed !== null ? `AS ${row.computed}${row.persisted ? ' PERSISTED' : ''}` : row.identity ? 'IDENTITY' : rowversion ? 'ROWVERSION' : row.column_default,
      generated: row.computed !== null || row.identity || rowversion,
      dataType,
    }]
  }))
}

// A unique index identifies a row only when none of its columns can be NULL, and a filtered one covers only some rows.
// The primary key wins; otherwise the narrowest unique index does.
async function findKeyColumns(parent: Parent, table: TableRef): Promise<string[] | null> {
  const rows = await queryRows<{index_name: string, is_primary: boolean, column_name: string, nullable: boolean}>(parent, `
    SELECT i.name AS index_name, i.is_primary_key AS is_primary, c.name AS column_name, c.is_nullable AS nullable
    FROM sys.indexes i
    JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id AND ic.is_included_column = 0
    JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
    WHERE i.object_id = OBJECT_ID(@p1) AND i.is_unique = 1 AND i.has_filter = 0 AND i.is_disabled = 0
    ORDER BY i.name, ic.key_ordinal
  `, [tableName(table)])

  const indexes = new Map<string, {columns: string[], primary: boolean, usable: boolean}>()
  for (const row of rows) {
    const index = indexes.get(row.index_name) ?? {columns: [], primary: row.is_primary, usable: true}
    if (row.nullable) index.usable = false
    index.columns.push(row.column_name)
    indexes.set(row.index_name, index)
  }
  const usable = [...indexes.entries()].filter(([, index]) => index.usable)
  usable.sort(([a, x], [b, y]) => Number(y.primary) - Number(x.primary) || x.columns.length - y.columns.length || a.localeCompare(b))
  return usable[0]?.[1].columns ?? null
}

// The row id crosses IPC to the renderer and back, so it's selected as text that converts back to the column's type
// exactly: dates in ISO 8601, which doesn't depend on the session's language, and money with all four decimals.
function keyExpression(column: string, dataType: string | undefined): string {
  const name = `t.${quoteIdentifier(column)}`
  if (dataType === 'datetimeoffset') return `CONVERT(nvarchar(40), ${name}, 127)`
  if (dataType !== undefined && TEMPORAL_TYPES.includes(dataType)) return `CONVERT(nvarchar(40), ${name}, 126)`
  if (dataType === 'money' || dataType === 'smallmoney') return `CONVERT(nvarchar(40), ${name}, 2)`
  if (dataType === 'decimal' || dataType === 'numeric') return `CONVERT(nvarchar(40), ${name})`
  return name
}

function keySelect(keyColumns: string[], columnInfo: Map<string, ColumnInfo>): string {
  return keyColumns.map((column) => `, ${keyExpression(column, columnInfo.get(column)?.dataType)}`).join('')
}

// SQL Server returns rows in no particular order without ORDER BY, so table views end the order with the key columns, or
// every column that can be ordered when there's no key, to keep pages fetched with OFFSET from overlapping or skipping rows.
// With selectKeys, the key columns are selected again after the table's own columns to identify the row for edits.
function buildTableStatement(table: TableRef, keyColumns: string[], columnInfo: Map<string, ColumnInfo>, filters: Filter[], sorts: Sort[], page: Page | null = null, selectKeys = true): Statement {
  const values: Value[] = []
  const keys = selectKeys ? keySelect(keyColumns, columnInfo) : ''
  const where = buildWhereClause(filters, 't', values)
  const tiebreak = keyColumns.length > 0 ? keyColumns : [...columnInfo].filter(([, info]) => !UNORDERABLE_TYPES.includes(info.dataType)).map(([name]) => name)
  const order = [...sorts, ...tiebreak.filter((column) => !sorts.some((sort) => sort.name === column)).map((name): Sort => ({name, direction: 'asc'}))]
  const orderBy = order.length > 0 ? buildOrderByClause(order, 't') : ' ORDER BY (SELECT NULL)'
  const limit = page === null ? '' : ` OFFSET ${placeholder(values, page.offset)} ROWS FETCH NEXT ${placeholder(values, page.limit)} ROWS ONLY`
  return {text: `SELECT t.*${keys} FROM ${tableName(table)} AS t${where}${orderBy}${limit}`, values}
}

function buildTableCountStatement(table: TableRef, filters: Filter[], select = 'count_big(*)'): Statement {
  const values: Value[] = []
  const where = buildWhereClause(filters, 't', values)
  return {text: `SELECT ${select} FROM ${tableName(table)} AS t${where}`, values}
}

async function countRows(parent: Parent, statement: Statement): Promise<number | null> {
  try {
    const req = request(parent, statement.values)
    req.arrayRowMode = true
    const result = await req.query(statement.text)
    return Number((result.recordset as unknown as unknown[][])[0][0])
  } catch (error) {
    reportError('Unable to count the rows', error)
    return null
  }
}

// Only the first result set of a batch is shown. Reading stops after maxRows, so a large result isn't transferred in full,
// and the rest of the batch is canceled. The request settles on done, which also follows an error or a cancel, so the
// connection is free for the next statement. Query results are paged here rather than with OFFSET, which needs an ORDER BY.
async function readRows(parent: Parent, statement: Statement, skip: number, maxRows: number): Promise<{rows: unknown[][], columns: Column[], complete: boolean}> {
  return new Promise((resolve, reject) => {
    const req = request(parent, statement.values)
    req.stream = true
    req.arrayRowMode = true
    const rows: unknown[][] = []
    let columns: Column[] | null = null
    let recordsets = 0
    let seen = 0
    let limited = false
    let failure: Error | null = null
    req.on('recordset', (metadata: sql.IColumnMetadata | sql.IColumn[]) => {
      recordsets++
      if (columns === null) columns = toColumns(metadata)
    })
    req.on('row', (row: unknown) => {
      if (limited || recordsets !== 1) return
      if (seen++ < skip) return
      rows.push(toArrayRow(row))
      if (rows.length > maxRows) {
        limited = true
        req.cancel()
      }
    })
    req.on('error', (error: Error) => {
      failure ??= error
    })
    req.on('done', () => {
      if (failure !== null && !limited) reject(failure)
      else resolve({rows, columns: columns ?? [], complete: !limited})
    })
    void req.query(statement.text)
  })
}

async function readPlans(transaction: sql.Transaction, text: string): Promise<string[]> {
  await request(transaction).batch('SET SHOWPLAN_XML ON')
  try {
    const result = await request(transaction).batch(text)
    return (result.recordsets as unknown as Record<string, unknown>[][]).flatMap((recordset) => recordset.flatMap((row) => Object.values(row).map(String)))
  } finally {
    await request(transaction).batch('SET SHOWPLAN_XML OFF')
  }
}

type PlanStatement = {type: string, topLevel: boolean, inFunction: boolean}

// A plan nests the statements of an IF's branches under the IF, and the statements of a function's body under a UDF
// element. Only the statements directly under a batch are the query's own.
function planStatements(plans: string[]): PlanStatement[] {
  const statements: PlanStatement[] = []
  for (const plan of plans) {
    const open: string[] = []
    for (const [, closing, name, attributes, selfClosing] of plan.matchAll(/<(\/?)([\w:]+)((?:\s+[\w:]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g)) {
      if (closing) {
        open.pop()
        continue
      }
      if (name.startsWith('Stmt')) {
        statements.push({
          type: /\bStatementType="([^"]*)"/.exec(attributes)?.[1] ?? '',
          topLevel: open.at(-1) === 'Statements' && open.at(-2) === 'Batch',
          inFunction: open.includes('UDF'),
        })
      }
      if (!selfClosing) open.push(name)
    }
  }
  return statements
}

function countStatements(plans: string[]): number {
  return planStatements(plans).filter((statement) => statement.topLevel).length
}

// Counting the statements needs the SHOWPLAN permission. Without it, the query runs, and only its first result is shown.
async function hasMoreStatements(pool: sql.ConnectionPool, text: string): Promise<boolean> {
  try {
    return await inTransaction(pool, async (transaction) => countStatements(await readPlans(transaction, text)) > 1, false)
  } catch {
    return false
  }
}

// SQL Server has no read-only session, so before a read-only query runs, its plan is checked to contain only SELECT
// statements, which also rules out COMMIT, EXEC and dynamic SQL. It then runs in a transaction that is rolled back.
async function checkReadOnly(transaction: sql.Transaction, text: string): Promise<void> {
  let plans: string[]
  try {
    plans = await readPlans(transaction, text)
  } catch (error) {
    if (errorNumber(error) !== SHOWPLAN_DENIED) throw error
    throw new Error('Read-only queries on SQL Server need the SHOWPLAN permission, which checks that the query only reads data. Grant it with GRANT SHOWPLAN TO <user>.')
  }
  if (countStatements(plans) > 1) throw new Error(ONE_QUERY_AT_A_TIME)
  // SQL Server doesn't let a function change the database, so the statements in a function's body are left out.
  const writes = [...new Set(planStatements(plans).filter((statement) => !statement.inFunction).map((statement) => statement.type))]
    .filter((type) => !READ_ONLY_STATEMENTS.includes(type))
  if (writes.length > 0) throw new Error(`This query can't run here because the session is read-only. Only SELECT statements are allowed, but it has ${writes.join(', ')}.`)
}

function toQueryRow(row: unknown[], columns: Column[], keyColumns: string[] | null): QueryRow {
  return {
    rowId: keyColumns === null ? null : Object.fromEntries(keyColumns.map((column, index) => [column, toRowIdValue(row[columns.length + index])])),
    values: row.slice(0, columns.length).map((value, index) => toDisplayValue(value, columns[index])),
  }
}

function toRowIdValue(value: unknown): unknown {
  return Buffer.isBuffer(value) ? {hex: value.toString('hex')} : value
}

function fromRowIdValue(value: unknown): Value {
  if (value !== null && typeof value === 'object' && 'hex' in value) return Buffer.from(String(value.hex), 'hex')
  return value as Value
}

function toResult(rawRows: unknown[][], allColumns: Column[], complete: boolean, count: number | null, keyColumns: string[] | null, columnInfo?: Map<string, ColumnInfo>): DatabaseQueryResult {
  const columns = allColumns.slice(0, allColumns.length - (keyColumns?.length ?? 0))
  const types = columns.map((column) => toColumnType(column.declaration))
  const rows = rawRows.slice(0, rawRows.length - (complete ? 0 : 1)).map((row) => toQueryRow(row, columns, keyColumns))
  return {
    columns: columns.map((column, colIndex): QueryColumn => {
      const info = columnInfo?.get(column.name)
      return {
        name: column.name,
        tpe: types[colIndex],
        maxCharWidthCount: types[colIndex] === 'timestamp'
          ? TIMESTAMP_CHAR_WIDTH
          : rows.reduce((max, row) => Math.max(max, charWidth(row.values[colIndex])), 0),
        ...(info ? {nullable: info.nullable, defaultValue: info.defaultValue, generated: info.generated} : {}),
      }
    }),
    rows,
    hasMore: !complete,
    count,
    keyColumns,
  }
}

function maxRowsAt(offset: number): number {
  return offset === 0 ? MAX_ROW_INITIAL_LOAD : MAX_ROW_LOAD_MORE
}

export async function runQuery({connection, sql: text, filters = [], sorts = [], offset = 0, readOnly = true}: {
  connection: SqlServerConnectionConfig
  sql: string
  filters?: Filter[]
  sorts?: Sort[]
  offset?: number
  readOnly?: boolean
}): Promise<DatabaseQueryResult> {
  const start = Math.max(0, Math.floor(offset))
  const maxRows = maxRowsAt(start)
  return withPool(connection, async (pool) => {
    const run = async (parent: Parent): Promise<DatabaseQueryResult> => {
      const {result, ordered} = await withOrderedRetry(async (ordered) => ({ordered, result: await readRows(parent, buildStatement(text, filters, sorts, ordered), start, maxRows)}))
      const count = result.complete
        ? start + result.rows.length
        : start === 0 && result.columns.length > 0 ? await countRows(parent, buildCountStatement(text, filters, ordered)) : null
      return toResult(result.rows, result.columns, result.complete, count, null)
    }
    if (!readOnly) {
      if (await hasMoreStatements(pool, text)) throw new Error(ONE_QUERY_AT_A_TIME)
      return run(pool)
    }
    return inTransaction(pool, async (transaction) => {
      await checkReadOnly(transaction, text)
      return run(transaction)
    }, false)
  })
}

export async function viewTable({connection, table, filters = [], sorts = [], offset = 0}: {
  connection: SqlServerConnectionConfig
  table: TableRef
  filters?: Filter[]
  sorts?: Sort[]
  offset?: number
}): Promise<DatabaseQueryResult> {
  const start = Math.max(0, Math.floor(offset))
  const maxRows = maxRowsAt(start)
  return withPool(connection, async (pool) => {
    const keyColumns = await findKeyColumns(pool, table)
    const columnInfo = await loadColumns(pool, table)
    const statement = buildTableStatement(table, keyColumns ?? [], columnInfo, filters, sorts, {limit: maxRows + 1, offset: start})
    const result = await readRows(pool, statement, 0, maxRows)
    const count = result.complete ? start + result.rows.length : start === 0 ? await countRows(pool, buildTableCountStatement(table, filters)) : null
    return toResult(result.rows, result.columns, result.complete, count, keyColumns, start === 0 ? columnInfo : undefined)
  })
}

async function selectRow(parent: Parent, table: TableRef, keyColumns: string[], keyValues: Value[]): Promise<QueryRow | null> {
  const columnInfo = await loadColumns(parent, table)
  const values: Value[] = []
  const where = keyColumns.map((key, index) => `t.${quoteIdentifier(key)} = ${placeholder(values, keyValues[index])}`).join(' AND ')
  const req = request(parent, values)
  req.arrayRowMode = true
  const result = await req.query(`SELECT t.*${keySelect(keyColumns, columnInfo)} FROM ${tableName(table)} AS t WHERE ${where}`)
  const rows = result.recordset as unknown as unknown[][]
  if (rows.length !== 1) return null
  const columns = toColumns((result as unknown as {columns: sql.IColumn[][]}).columns[0])
  return toQueryRow(rows[0], columns.slice(0, columns.length - keyColumns.length), keyColumns)
}

function checkAffected(affected: number, verb: string): void {
  if (affected === 1) return
  throw new Error(affected === 0
    ? 'The row no longer exists. It may have been changed or deleted since it was loaded.'
    : `The ${verb} matched ${affected} rows instead of one, so it was rolled back.`)
}

// @@ROWCOUNT is read in the same batch, so rows changed by triggers aren't counted.
async function affectedRows(parent: Parent, text: string, values: Value[]): Promise<number> {
  const rows = await queryRows<{affected: number}>(parent, `${text}; SELECT @@ROWCOUNT AS affected`, values)
  return rows[0].affected
}

export async function updateCell({connection, table, column, rowId, value}: {
  connection: SqlServerConnectionConfig
  table: TableRef
  column: string
  rowId: QueryRowId
  value: string | null
}): Promise<QueryRow> {
  const keyColumns = Object.keys(rowId)
  if (keyColumns.length === 0) throw new Error('This row can\'t be edited because its table has no primary key or unique index.')

  const keyValues = keyColumns.map((key) => fromRowIdValue(rowId[key]))
  const values: Value[] = [value]
  const where = keyColumns.map((key, index) => `${quoteIdentifier(key)} = ${placeholder(values, keyValues[index])}`).join(' AND ')
  return withPool(connection, (pool) => inTransaction(pool, async (transaction) => {
    checkAffected(await affectedRows(transaction, `UPDATE ${tableName(table)} SET ${quoteIdentifier(column)} = @p1 WHERE ${where}`, values), 'update')
    const updatedKeys = keyColumns.map((key, index) => (key === column ? value : keyValues[index]))
    const row = await selectRow(transaction, table, keyColumns, updatedKeys)
    if (row === null) throw new Error('The row couldn\'t be read back after the update, so it was rolled back.')
    return row
  }))
}

export async function insertRow({connection, table, values}: {
  connection: SqlServerConnectionConfig
  table: TableRef
  values: InsertValues
}): Promise<QueryRow> {
  const {columns, expressions, params} = buildInsertValues(values, 'SYSUTCDATETIME()', (index) => `@p${index}`)
  const insert = columns.length === 0
    ? `INSERT INTO ${tableName(table)} DEFAULT VALUES`
    : `INSERT INTO ${tableName(table)} (${columns.map(quoteIdentifier).join(', ')}) VALUES (${expressions.join(', ')})`

  return withPool(connection, (pool) => inTransaction(pool, async (transaction) => {
    const keyColumns = await findKeyColumns(transaction, table)
    const columnInfo = await loadColumns(transaction, table)
    const [{id}] = await queryRows<{id: string | null}>(transaction, `${insert}; SELECT CONVERT(nvarchar(40), SCOPE_IDENTITY()) AS id`, params)
    if (keyColumns === null) return emptyRow(transaction, table)

    // The new row is read back by its key: the values given, or the IDENTITY value. OUTPUT would be simpler, but it
    // fails on tables with triggers.
    const keyValues: Value[] = []
    for (const key of keyColumns) {
      const given = values[key]
      if (typeof given === 'string') {
        keyValues.push(given)
      } else if (given === undefined && columnInfo.get(key)?.defaultValue === 'IDENTITY' && id !== null) {
        keyValues.push(id)
      } else {
        return emptyRow(transaction, table)
      }
    }
    return await selectRow(transaction, table, keyColumns, keyValues) ?? emptyRow(transaction, table)
  }))
}

// When the new row can't be found by its key, it's shown with NULLs and can't be edited until the table is reloaded.
async function emptyRow(parent: Parent, table: TableRef): Promise<QueryRow> {
  const columns = await loadColumns(parent, table)
  return {rowId: null, values: [...columns.keys()].map(() => null as unknown as string)}
}

export async function deleteRow({connection, table, rowId}: {
  connection: SqlServerConnectionConfig
  table: TableRef
  rowId: QueryRowId
}): Promise<null> {
  const keyColumns = Object.keys(rowId)
  if (keyColumns.length === 0) throw new Error('This row can\'t be deleted because its table has no primary key or unique index.')

  const values: Value[] = []
  const where = keyColumns.map((key) => `${quoteIdentifier(key)} = ${placeholder(values, fromRowIdValue(rowId[key]))}`).join(' AND ')
  return withPool(connection, (pool) => inTransaction(pool, async (transaction) => {
    checkAffected(await affectedRows(transaction, `DELETE FROM ${tableName(table)} WHERE ${where}`, values), 'delete')
    return null
  }))
}

// Rows are paused while a batch is handed over, so a large result isn't buffered in memory. A query source is paged here
// because OFFSET needs an ORDER BY.
async function streamStatement(parent: Parent, statement: Statement, page: Page | null, signal: AbortSignal, onColumns: (columns: Column[]) => Promise<void>, onRows: (rows: (string | null)[][]) => Promise<void>): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const req = request(parent, statement.values)
    req.stream = true
    req.arrayRowMode = true
    let columns: Column[] | null = null
    let recordsets = 0
    let seen = 0
    let batch: (string | null)[][] = []
    let chain = Promise.resolve()
    let stopped = false
    let failure: unknown = null
    const stop = (error: unknown = null): void => {
      if (stopped) return
      stopped = true
      failure = error
      req.cancel()
      req.resume()
    }
    const hand = (work: () => Promise<void>): void => {
      req.pause()
      chain = chain.then(work).then(() => void req.resume()).catch(stop)
    }
    req.on('recordset', (metadata: sql.IColumnMetadata | sql.IColumn[]) => {
      recordsets++
      if (columns !== null) return
      const received = toColumns(metadata)
      columns = received
      hand(() => onColumns(received))
    })
    req.on('row', (row: unknown) => {
      if (stopped || recordsets !== 1 || columns === null) return
      if (signal.aborted) return stop(new Error('Canceled'))
      const index = seen++
      if (page !== null && index < page.offset) return
      batch.push(toArrayRow(row).map((value, column) => toStreamText(value, columns![column])))
      if (page !== null && index + 1 >= page.offset + page.limit) return stop()
      if (batch.length >= STREAM_BATCH_SIZE) {
        const rows = batch
        batch = []
        hand(() => onRows(rows))
      }
    })
    req.on('error', (error: Error) => {
      if (!stopped) failure ??= error
    })
    req.on('done', () => {
      chain.then(async () => {
        if (failure !== null) throw failure
        if (columns === null) await onColumns([])
        if (batch.length > 0) await onRows(batch)
      }).then(resolve, reject)
    })
    void req.query(statement.text)
  })
}

export async function streamRows({connection, source, filters, sorts, page = null, signal, onColumns, onRows}: {
  connection: SqlServerConnectionConfig
  source: DatabaseSource
  filters: Filter[]
  sorts: Sort[]
  page?: Page | null
  signal: AbortSignal
  onColumns: (columns: StreamColumn[]) => Promise<void>
  onRows: (rows: (string | null)[][]) => Promise<void>
}): Promise<void> {
  const sendColumns = (columns: Column[]): Promise<void> => onColumns(columns.map((column) => ({name: column.name, tpe: toColumnType(column.declaration)})))
  await withPool(connection, (pool) => inTransaction(pool, async (transaction) => {
    if (source.kind === 'table') {
      const columnInfo = await loadColumns(transaction, source.table)
      const statement = buildTableStatement(source.table, await findKeyColumns(transaction, source.table) ?? [], columnInfo, filters, sorts, page, false)
      await streamStatement(transaction, statement, null, signal, sendColumns, onRows)
    } else {
      let started = false
      await withOrderedRetry((ordered) => streamStatement(transaction, buildStatement(source.sql, filters, sorts, ordered), page, signal, async (columns) => {
        started = true
        await sendColumns(columns)
      }, onRows).catch((error) => {
        if (started) throw new Error(describeError(error).message)
        throw error
      }))
    }
    if (signal.aborted) throw new Error('Canceled')
  }, false), signal)
}

// SUM keeps the column's type, so integer columns are summed as DECIMAL(38, 0) to keep a large sum from overflowing.
function sqlServerAggregates({name, tpe}: StatsColumn): string {
  const column = quoteIdentifier(name)
  const sum = tpe === 'bigint' ? `CAST(SUM(CAST(${column} AS DECIMAL(38, 0))) AS VARCHAR(50))` : `SUM(${column})`
  return `${sum}, MIN(${column}), MAX(${column})`
}

export async function aggregateColumns({connection, source, filters, columns, signal}: {
  connection: SqlServerConnectionConfig
  source: DatabaseSource
  filters: Filter[]
  columns: StatsColumn[]
  signal: AbortSignal
}): Promise<ColumnStats[]> {
  const select = columns.map(sqlServerAggregates).join(', ')
  const run = async (parent: Parent, statement: Statement): Promise<ColumnStats[]> => {
    const req = request(parent, statement.values)
    req.arrayRowMode = true
    const result = await req.query(statement.text)
    return toColumnStats((result.recordset as unknown as unknown[][])[0], columns)
  }
  return withPool(connection, (pool) => inTransaction(pool, (transaction) => source.kind === 'table'
    ? run(transaction, buildTableCountStatement(source.table, filters, select))
    : withOrderedRetry((ordered) => run(transaction, buildCountStatement(source.sql, filters, ordered, select))), false), signal)
}

// Day 0 is 1900-01-01, a Monday, so the days since then modulo 7 count back to the week's Monday.
function sqlServerBucket(column: string, bucket: PivotBucket): string {
  const date = (() => {
    switch (bucket) {
      case 'day': return `CAST(${column} AS date)`
      case 'week': return `DATEADD(day, -(DATEDIFF(day, 0, ${column}) % 7), CAST(${column} AS date))`
      case 'month': return `DATEFROMPARTS(YEAR(${column}), MONTH(${column}), 1)`
      case 'quarter': return `DATEFROMPARTS(YEAR(${column}), (DATEPART(quarter, ${column}) - 1) * 3 + 1, 1)`
      case 'year': return `DATEFROMPARTS(YEAR(${column}), 1, 1)`
    }
  })()
  return `CONVERT(varchar(10), ${date}, 23)`
}

function sqlServerMeasure(measure: PivotMeasure, column: string): string | null {
  if (measure.kind === 'count') return 'COUNT_BIG(*)'
  if (measure.kind === 'count_column') return `COUNT_BIG(${column})`
  if (measure.kind === 'count_distinct') return `COUNT_BIG(DISTINCT ${column})`
  if (measure.kind === 'sum' && measure.tpe === 'bigint') return `CAST(SUM(CAST(${column} AS DECIMAL(38, 0))) AS VARCHAR(50))`
  return null
}

const PIVOT_DIALECT: PivotDialect = {
  quote: quoteIdentifier,
  bucket: sqlServerBucket,
  timestampText: (column) => `CONVERT(varchar(33), ${column}, 126)`,
  measure: sqlServerMeasure,
}

export async function pivotGroups({connection, source, filters, query, signal}: {
  connection: SqlServerConnectionConfig
  source: DatabaseSource
  filters: Filter[]
  query: PivotQuery
  signal: AbortSignal
}): Promise<PivotGroups> {
  const {select, groupBy, orderBy} = buildPivotSql(query, PIVOT_DIALECT)
  const top = `TOP ${query.limit + 1} ${select}`
  const run = async (parent: Parent, statement: Statement): Promise<PivotGroups> => {
    const req = request(parent, statement.values)
    req.arrayRowMode = true
    const result = await req.query(`${statement.text}${groupBy}${orderBy}`)
    return toPivotGroups(result.recordset as unknown as unknown[][], query)
  }
  return withPool(connection, (pool) => inTransaction(pool, (transaction) => source.kind === 'table'
    ? run(transaction, buildTableCountStatement(source.table, filters, top))
    : withOrderedRetry((ordered) => run(transaction, buildCountStatement(source.sql, filters, ordered, top))), false), signal)
}
