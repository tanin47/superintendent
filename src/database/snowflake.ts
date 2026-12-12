import * as crypto from 'node:crypto'
import {reportError} from './errorReporting'
import {toColumnStats} from '../common/columnStats'
import {buildPivotSql, toPivotGroups, type PivotDialect, type PivotGroups, type PivotQuery} from '../common/pivot'
import type {ColumnStats, ColumnType, DatabaseQueryResult, DatabaseSource, DatabaseTableInfo, Filter, FilterOp, QueryColumn, QueryRow, Sort, SnowflakeConnectionConfig, StatsColumn, TableRef} from '../common/types'
import type {StreamColumn} from './postgres'

const MAX_ROW_INITIAL_LOAD = 1000
const MAX_ROW_LOAD_MORE = 10000
const STREAM_BATCH_SIZE = 5000
const TIMESTAMP_CHAR_WIDTH = 25
const POLL_INTERVAL_MS = 250
const JWT_LIFETIME_SECONDS = 3600

export const EDITING_UNSUPPORTED_MESSAGE = 'Editing isn\'t supported for Snowflake.'

type Statement = {text: string, bindings: string[]}
type Page = {limit: number, offset: number}
type Cell = string | null
type RowType = {name: string, type: string, scale?: number | null, nullable?: boolean}
type Result = {handle: string, rowType: RowType[], numRows: number, partitions: number, data: Cell[][]}

type ResponseBody = {
  code?: string
  message?: string
  statementHandle?: string
  statementStatusUrl?: string
  resultSetMetaData?: {numRows: number, rowType: RowType[], partitionInfo?: unknown[]}
  data?: Cell[][]
}

function endpoint(connection: SnowflakeConnectionConfig): {baseUrl: string, accountName: string} {
  const account = connection.account.trim()
  if (/^https?:\/\//i.test(account)) {
    const url = new URL(account)
    return {baseUrl: url.origin, accountName: url.hostname.split('.')[0].toUpperCase()}
  }
  const host = account.replace(/\.snowflakecomputing\.com$/i, '')
  return {baseUrl: `https://${host}.snowflakecomputing.com`, accountName: host.split('.')[0].toUpperCase()}
}

function base64Url(data: Buffer | string): string {
  return Buffer.from(data).toString('base64url')
}

const jwtCache = new Map<string, {token: string, expiresAt: number}>()

function readPrivateKey(connection: SnowflakeConnectionConfig): crypto.KeyObject {
  if (connection.privateKey.trim() === '') throw new Error('Choose the private key file of the key pair.')
  // An empty passphrase is passed as is, because keys made with `openssl pkcs8 -topk8` without -nocrypt are often
  // encrypted with an empty passphrase, which only decrypts when given one.
  try {
    return crypto.createPrivateKey({key: connection.privateKey, format: 'pem', passphrase: connection.passphrase})
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    // A wrong passphrase usually fails the padding check (BAD_DECRYPT), but about 1 in 300 times the garbage passes it
    // and fails to decode instead, with an error code that differs between OpenSSL and Electron's BoringSSL.
    const encrypted = connection.privateKey.includes('-----BEGIN ENCRYPTED PRIVATE KEY-----')
    if (code === 'ERR_OSSL_BAD_DECRYPT' || (encrypted && code !== 'ERR_OSSL_PEM_NO_START_LINE')) {
      throw new Error(connection.passphrase === ''
        ? 'The private key is encrypted. Enter its passphrase.'
        : 'Couldn\'t decrypt the private key. Check its passphrase.')
    }
    if (code === 'ERR_OSSL_PEM_NO_START_LINE') {
      throw new Error(/-----BEGIN (RSA )?PUBLIC KEY-----/.test(connection.privateKey)
        ? 'This is the public key. Choose the private key file instead, such as rsa_key.p8.'
        : 'The private key file isn\'t in PEM format. It should start with -----BEGIN PRIVATE KEY----- or -----BEGIN ENCRYPTED PRIVATE KEY-----.')
    }
    throw new Error(`Couldn't read the private key: ${error instanceof Error ? error.message : String(error)}`)
  }
}

