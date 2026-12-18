import {parentPort} from 'node:worker_threads'
import * as fs from 'node:fs'
import {DatabaseSync, type StatementSync} from 'node:sqlite'
import {buildInsertValues} from '../common/insert'
import {ONE_QUERY_AT_A_TIME} from '../common/queryErrorHints'
import {toColumnStats} from '../common/columnStats'
import {buildPivotSql, toPivotGroups, type PivotBucket, type PivotDialect, type PivotGroups, type PivotQuery} from '../common/pivot'
import type {ColumnStats, ColumnType, DatabaseQueryResult, DatabaseSource, DatabaseTableInfo, Filter, FilterOp, InsertValues, QueryColumn, QueryRow, QueryRowId, Sort, SqliteConnectionConfig, StatsColumn, TableRef} from '../common/types'

type Value = null | bigint | number | string | Uint8Array
type Row = Value[]
type Page = {limit: number, offset: number}
type Statement = {text: string, values: Value[]}

const MAX_ROW_INITIAL_LOAD = 1000
const MAX_ROW_LOAD_MORE = 10000
const STREAM_BATCH_SIZE = 5000
const BUSY_TIMEOUT_MS = 5000
const ROWID_ALIASES = ['rowid', '_rowid_', 'oid']

const FILTER_OPERATORS: Record<FilterOp, string> = {
  is_null: 'IS NULL',
  is_not_null: 'IS NOT NULL',
  eq: '=',
  gt: '>',
  lt: '<',
  gte: '>=',
  lte: '<=',
}

function open(connection: SqliteConnectionConfig, readOnly: boolean): DatabaseSync {
  // Opening a missing file for writing would silently create an empty database.
  if (!fs.existsSync(connection.file)) throw new Error(`${connection.file} doesn't exist.`)
  return new DatabaseSync(connection.file, {readOnly, timeout: BUSY_TIMEOUT_MS})
}

function withDatabase<T>(connection: SqliteConnectionConfig, readOnly: boolean, fn: (db: DatabaseSync) => T): T {
  const db = open(connection, readOnly)
  try {
    return fn(db)
  } finally {
    db.close()
  }
}

function prepare(db: DatabaseSync, text: string): StatementSync {
  const statement = db.prepare(text)
  statement.setReadBigInts(true)
  statement.setReturnArrays(true)
  return statement
}

function all(db: DatabaseSync, text: string, values: Value[] = []): Row[] {
  return prepare(db, text).all(...values) as unknown as Row[]
}

function quoteIdentifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`
}

function target(table: TableRef): string {
  return `${quoteIdentifier(table.schema)}.${quoteIdentifier(table.name)}`
}

// SQLite's type affinity rules, applied to the declared column type.
function declaredType(declared: string | null): ColumnType | null {
  if (declared === null || declared === '') return null
  const type = declared.toUpperCase()
  if (type.includes('INT')) return 'bigint'
  if (/CHAR|CLOB|TEXT|BLOB/.test(type)) return 'varchar'
  if (/REAL|FLOA|DOUB/.test(type)) return 'double'
  if (type.includes('BOOL')) return 'boolean'
  if (/DATE|TIME/.test(type)) return 'varchar'
  return 'double'
}

function fits(tpe: ColumnType, value: Value): boolean {
  if (value === null) return true
  switch (tpe) {
    case 'bigint':
      return typeof value === 'bigint'
    case 'double':
      return typeof value === 'bigint' || typeof value === 'number'
    case 'boolean':
      return value === 0n || value === 1n
    default:
      return true
  }
}

function inferType(values: Value[]): ColumnType {
  const present = values.filter((value) => value !== null)
  if (present.length === 0) return 'varchar'
  if (present.every((value) => typeof value === 'bigint')) return 'bigint'
  if (present.every((value) => typeof value === 'bigint' || typeof value === 'number')) return 'double'
  return 'varchar'
}

// A SQLite column can hold values of any type, so the declared type is used only when every value fits it.
function columnTypes(declared: (string | null)[], rows: Row[]): ColumnType[] {
  return declared.map((type, index) => {
    const values = rows.map((row) => row[index])
    const candidate = declaredType(type)
    return candidate !== null && values.every((value) => fits(candidate, value)) ? candidate : inferType(values)
  })
}

function hex(value: Uint8Array): string {
  return `\\x${Buffer.from(value).toString('hex')}`
}

function toNumberOrString(value: bigint): number | string {
  return Number.isSafeInteger(Number(value)) ? Number(value) : value.toString()
}

function toDisplayValue(value: Value, tpe: ColumnType): QueryRow['values'][number] {
  if (value === null) return value as unknown as string
  if (value instanceof Uint8Array) return hex(value)
  if (tpe === 'boolean' && (value === 0n || value === 1n)) return value === 1n ? 'true' : 'false'
  if (typeof value === 'bigint') return toNumberOrString(value)
  return value
}

function toRowIdValue(value: Value): unknown {
  if (typeof value === 'bigint') return toNumberOrString(value)
  if (value instanceof Uint8Array) return hex(value)
  return value
}

function toQueryRow(row: Row, types: ColumnType[], keyColumns: string[] | null): QueryRow {
  return {
    rowId: keyColumns === null ? null : Object.fromEntries(keyColumns.map((column, index) => [column, toRowIdValue(row[types.length + index])])),
    values: types.map((tpe, index) => toDisplayValue(row[index], tpe)),
  }
}

function charWidth(value: QueryRow['values'][number]): number {
  if (value === null || value === undefined) return 0
  const text = String(value)
  const newline = text.indexOf('\n')
  return newline === -1 ? text.length : newline
}

// Filter values arrive as text. Columns with a declared type convert text by their affinity, but computed columns have
// none, so numeric text is bound as a number to compare numerically.
function filterValue(value: string, declared: string | null | undefined): Value {
  if (declared == null && /^-?\d+(\.\d+)?([eE][-+]?\d+)?$/.test(value.trim())) return Number(value)
  return value
}

function buildWhereClause(filters: Filter[], alias: string, declared: Map<string, string | null>, values: Value[]): string {
  const conditions = filters.map((filter) => {
    const column = `${alias}.${quoteIdentifier(filter.name)}`
    if (filter.op === 'is_null' || filter.op === 'is_not_null') return `${column} ${FILTER_OPERATORS[filter.op]}`
    values.push(filterValue(filter.value ?? '', declared.get(filter.name)))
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
  return sql.trim().replace(/;(\s|--[^\n]*)*$/, '')
}

function declaredTypesOf(db: DatabaseSync, text: string): Map<string, string | null> {
  return new Map(prepare(db, text).columns().map((column) => [column.name, column.type]))
}

function buildStatement(db: DatabaseSync, sql: string, filters: Filter[], sorts: Sort[], page: Page | null): Statement {
  if (filters.length === 0 && sorts.length === 0 && page === null) return {text: sql.trim().replace(/;+$/, ''), values: []}
  const statement = stripTrailingSemicolon(sql)
  const values: Value[] = []
  const where = buildWhereClause(filters, 'q', filters.length > 0 ? declaredTypesOf(db, statement) : new Map(), values)
  const orderBy = buildOrderByClause(sorts, 'q')
  const limit = buildLimitClause(page, values)
  // The newlines keep a trailing line comment in the user's SQL from swallowing the closing parenthesis.
  return {text: `SELECT * FROM (\n${statement}\n) AS q${where}${orderBy}${limit}`, values}
}

function buildCountStatement(db: DatabaseSync, sql: string, filters: Filter[], select = 'count(*)'): Statement {
  const statement = stripTrailingSemicolon(sql)
  const values: Value[] = []
  const where = buildWhereClause(filters, 'q', filters.length > 0 ? declaredTypesOf(db, statement) : new Map(), values)
  return {text: `SELECT ${select} FROM (\n${statement}\n) AS q${where}`, values}
}

type TableColumn = {name: string, declared: string | null, notNull: boolean, defaultValue: string | null, primaryKey: number, hidden: number}

function tableColumns(db: DatabaseSync, table: TableRef): TableColumn[] {
  return all(db, `SELECT name, type, "notnull", dflt_value, pk, hidden FROM pragma_table_xinfo(?, ?) WHERE hidden IN (0, 2, 3)`, [table.name, table.schema])
    .map(([name, declared, notNull, defaultValue, primaryKey, hidden]) => ({
      name: String(name),
      declared: declared === null || declared === '' ? null : String(declared),
      notNull: notNull === 1n,
      defaultValue: defaultValue === null ? null : String(defaultValue),
      primaryKey: Number(primaryKey),
      hidden: Number(hidden),
    }))
}

function isView(db: DatabaseSync, table: TableRef): boolean {
  const [row] = all(db, `SELECT type FROM ${quoteIdentifier(table.schema)}.sqlite_schema WHERE name = ?`, [table.name])
  return row?.[0] === 'view'
}

// Ordinary tables are identified by their hidden rowid, which works even without a primary key. WITHOUT ROWID tables
// always have a primary key instead. A rowid alias is skipped when a real column already uses that name.
function findKeyColumns(db: DatabaseSync, table: TableRef, columns: TableColumn[]): string[] | null {
  if (isView(db, table)) return null
  const names = new Set(columns.map((column) => column.name.toLowerCase()))
  const alias = ROWID_ALIASES.find((candidate) => !names.has(candidate))
  if (alias !== undefined) {
    try {
      prepare(db, `SELECT ${alias} FROM ${target(table)} LIMIT 0`)
      return [alias]
    } catch {
      // A WITHOUT ROWID table has no rowid.
    }
  }
  const primaryKey = columns.filter((column) => column.primaryKey > 0).sort((a, b) => a.primaryKey - b.primaryKey).map((column) => column.name)
  return primaryKey.length > 0 ? primaryKey : null
}

function isRowidAlias(column: TableColumn, columns: TableColumn[]): boolean {
  return column.primaryKey === 1 && columns.filter((other) => other.primaryKey > 0).length === 1 && column.declared?.toUpperCase() === 'INTEGER'
}

function columnInfo(columns: TableColumn[]): Map<string, Pick<QueryColumn, 'nullable' | 'defaultValue' | 'generated'>> {
  return new Map(columns.map((column) => [column.name, {
    nullable: !column.notNull,
    defaultValue: column.hidden > 1 ? 'GENERATED ALWAYS' : isRowidAlias(column, columns) ? 'ROWID' : column.defaultValue,
    generated: column.hidden > 1,
  }]))
}

function readRows(statement: StatementSync, values: Value[], limit: number): Row[] {
  const rows: Row[] = []
  const iterator = statement.iterate(...values) as unknown as IterableIterator<Row>
  for (const row of iterator) {
    rows.push(row)
    if (rows.length >= limit) break
  }
  return rows
}

function count(db: DatabaseSync, statement: Statement): number | null {
  try {
    return Number(all(db, statement.text, statement.values)[0][0])
  } catch (error) {
    parentPort!.postMessage({type: 'report', source: 'Unable to count the rows', message: error instanceof Error ? error.message : String(error)})
    return null
  }
}

function pageAt(offset: number): {page: Page, maxRows: number} {
  const start = Math.max(0, Math.floor(offset))
  const maxRows = start === 0 ? MAX_ROW_INITIAL_LOAD : MAX_ROW_LOAD_MORE
  return {page: {limit: maxRows + 1, offset: start}, maxRows}
}

function readPage(
  db: DatabaseSync,
  statement: Statement,
  countStatement: () => Statement | null,
  keyColumns: string[] | null,
  maxRows: number,
  offset: number,
  info?: ReturnType<typeof columnInfo>,
): DatabaseQueryResult {
  const prepared = prepare(db, statement.text)
  const allColumns = prepared.columns()
  if (allColumns.length === 0) {
    prepared.run(...statement.values)
    return {columns: [], rows: [], hasMore: false, count: 0, keyColumns: null}
  }
  const rawRows = readRows(prepared, statement.values, maxRows + 1)
  const hasMore = rawRows.length > maxRows
  const pageRows = rawRows.slice(0, maxRows)
  const fields = allColumns.slice(0, allColumns.length - (keyColumns?.length ?? 0))
  const types = columnTypes(fields.map((field) => field.type), pageRows)
  const rows = pageRows.map((row) => toQueryRow(row, types, keyColumns))
  const countAll = countStatement()
  const total = !hasMore ? offset + pageRows.length : countAll !== null ? count(db, countAll) : null
  const columns: QueryColumn[] = fields.map((field, index) => ({
    name: field.name,
    tpe: types[index],
    maxCharWidthCount: rows.reduce((max, row) => Math.max(max, charWidth(row.values[index])), 0),
    ...info?.get(field.name),
  }))
  return {columns, rows, hasMore, count: total, keyColumns}
}

function loadTables({connection}: {connection: SqliteConnectionConfig}): DatabaseTableInfo[] {
  return withDatabase(connection, true, (db) =>
    all(db, `SELECT name, type FROM sqlite_schema WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name`)
      .map(([name, type]) => {
        const table = {schema: 'main', name: String(name)}
        return {
          ...table,
          kind: type === 'view' ? 'view' as const : 'table' as const,
          columns: tableColumns(db, table).map((column) => ({name: column.name, tpe: declaredType(column.declared) ?? 'varchar'})),
        }
      }),
  )
}

// SQLite prepares only the first statement and ignores the rest, whose text is what follows sourceSQL.
function hasMoreStatements(db: DatabaseSync, sql: string): boolean {
  let first: StatementSync
  try {
    first = db.prepare(sql)
  } catch {
    return false
  }
  if (!sql.startsWith(first.sourceSQL)) return false
  try {
    db.prepare(sql.slice(first.sourceSQL.length))
    return true
  } catch (error) {
    return (error as {code?: string}).code !== 'ERR_INVALID_ARG_VALUE'
  }
}

function runQuery({connection, sql, filters = [], sorts = [], offset = 0, readOnly = true}: {
  connection: SqliteConnectionConfig
  sql: string
  filters?: Filter[]
  sorts?: Sort[]
  offset?: number
  readOnly?: boolean
}): DatabaseQueryResult {
  const {page, maxRows} = pageAt(offset)
  return withDatabase(connection, readOnly, (db) => {
    if (hasMoreStatements(db, sql)) throw new Error(ONE_QUERY_AT_A_TIME)
    return readPage(
      db,
      buildStatement(db, sql, filters, sorts, page.offset === 0 ? null : page),
      () => page.offset === 0 ? buildCountStatement(db, sql, filters) : null,
      null,
      maxRows,
      page.offset,
    )
  })
}

function buildTableStatement(table: TableRef, columns: TableColumn[], keyColumns: string[], filters: Filter[], sorts: Sort[], page: Page | null): Statement {
  const values: Value[] = []
  const declared = new Map(columns.map((column) => [column.name, column.declared]))
  const keys = keyColumns.map((column) => `, t.${quoteIdentifier(column)}`).join('')
  const where = buildWhereClause(filters, 't', declared, values)
  const orderBy = sorts.length > 0
    ? buildOrderByClause(sorts, 't')
    : keyColumns.length > 0 ? ` ORDER BY ${keyColumns.map((column) => `t.${quoteIdentifier(column)}`).join(', ')}` : ''
  const limit = buildLimitClause(page, values)
  return {text: `SELECT t.*${keys} FROM ${target(table)} AS t${where}${orderBy}${limit}`, values}
}

function buildTableCountStatement(table: TableRef, columns: TableColumn[], filters: Filter[], select = 'count(*)'): Statement {
  const values: Value[] = []
  const where = buildWhereClause(filters, 't', new Map(columns.map((column) => [column.name, column.declared])), values)
  return {text: `SELECT ${select} FROM ${target(table)} AS t${where}`, values}
}

function viewTable({connection, table, filters = [], sorts = [], offset = 0}: {
  connection: SqliteConnectionConfig
  table: TableRef
  filters?: Filter[]
  sorts?: Sort[]
  offset?: number
}): DatabaseQueryResult {
  const {page, maxRows} = pageAt(offset)
  return withDatabase(connection, true, (db) => {
    const columns = tableColumns(db, table)
    const keyColumns = findKeyColumns(db, table, columns)
    return readPage(
      db,
      buildTableStatement(table, columns, keyColumns ?? [], filters, sorts, page),
      () => page.offset === 0 ? buildTableCountStatement(table, columns, filters) : null,
      keyColumns,
      maxRows,
      page.offset,
      page.offset === 0 ? columnInfo(columns) : undefined,
    )
  })
}

function toStoredValue(value: string | null, declared: string | null): string | number | null {
  if (value !== null && declaredType(declared) === 'boolean') {
    if (/^(true|t)$/i.test(value.trim())) return 1
    if (/^(false|f)$/i.test(value.trim())) return 0
  }
  return value
}

function returnedRow(statement: StatementSync, row: Row, columns: TableColumn[], keyColumns: string[]): QueryRow {
  const declared = new Map(columns.map((column) => [column.name, column.declared]))
  const fields = statement.columns().slice(0, row.length - keyColumns.length)
  const types = fields.map((field, index) => {
    const candidate = declaredType(declared.get(field.name) ?? null)
    return candidate !== null && fits(candidate, row[index]) ? candidate : inferType([row[index]])
  })
  return toQueryRow(row, types, keyColumns)
}

function inTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN')
  try {
    const result = fn()
    db.exec('COMMIT')
    return result
  } catch (error) {
    try {
      db.exec('ROLLBACK')
    } catch {
      // SQLite already rolled back when the statement failed.
    }
    throw error
  }
}

function requireOneRow(changed: number, action: string): void {
  if (changed === 1) return
  throw new Error(changed === 0
    ? 'The row no longer exists. It may have been changed or deleted since it was loaded.'
    : `The ${action} matched ${changed} rows instead of one, so it was rolled back.`)
}

function updateCell({connection, table, column, rowId, value}: {
  connection: SqliteConnectionConfig
  table: TableRef
  column: string
  rowId: QueryRowId
  value: string | null
}): QueryRow {
  const keyColumns = Object.keys(rowId)
  if (keyColumns.length === 0) throw new Error('This row can\'t be edited because its table has no rowid or primary key.')
  return withDatabase(connection, false, (db) => {
    const columns = tableColumns(db, table)
    const declared = columns.find((candidate) => candidate.name === column)?.declared ?? null
    const where = keyColumns.map((key) => `${quoteIdentifier(key)} = ?`).join(' AND ')
    const keys = keyColumns.map((key) => `, ${quoteIdentifier(key)}`).join('')
    const statement = prepare(db, `UPDATE ${target(table)} SET ${quoteIdentifier(column)} = ? WHERE ${where} RETURNING *${keys}`)
    return inTransaction(db, () => {
      const rows = statement.all(toStoredValue(value, declared), ...keyColumns.map((key) => rowId[key])) as unknown as Row[]
      requireOneRow(rows.length, 'update')
      return returnedRow(statement, rows[0], columns, keyColumns)
    })
  })
}

function insertRow({connection, table, values}: {
  connection: SqliteConnectionConfig
  table: TableRef
  values: InsertValues
}): QueryRow {
  return withDatabase(connection, false, (db) => {
    const columns = tableColumns(db, table)
    const keyColumns = findKeyColumns(db, table, columns) ?? []
    const declared = new Map(columns.map((column) => [column.name, column.declared]))
    const {columns: names, expressions, params} = buildInsertValues(values, 'CURRENT_TIMESTAMP', () => '?')
    const keys = keyColumns.map((key) => `, ${quoteIdentifier(key)}`).join('')
    const insert = names.length === 0
      ? `INSERT INTO ${target(table)} DEFAULT VALUES`
      : `INSERT INTO ${target(table)} (${names.map(quoteIdentifier).join(', ')}) VALUES (${expressions.join(', ')})`
    const statement = prepare(db, `${insert} RETURNING *${keys}`)
    const bound = names.filter((name) => values[name] === null || typeof values[name] !== 'object').map((name, index) => toStoredValue(params[index], declared.get(name) ?? null))
    const [row] = statement.all(...bound) as unknown as Row[]
    return returnedRow(statement, row, columns, keyColumns)
  })
}

function deleteRow({connection, table, rowId}: {
  connection: SqliteConnectionConfig
  table: TableRef
  rowId: QueryRowId
}): null {
  const keyColumns = Object.keys(rowId)
  if (keyColumns.length === 0) throw new Error('This row can\'t be deleted because its table has no rowid or primary key.')
  return withDatabase(connection, false, (db) => {
    const where = keyColumns.map((key) => `${quoteIdentifier(key)} = ?`).join(' AND ')
    const statement = prepare(db, `DELETE FROM ${target(table)} WHERE ${where}`)
    inTransaction(db, () => requireOneRow(Number(statement.run(...keyColumns.map((key) => rowId[key])).changes), 'delete'))
    return null
  })
}

// Streamed rows use the same text format as Postgres streams so downloads, exports, and copies treat both alike.
function toStreamText(value: Value, tpe: ColumnType, column: string, rowNumber: number): string | null {
  if (value === null) return null
  if (!fits(tpe, value)) {
    throw new Error(`Row ${rowNumber.toLocaleString()} has "${String(value)}" in the ${tpe} column "${column}". Cast the column in a query to read it as text.`)
  }
  if (value instanceof Uint8Array) return hex(value)
  if (tpe === 'boolean') return value === 1n ? 't' : 'f'
  return String(value)
}

function streamRows(
  {connection, source, filters, sorts, page = null}: {connection: SqliteConnectionConfig, source: DatabaseSource, filters: Filter[], sorts: Sort[], page?: Page | null},
  send: (message: {type: 'columns', columns: {name: string, tpe: ColumnType}[]} | {type: 'rows', rows: (string | null)[][]}) => void,
): null {
  return withDatabase(connection, true, (db) => {
    const statement = source.kind === 'table'
      ? (() => {
        const columns = tableColumns(db, source.table)
        return buildTableStatement(source.table, columns, [], filters, sorts, page)
      })()
      : buildStatement(db, source.sql, filters, sorts, page)
    const prepared = prepare(db, statement.text)
    const fields = prepared.columns()
    const iterator = prepared.iterate(...statement.values) as unknown as IterableIterator<Row>
    let types: ColumnType[] | null = null
    let done = 0
    let batch: Row[] = []
    const flush = (): void => {
      if (types === null) {
        types = columnTypes(fields.map((field) => field.type), batch)
        send({type: 'columns', columns: fields.map((field, index) => ({name: field.name, tpe: types![index]}))})
      }
      const rows = batch.map((row) => {
        done++
        return types!.map((tpe, index) => toStreamText(row[index], tpe, fields[index].name, done))
      })
      batch = []
      if (rows.length > 0) send({type: 'rows', rows})
    }
    for (const row of iterator) {
      batch.push(row)
      if (batch.length >= STREAM_BATCH_SIZE) flush()
    }
    flush()
    return null
  })
}

// SUM fails when an integer sum overflows 64 bits, so it's retried with TOTAL, which sums as floating point.
function aggregateColumns({connection, source, filters, columns}: {connection: SqliteConnectionConfig, source: DatabaseSource, filters: Filter[], columns: StatsColumn[]}): ColumnStats[] {
  return withDatabase(connection, true, (db) => {
    const aggregate = (sum: string): ColumnStats[] => {
      const select = columns
        .map(({name}) => [sum, 'MIN', 'MAX'].map((fn) => `${fn}(${quoteIdentifier(name)})`).join(', '))
        .join(', ')
      const statement = source.kind === 'table'
        ? buildTableCountStatement(source.table, tableColumns(db, source.table), filters, select)
        : buildCountStatement(db, source.sql, filters, select)
      return toColumnStats(all(db, statement.text, statement.values)[0], columns)
    }
    try {
      return aggregate('SUM')
    } catch (error) {
      if (!(error instanceof Error && /integer overflow/i.test(error.message))) throw error
      return aggregate('TOTAL')
    }
  })
}

function sqliteBucket(column: string, bucket: PivotBucket): string {
  switch (bucket) {
    case 'day': return `date(${column})`
    case 'week': return `date(${column}, 'weekday 0', '-6 days')`
    case 'month': return `strftime('%Y-%m-01', ${column})`
    case 'quarter': return `printf('%s-%02d-01', strftime('%Y', ${column}), (CAST(strftime('%m', ${column}) AS INTEGER) - 1) / 3 * 3 + 1)`
    case 'year': return `strftime('%Y-01-01', ${column})`
  }
}

function pivotGroups({connection, source, filters, query}: {connection: SqliteConnectionConfig, source: DatabaseSource, filters: Filter[], query: PivotQuery}): PivotGroups {
  return withDatabase(connection, true, (db) => {
    const run = (sum: string): PivotGroups => {
      const dialect: PivotDialect = {
        quote: quoteIdentifier,
        bucket: sqliteBucket,
        timestampText: (column) => column,
        measure: (measure, column) => (measure.kind === 'sum' ? `${sum}(${column})` : null),
      }
      const {select, groupBy, orderBy} = buildPivotSql(query, dialect)
      const statement = source.kind === 'table'
        ? buildTableCountStatement(source.table, tableColumns(db, source.table), filters, select)
        : buildCountStatement(db, source.sql, filters, select)
      return toPivotGroups(all(db, `${statement.text}${groupBy}${orderBy} LIMIT ${query.limit + 1}`, statement.values), query)
    }
    try {
      return run('SUM')
    } catch (error) {
      if (!(error instanceof Error && /integer overflow/i.test(error.message))) throw error
      return run('TOTAL')
    }
  })
}

function describeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  if (/readonly database|unable to open database file/i.test(message)) {
    return `${message}\n\nSuperintendent may not have access to the folder that contains this database. Edit the database, choose its file again, and allow access to its folder.`
  }
  return message
}

const handlers = {loadTables, runQuery, viewTable, updateCell, insertRow, deleteRow, aggregateColumns, pivotGroups}

export type SqliteOperation = keyof typeof handlers | 'streamRows'

parentPort!.on('message', ({op, params, ack}: {op: SqliteOperation, params: any, ack: SharedArrayBuffer}) => {
  const flag = new Int32Array(ack)
  // Each batch waits until the database process has handled the previous one, so large streams don't pile up in memory.
  const send = (message: unknown): void => {
    parentPort!.postMessage(message)
    Atomics.wait(flag, 0, 0)
    Atomics.store(flag, 0, 0)
  }
  try {
    const value = op === 'streamRows' ? streamRows(params, send) : (handlers[op] as (params: any) => unknown)(params)
    parentPort!.postMessage({type: 'result', value})
  } catch (error) {
    const errcode = (error as {errcode?: unknown}).errcode
    parentPort!.postMessage({type: 'error', message: describeError(error), code: typeof errcode === 'number' ? `SQLITE_${errcode}` : undefined})
  }
})