function keyPairJwt(connection: SnowflakeConnectionConfig, accountName: string): string {
  const user = connection.user.trim().toUpperCase()
  const cacheKey = JSON.stringify([accountName, user, connection.privateKey, connection.passphrase])
  const now = Math.floor(Date.now() / 1000)
  const cached = jwtCache.get(cacheKey)
  if (cached && cached.expiresAt - 60 > now) return cached.token

  const privateKey = readPrivateKey(connection)
  const publicKey = crypto.createPublicKey(privateKey).export({type: 'spki', format: 'der'})
  const fingerprint = crypto.createHash('sha256').update(publicKey).digest('base64')
  const expiresAt = now + JWT_LIFETIME_SECONDS
  const header = base64Url(JSON.stringify({alg: 'RS256', typ: 'JWT'}))
  const payload = base64Url(JSON.stringify({
    iss: `${accountName}.${user}.SHA256:${fingerprint}`,
    sub: `${accountName}.${user}`,
    iat: now,
    exp: expiresAt,
  }))
  const signature = base64Url(crypto.sign('sha256', Buffer.from(`${header}.${payload}`), privateKey))
  const token = `${header}.${payload}.${signature}`
  jwtCache.set(cacheKey, {token, expiresAt})
  return token
}

function authHeaders(connection: SnowflakeConnectionConfig, accountName: string): Record<string, string> {
  if (connection.auth === 'keypair') {
    return {
      'Authorization': `Bearer ${keyPairJwt(connection, accountName)}`,
      'X-Snowflake-Authorization-Token-Type': 'KEYPAIR_JWT',
    }
  }
  if (connection.token.trim() === '') throw new Error('Enter a programmatic access token.')
  return {
    'Authorization': `Bearer ${connection.token.trim()}`,
    'X-Snowflake-Authorization-Token-Type': 'PROGRAMMATIC_ACCESS_TOKEN',
  }
}

function describeError(error: unknown): Error {
  if (!(error instanceof Error)) return new Error(String(error))
  const cause = (error as Error & {cause?: unknown}).cause
  if (error.message === 'fetch failed' && cause instanceof Error) return describeError(cause)
  if (error instanceof AggregateError && error.errors.length > 0) return describeError(error.errors[0])
  return error
}

async function call(connection: SnowflakeConnectionConfig, path: string, init: {method: string, body?: unknown}, signal?: AbortSignal): Promise<{status: number, body: ResponseBody}> {
  const {baseUrl, accountName} = endpoint(connection)
  let response: Response
  try {
    response = await fetch(new URL(path, baseUrl), {
      method: init.method,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      headers: {
        ...authHeaders(connection, accountName),
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'User-Agent': 'Superintendent',
      },
      signal,
    })
  } catch (error) {
    throw signal?.aborted ? new Error('Canceled') : describeError(error)
  }
  const text = await response.text()
  let body: ResponseBody = {}
  try {
    body = text === '' ? {} : JSON.parse(text)
  } catch {
    body = {message: text}
  }
  if (response.status !== 200 && response.status !== 202) {
    throw new Error(body.message?.trim() || `Snowflake responded with HTTP ${response.status}.`)
  }
  return {status: response.status, body}
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener('abort', () => {
      clearTimeout(timer)
      reject(new Error('Canceled'))
    }, {once: true})
  })
}

function cancel(connection: SnowflakeConnectionConfig, handle: string): void {
  call(connection, `/api/v2/statements/${encodeURIComponent(handle)}/cancel`, {method: 'POST'})
    .catch((error) => reportError('Unable to cancel the Snowflake statement', error))
}

function toResult(body: ResponseBody): Result {
  const meta = body.resultSetMetaData
  return {
    handle: body.statementHandle ?? '',
    rowType: meta?.rowType ?? [],
    numRows: meta?.numRows ?? body.data?.length ?? 0,
    partitions: Math.max(1, meta?.partitionInfo?.length ?? 1),
    data: body.data ?? [],
  }
}

// A statement that runs longer than about 45 seconds, or any statement submitted asynchronously, comes back as 202 with
// a handle to poll. Asynchronous statements can be canceled with that handle, so streams that can be canceled use them.
async function submit(connection: SnowflakeConnectionConfig, statement: Statement, signal?: AbortSignal): Promise<Result> {
  const bindings = Object.fromEntries(statement.bindings.map((value, index) => [String(index + 1), {type: 'TEXT', value}]))
  const context = Object.fromEntries(
    (['database', 'schema', 'warehouse', 'role'] as const)
      .map((key) => [key, connection[key].trim()])
      .filter(([, value]) => value !== ''),
  )
  let {status, body} = await call(connection, `/api/v2/statements${signal ? '?async=true' : ''}`, {
    method: 'POST',
    body: {
      statement: statement.text,
      ...context,
      ...(statement.bindings.length > 0 ? {bindings} : {}),
      parameters: {TIMEZONE: 'UTC'},
    },
  }, signal)
  const handle = body.statementHandle
  try {
    while (status === 202) {
      await delay(POLL_INTERVAL_MS, signal)
      ;({status, body} = await call(connection, body.statementStatusUrl ?? `/api/v2/statements/${encodeURIComponent(handle ?? '')}`, {method: 'GET'}, signal))
    }
  } catch (error) {
    if (signal?.aborted && handle) cancel(connection, handle)
    throw error
  }
  return toResult(body)
}

async function partition(connection: SnowflakeConnectionConfig, result: Result, index: number, signal?: AbortSignal): Promise<Cell[][]> {
  const {body} = await call(connection, `/api/v2/statements/${encodeURIComponent(result.handle)}?partition=${index}`, {method: 'GET'}, signal)
  return body.data ?? []
}

async function* readRows(connection: SnowflakeConnectionConfig, result: Result, signal?: AbortSignal): AsyncGenerator<Cell[][]> {
  yield result.data
  for (let index = 1; index < result.partitions; index++) yield await partition(connection, result, index, signal)
}

async function readAll(connection: SnowflakeConnectionConfig, statement: Statement): Promise<Cell[][]> {
  const result = await submit(connection, statement)
  const rows: Cell[][] = []
  for await (const chunk of readRows(connection, result)) rows.push(...chunk)
  return rows
}

function toColumnType(column: RowType): ColumnType {
  switch (column.type.toLowerCase()) {
    case 'fixed':
      return (column.scale ?? 0) === 0 ? 'bigint' : 'double'
    case 'real':
      return 'double'
    case 'boolean':
      return 'boolean'
    case 'date':
    case 'timestamp_ntz':
    case 'timestamp_ltz':
    case 'timestamp_tz':
      return 'timestamp'
    default:
      return 'varchar'
  }
}

function toInfoColumnType(dataType: string, scale: Cell): ColumnType {
  const type = dataType.toUpperCase()
  if (/^(NUMBER|DECIMAL|NUMERIC)/.test(type)) return scale === null || Number(scale) === 0 ? 'bigint' : 'double'
  if (/^(INT|INTEGER|BIGINT|SMALLINT|TINYINT|BYTEINT)$/.test(type)) return 'bigint'
  if (/^(FLOAT|DOUBLE|REAL)/.test(type)) return 'double'
  if (type === 'BOOLEAN') return 'boolean'
  if (/^(DATE|DATETIME|TIMESTAMP)/.test(type)) return 'timestamp'
  return 'varchar'
}

// Snowflake writes dates as days since the epoch, times as seconds since midnight, and timestamps as seconds since the
// epoch with nine fraction digits. A TIMESTAMP_TZ also has its offset in minutes plus 1440 after a space.
function toMicros(seconds: string): bigint {
  const negative = seconds.startsWith('-')
  const [whole, fraction = ''] = seconds.replace(/^[-+]/, '').split('.')
  const micros = BigInt(whole || '0') * 1_000_000n + BigInt(fraction.padEnd(6, '0').slice(0, 6))
  return negative ? -micros : micros
}

function epochMicros(column: RowType, value: string): bigint {
  const type = column.type.toLowerCase()
  if (type === 'date') return BigInt(value) * 86_400_000_000n
  return toMicros(value.split(' ')[0])
}

function floorDiv(value: bigint, divisor: bigint): bigint {
  const quotient = value / divisor
  return value % divisor < 0n ? quotient - 1n : quotient
}

function formatTimestamp(micros: bigint, dateOnly: boolean): string {
  const iso = new Date(Number(floorDiv(micros, 1000n))).toISOString()
  if (dateOnly) return iso.slice(0, 10)
  const fraction = String(((micros % 1_000_000n) + 1_000_000n) % 1_000_000n).padStart(6, '0').replace(/0+$/, '')
  return `${iso.slice(0, 10)} ${iso.slice(11, 19)}${fraction === '' ? '' : `.${fraction}`}`
}

function formatTime(value: string): string {
  const micros = toMicros(value)
  const seconds = Number(micros / 1_000_000n)
  const fraction = String(micros % 1_000_000n).padStart(6, '0').replace(/0+$/, '')
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${pad(Math.floor(seconds / 3600))}:${pad(Math.floor(seconds / 60) % 60)}:${pad(seconds % 60)}${fraction === '' ? '' : `.${fraction}`}`
}

function isTrue(value: string): boolean {
  return value === '1' || value.toLowerCase() === 'true'
}

function toDisplayValue(value: Cell, column: RowType, tpe: ColumnType): QueryRow['values'][number] {
  if (value === null) return value as unknown as string
  const type = column.type.toLowerCase()
  if (tpe === 'timestamp') return new Date(Number(floorDiv(epochMicros(column, value), 1000n)))
  if (tpe === 'bigint') return Number.isSafeInteger(Number(value)) ? Number(value) : value
  if (type === 'real') return Number(value)
  if (tpe === 'boolean') return String(isTrue(value))
  if (type === 'time') return formatTime(value)
  return value
}

// Downloads, exports, and copies read rows as text in the Postgres format, so booleans become t or f and timestamps are
// written in UTC without the ISO T and Z.
function toStreamText(value: Cell, column: RowType, tpe: ColumnType): string | null {
  if (value === null) return null
  const type = column.type.toLowerCase()
  if (tpe === 'timestamp') return formatTimestamp(epochMicros(column, value), type === 'date')
  if (tpe === 'boolean') return isTrue(value) ? 't' : 'f'
  if (type === 'time') return formatTime(value)
  return value
}

function charWidth(value: QueryRow['values'][number]): number {
  if (value === null || value === undefined) return 0
  const text = value instanceof Date ? value.toISOString() : String(value)
  const newline = text.indexOf('\n')
  return newline === -1 ? text.length : newline
}

function quoteIdentifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`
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

// Bindings are strings that Snowflake casts to the column's type. The filter dialog sends timestamps like
// 2024-01-15T10:30, which Snowflake doesn't recognize, so they get seconds and a space instead of the T.
function filterValue(value: string): string {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value) ? `${value.replace('T', ' ')}:00` : value
}

function buildWhereClause(filters: Filter[], alias: string, bindings: string[]): string {
  const conditions = filters.map((filter) => {
    const column = `${alias}.${quoteIdentifier(filter.name)}`
    if (filter.op === 'is_null' || filter.op === 'is_not_null') return `${column} ${FILTER_OPERATORS[filter.op]}`
    bindings.push(filterValue(filter.value ?? ''))
    return `${column} ${FILTER_OPERATORS[filter.op]} ?`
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

// Snowflake has no read-only mode, but it only allows a query inside a subquery, so wrapping the SQL rejects writes and DDL.
function buildStatement(sql: string, filters: Filter[], sorts: Sort[], page: Page | null = null, readOnly = true): Statement {
  if (!readOnly && filters.length === 0 && sorts.length === 0 && page === null) return {text: stripTrailingSemicolon(sql), bindings: []}
  const bindings: string[] = []
  const where = buildWhereClause(filters, 'q', bindings)
  // The newlines keep a trailing line comment in the user's SQL from swallowing the closing parenthesis.
  return {text: `SELECT * FROM (\n${stripTrailingSemicolon(sql)}\n) AS q${where}${buildOrderByClause(sorts, 'q')}${buildLimitClause(page)}`, bindings}
}

function buildCountStatement(sql: string, filters: Filter[], select = 'COUNT(*)'): Statement {
  const bindings: string[] = []
  const where = buildWhereClause(filters, 'q', bindings)
  return {text: `SELECT ${select} FROM (\n${stripTrailingSemicolon(sql)}\n) AS q${where}`, bindings}
}

function buildTableStatement(table: TableRef, filters: Filter[], sorts: Sort[], page: Page | null = null): Statement {
  const bindings: string[] = []
  const where = buildWhereClause(filters, 't', bindings)
  return {text: `SELECT * FROM ${tableName(table)} AS t${where}${buildOrderByClause(sorts, 't')}${buildLimitClause(page)}`, bindings}
}

function buildTableCountStatement(table: TableRef, filters: Filter[], select = 'COUNT(*)'): Statement {
  const bindings: string[] = []
  return {text: `SELECT ${select} FROM ${tableName(table)} AS t${buildWhereClause(filters, 't', bindings)}`, bindings}
}

async function countRows(connection: SnowflakeConnectionConfig, statement: Statement): Promise<number | null> {
  try {
    const rows = await readAll(connection, statement)
    return Number(rows[0][0])
  } catch (error) {
    reportError('Unable to count the rows', error)
    return null
  }
}

// A statement without paging returns all its rows, so its row count is known without counting again.
async function execute(connection: SnowflakeConnectionConfig, statement: Statement, count: Statement | 'result' | null, maxRows: number, offset: number): Promise<DatabaseQueryResult> {
  const result = await submit(connection, statement)
  const rawRows: Cell[][] = []
  for await (const chunk of readRows(connection, result)) {
    rawRows.push(...chunk)
    if (rawRows.length > maxRows) break
  }
  const hasMore = rawRows.length > maxRows
  const total = !hasMore
    ? offset + rawRows.length
    : count === 'result' ? result.numRows : count !== null ? await countRows(connection, count) : null

  const fields = result.rowType
  const types = fields.map(toColumnType)
  const rows: QueryRow[] = rawRows.slice(0, maxRows).map((row) => ({
    rowId: null,
    values: row.map((value, index) => toDisplayValue(value, fields[index], types[index])),
  }))
  const columns: QueryColumn[] = fields.map((field, colIndex) => ({
    name: field.name,
    tpe: types[colIndex],
    maxCharWidthCount: types[colIndex] === 'timestamp'
      ? TIMESTAMP_CHAR_WIDTH
      : rows.reduce((max, row) => Math.max(max, charWidth(row.values[colIndex])), 0),
    nullable: field.nullable ?? true,
  }))
  return {columns, rows, hasMore, count: total, keyColumns: null}
}

function pageAt(offset: number): {page: Page, maxRows: number} {
  const start = Math.max(0, Math.floor(offset))
  const maxRows = start === 0 ? MAX_ROW_INITIAL_LOAD : MAX_ROW_LOAD_MORE
  return {page: {limit: maxRows + 1, offset: start}, maxRows}
}

export async function loadTables({connection}: {connection: SnowflakeConnectionConfig}): Promise<DatabaseTableInfo[]> {
  if (connection.database.trim() === '') throw new Error('Enter the Snowflake database to connect to.')
  const rows = await readAll(connection, {
    text: `
      SELECT c.TABLE_SCHEMA, c.TABLE_NAME, t.TABLE_TYPE, c.COLUMN_NAME, c.DATA_TYPE, c.NUMERIC_SCALE
      FROM INFORMATION_SCHEMA.COLUMNS AS c
      INNER JOIN INFORMATION_SCHEMA.TABLES AS t
        ON t.TABLE_CATALOG = c.TABLE_CATALOG AND t.TABLE_SCHEMA = c.TABLE_SCHEMA AND t.TABLE_NAME = c.TABLE_NAME
      WHERE c.TABLE_CATALOG = CURRENT_DATABASE() AND c.TABLE_SCHEMA <> 'INFORMATION_SCHEMA'
      ORDER BY c.TABLE_SCHEMA, c.TABLE_NAME, c.ORDINAL_POSITION
    `,
    bindings: [],
  })
  const tables = new Map<string, DatabaseTableInfo>()
  for (const [schema, name, tableType, column, dataType, scale] of rows) {
    const key = JSON.stringify([schema, name])
    let table = tables.get(key)
    if (!table) {
      table = {schema: schema!, name: name!, kind: /VIEW/i.test(tableType ?? '') ? 'view' : 'table', columns: []}
      tables.set(key, table)
    }
    table.columns.push({name: column!, tpe: toInfoColumnType(dataType ?? '', scale)})
  }
  return [...tables.values()]
}

export async function runQuery({connection, sql, filters = [], sorts = [], offset = 0, readOnly = true}: {
  connection: SnowflakeConnectionConfig
  sql: string
  filters?: Filter[]
  sorts?: Sort[]
  offset?: number
  readOnly?: boolean
}): Promise<DatabaseQueryResult> {
  const {page, maxRows} = pageAt(offset)
  if (page.offset === 0 && filters.length === 0 && sorts.length === 0) {
    return execute(connection, buildStatement(sql, [], [], null, readOnly), 'result', maxRows, 0)
  }
  return execute(
    connection,
    buildStatement(sql, filters, sorts, page),
    page.offset === 0 ? buildCountStatement(sql, filters) : null,
    maxRows,
    page.offset,
  )
}

export async function viewTable({connection, table, filters = [], sorts = [], offset = 0}: {
  connection: SnowflakeConnectionConfig
  table: TableRef
  filters?: Filter[]
  sorts?: Sort[]
  offset?: number
}): Promise<DatabaseQueryResult> {
  const {page, maxRows} = pageAt(offset)
  return execute(
    connection,
    buildTableStatement(table, filters, sorts, page),
    page.offset === 0 ? buildTableCountStatement(table, filters) : null,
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
  connection: SnowflakeConnectionConfig
  source: DatabaseSource
  filters: Filter[]
  sorts: Sort[]
  page?: Page | null
  signal: AbortSignal
  onColumns: (columns: StreamColumn[]) => Promise<void>
  onRows: (rows: (string | null)[][]) => Promise<void>
}): Promise<void> {
  const statement = source.kind === 'table'
    ? buildTableStatement(source.table, filters, sorts, page)
    : buildStatement(source.sql, filters, sorts, page)
  const result = await submit(connection, statement, signal)
  const fields = result.rowType
  const types = fields.map(toColumnType)
  await onColumns(fields.map((field, index) => ({name: field.name, tpe: types[index]})))
  for await (const chunk of readRows(connection, result, signal)) {
    if (signal.aborted) throw new Error('Canceled')
    for (let start = 0; start < chunk.length; start += STREAM_BATCH_SIZE) {
      await onRows(chunk.slice(start, start + STREAM_BATCH_SIZE).map((row) => row.map((value, index) => toStreamText(value, fields[index], types[index]))))
      if (signal.aborted) throw new Error('Canceled')
    }
  }
}

export async function aggregateColumns({connection, source, filters, columns, signal}: {
  connection: SnowflakeConnectionConfig
  source: DatabaseSource
  filters: Filter[]
  columns: StatsColumn[]
  signal: AbortSignal
}): Promise<ColumnStats[]> {
  const select = columns
    .map(({name}) => ['SUM', 'MIN', 'MAX'].map((fn) => `${fn}(${quoteIdentifier(name)})`).join(', '))
    .join(', ')
  const statement = source.kind === 'table'
    ? buildTableCountStatement(source.table, filters, select)
    : buildCountStatement(source.sql, filters, select)
  const result = await submit(connection, statement, signal)
  return toColumnStats(result.data[0], columns)
}

const PIVOT_DIALECT: PivotDialect = {
  quote: quoteIdentifier,
  bucket: (column, bucket) => `TO_VARCHAR(DATE_TRUNC('${bucket.toUpperCase()}', CAST(${column} AS TIMESTAMP_NTZ)), 'YYYY-MM-DD HH24:MI:SS')`,
  timestampText: (column) => `TO_VARCHAR(CAST(${column} AS TIMESTAMP_NTZ), 'YYYY-MM-DD HH24:MI:SS.FF3')`,
}

export async function pivotGroups({connection, source, filters, query, signal}: {
  connection: SnowflakeConnectionConfig
  source: DatabaseSource
  filters: Filter[]
  query: PivotQuery
  signal: AbortSignal
}): Promise<PivotGroups> {
  const {select, groupBy, orderBy} = buildPivotSql(query, PIVOT_DIALECT)
  const statement = source.kind === 'table'
    ? buildTableCountStatement(source.table, filters, select)
    : buildCountStatement(source.sql, filters, select)
  const result = await submit(connection, {...statement, text: `${statement.text}${groupBy}${orderBy} LIMIT ${query.limit + 1}`}, signal)
  const rows: unknown[][] = []
  for await (const chunk of readRows(connection, result, signal)) rows.push(...chunk)
  return toPivotGroups(rows, query)
}
