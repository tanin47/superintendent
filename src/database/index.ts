import * as Sentry from '@sentry/electron/utility';
import {MessageEvent, MessagePortMain} from 'electron';
import {errorDetails} from '../common/errorDetails'
import {reportError} from './errorReporting'
import {DuckDBAppender, DuckDBArrayType, DuckDBConnection, DuckDBInstance, DuckDBResultReader, DuckDBTimestampValue, DuckDBTypeId, timestampValue} from "@duckdb/node-api";
import {CSV_DELIMITERS, delimiterLabel, detectEncoding, gb18030Pairs, isParquetFile, looksLikeChinese, NOT_A_CSV, type CsvEncoding, type CsvImportOptions} from "../common/csv";
import {redactSecrets} from "../common/redact";
import * as fs from "node:fs";
import {once} from "node:events";
import {finished} from "node:stream/promises";
import {CsvError, Parser} from "csv-parse";
import {checkAgentQuery} from "./agentQuery";
import {ONE_QUERY_AT_A_TIME} from "../common/queryErrorHints";
import {getRandomName} from "./randomName";
import {toColumnStats} from "../common/columnStats";
import {toChartValue, type ChartRows, type ChartValue} from "../common/chart";
import {buildPivotSql, toPivotGroups, type PivotDialect, type PivotGroups, type PivotQuery} from "../common/pivot";
import {ClipboardContent, ColumnStats, ColumnType, CopySelection, CsvExportResult, CsvExportSource, Filter, FilterOp, InsertValues, DatabaseConnection, DatabaseSource, QueryColumn, QueryResult, QueryResultType, QueryRow, QueryRowId, Sort, StatsColumn, PROJECT_FILE_VERSION, ProjectManifest} from "../common/types";
import * as path from "node:path";
import * as os from "node:os";
import * as remote from "./remote";
import {buildInsertValues} from "../common/insert";
import {ClipboardBuilder, selectColumns} from "./clipboard";

Sentry.init();

console.log('The database process is starting...')

interface ColumnDetectionResult {
  columns: QueryColumn[]
  dateFormat: string
  timestampFormat: string
}

let instance: DuckDBInstance | null = null
let connection: DuckDBConnection | null = null
let port: MessagePortMain | null = null
let ready: Promise<void> = Promise.resolve()

process.parentPort.on('message', (e) => {
  void handleMethodCall(e)
})

async function handleMethodCall(e: MessageEvent): Promise<void> {
  const data = e.data
  // Messages are handled concurrently, so the ones after initialize wait for the database to exist.
  if (data.method === 'initialize') ready = initialize(e.ports)
  else await ready.catch(() => undefined)
  switch (data.method) {
    case 'initialize':
      await reply(data, async () => { await ready; return null })
      break
    case 'importCsv':
      await reply(data, () => importCsv(data.params))
      break
    case 'queryTable':
      await reply(data, () => queryTable(data.params))
      break
    case 'runQuery':
      await reply(data, () => runQuery(data.params))
      break
    case 'updateCell':
      await reply(data, () => updateCell(data.params))
      break
    case 'insertRow':
      await reply(data, () => insertRow(data.params))
      break
    case 'deleteRow':
      await reply(data, () => deleteRow(data.params))
      break
    case 'renameTable':
      await reply(data, () => renameTable(data.params))
      break
    case 'deleteTable':
      await reply(data, () => deleteTable(data.params))
      break
    case 'loadMore':
      await reply(data, () => loadMore(data.params))
      break
    case 'database.loadTables':
      await reply(data, () => remote.loadTables(data.params))
      break
    case 'database.runQuery':
      await reply(data, () => remote.runQuery(data.params))
      break
    case 'database.viewTable':
      await reply(data, () => remote.viewTable(data.params))
      break
    case 'database.updateCell':
      await reply(data, () => remote.updateCell(data.params))
      break
    case 'database.insertRow':
      await reply(data, () => remote.insertRow(data.params))
      break
    case 'database.deleteRow':
      await reply(data, () => remote.deleteRow(data.params))
      break
    case 'database.download':
      await reply(data, () => downloadFromDatabase(data.id, data.params))
      break
    case 'exportCsv':
      await reply(data, () => exportCsv(data.id, data.params))
      break
    case 'copyCells':
      await reply(data, () => copyCells(data.id, data.params))
      break
    case 'aggregateColumns':
      await reply(data, () => aggregateColumns(data.params))
      break
    case 'chartRows':
      await reply(data, () => chartRows(data.params))
      break
    case 'pivotGroups':
      await reply(data, () => pivotGroups(data.params))
      break
    case 'saveProject':
      await reply(data, () => saveProject(data.params))
      break
    case 'loadProject':
      await reply(data, () => loadProject(data.params))
      break
    case 'cancelJob':
      await reply(data, async () => { jobs.get(data.params.jobId)?.abort(); return null })
      break
    default:
      await reply(data, async () => {
        throw new Error(`Unknown method: ${data.method}`)
      })
      break
  }
}

async function reply({id, method, params}: {id: number, method: string, params?: {reportErrors?: boolean} | null}, fn: () => Promise<unknown>): Promise<void> {
  try {
    port!.postMessage({id, result: await fn()})
  } catch (error) {
    if (params?.reportErrors !== false) reportError(`Failed to run ${method}`, error)
    port!.postMessage({id, error: error instanceof Error ? error.message : String(error), details: errorDetails(error)})
  }
}

async function initialize(ports: readonly MessagePortMain[]): Promise<void> {
  port = ports[0]
  console.log('Received a port from the main process', port)

  instance = await DuckDBInstance.create(':memory:');
  connection = await instance.connect();
  console.log('The database is initialized')
}

function quoteIdentifier(name: string): string {
  return `"${name.replaceAll('"', '""')}"`
}

function quoteString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`
}

async function importCsv(options: CsvImportOptions): Promise<QueryResult> {
  const tableName = options.replaceTableName ?? await getUniqueTableName(sanitizeName(path.parse(options.path).name))
  if (isParquetFile(options.path)) return await importParquet(options.path, tableName, options.replaceTableName !== null)

  const encoding = await detectFileEncoding(options.path)
  try {
    return await importCsvAs(options, tableName, encoding)
  } catch (error) {
    // Only the start of the file is checked for its encoding, so text that isn't UTF-8 can still show up further down.
    if (encoding !== 'utf-8' || !isInvalidUnicodeError(error)) throw error
    return await importCsvAs(options, tableName, 'gb18030')
  }
}

function isInvalidUnicodeError(error: unknown): boolean {
  return error instanceof Error && error.message.includes('Invalid unicode')
}

// DuckDB can't read GB18030, so the file is converted to UTF-8 first. A file that isn't GB18030 is read as Latin-1.
async function importCsvAs(options: CsvImportOptions, tableName: string, encoding: CsvEncoding): Promise<QueryResult> {
  if (encoding !== 'gb18030') return await importCsvFile(options, tableName, encoding)
  const utf8Path = temporaryPath(options.path, 'utf8.csv')
  try {
    if (!await convertGb18030ToUtf8(options.path, utf8Path)) return await importCsvFile(options, tableName, 'latin-1')
    return await importCsvFile({...options, path: utf8Path}, tableName, 'utf-8')
  } finally {
    await fs.promises.rm(utf8Path, {force: true})
  }
}

async function convertGb18030ToUtf8(source: string, target: string): Promise<boolean> {
  const decoder = new TextDecoder('gb18030', {fatal: true})
  const output = fs.createWriteStream(target)
  const pairs = {total: 0, common: 0}
  try {
    for await (const chunk of fs.createReadStream(source, {highWaterMark: 1024 * 1024})) {
      const bytes = chunk as Buffer
      const chunkPairs = gb18030Pairs(bytes)
      pairs.total += chunkPairs.total
      pairs.common += chunkPairs.common
      if (!output.write(decoder.decode(bytes, {stream: true}))) await once(output, 'drain')
    }
    output.write(decoder.decode())
    return looksLikeChinese(pairs)
  } catch (error) {
    if (error instanceof TypeError) return false
    throw error
  } finally {
    output.end()
    await finished(output)
  }
}

async function importCsvFile(options: CsvImportOptions, tableName: string, encoding: DuckDbEncoding): Promise<QueryResult> {
  const detectionResult = await detectColumns(options.path, options.withHeader, options.delimiter, options.autoDetectTypes, encoding)
  const columnsParam = `{${detectionResult.columns.map((c) => `'${c.name}': '${c.tpe}'`).join(', ')}}`

  const readCsvOptions = [
    quoteString(options.path),
    `delim = '${options.delimiter}'`,
    `header = ${options.withHeader}`,
    `columns = ${columnsParam}`,
    'escape = \'"\'',
    // We already do sniff_csv. We don't need to do auto detection again.
    'auto_detect = false',
    'null_padding = true',
    // Avoid the error: The parallel scanner does not support null_padding in conjunction with quoted new lines. Please disable the parallel csv reader with parallel=false
    // This is not testable.
    'parallel = false',
    'strict_mode=false'
    // TODO: Ignoring error doesn't work well with multiline rows. No idea why. We should make it work some day.
    // 'ignore_errors = true'
    // `rejects_table = '${rejectsTable}'`
  ]
  if (detectionResult.dateFormat) {
    readCsvOptions.push(`dateformat = '${detectionResult.dateFormat}'`)
  }
  if (detectionResult.timestampFormat) {
    readCsvOptions.push(`timestampformat = '${detectionResult.timestampFormat}'`)
  }

  const create = options.replaceTableName !== null ? 'CREATE OR REPLACE TABLE' : 'CREATE TABLE'
  await connection!.run(`${create} ${quoteIdentifier(tableName)} AS SELECT *, ${SUPER_ID_SELECT} FROM read_csv(${[...readCsvOptions, `encoding = '${encoding}'`].join(', ')})`)
  await removeLastNullLine(tableName, detectionResult.columns)
  await detectAndChangeMoreColumns(tableName)
  if (options.autoDetectTypes) await convertThousandsSeparatedColumns(tableName)

  return await queryAllFromTable(tableName, 'csv', [], [])
}

async function detectFileEncoding(filePath: string): Promise<CsvEncoding> {
  const file = await fs.promises.open(filePath, 'r')
  try {
    const buffer = Buffer.alloc(64 * 1024)
    const {bytesRead} = await file.read(buffer, 0, buffer.length, 0)
    const encoding = detectEncoding(buffer.subarray(0, bytesRead))
    if (encoding === null) throw new Error(NOT_A_CSV)
    return encoding
  } finally {
    await file.close()
  }
}

type DuckDbEncoding = Exclude<CsvEncoding, 'gb18030'>

const NODE_ENCODINGS: Record<DuckDbEncoding, BufferEncoding> = {'utf-8': 'utf8', 'utf-16': 'utf16le', 'latin-1': 'latin1'}

async function importParquet(filePath: string, tableName: string, replace: boolean): Promise<QueryResult> {
  const source = `read_parquet(${quoteString(filePath)})`
  const reader = await connection!.runAndReadAll(`SELECT * FROM ${source} LIMIT 0`)
  const originalNames = reader.columnNames()
  const names = uniqueColumnNames(originalNames)
  const columns = originalNames.map((name, index) => `${quoteIdentifier(name)} AS ${quoteIdentifier(names[index])}`)
  const create = replace ? 'CREATE OR REPLACE TABLE' : 'CREATE TABLE'
  await connection!.run(`${create} ${quoteIdentifier(tableName)} AS SELECT ${columns.join(', ')}, ${SUPER_ID_SELECT} FROM ${source}`)
  return await queryAllFromTable(tableName, 'csv', [], [])
}

const SUPER_ID_COLUMN = '_super_id'
const SUPER_ID_SELECT = `row_number() OVER () - 1 AS ${quoteIdentifier(SUPER_ID_COLUMN)}`
const SUPER_ID_PATTERN = /^_super_id(_\d+)?$/i

const MAX_ROW_INITIAL_LOAD = 1000
const MAX_ROW_LOAD_MORE = 10000

const WORKSPACE_ALIAS = 'super_workspace_file'
const WORKSPACE_SCHEMA = 'super_workspace'

function workspaceTableNames(manifest: ProjectManifest): string[] {
  return [...manifest.tables.map((table) => table.name), ...manifest.queries.map((query) => query.name)]
}

async function currentDatabase(): Promise<string> {
  const reader = await connection!.runAndReadAll('SELECT current_database()')
  return String(reader.getRows()[0][0])
}

async function saveProject({path: filePath, manifest}: {path: string, manifest: ProjectManifest}): Promise<null> {
  const tempPath = temporaryPath(filePath, 'tmp')
  const memory = quoteIdentifier(await currentDatabase())
  const ws = quoteIdentifier(WORKSPACE_ALIAS)
  fs.rmSync(tempPath, {force: true})
  fs.rmSync(`${tempPath}.wal`, {force: true})
  await connection!.run(`DETACH DATABASE IF EXISTS ${ws}`)
  await connection!.run(`ATTACH ${quoteString(tempPath)} AS ${ws}`)
  try {
    for (const name of workspaceTableNames(manifest)) {
      await connection!.run(`CREATE TABLE ${ws}.main.${quoteIdentifier(name)} AS SELECT * FROM ${memory}.main.${quoteIdentifier(name)}`)
    }
    await connection!.run(`CREATE SCHEMA ${ws}.${WORKSPACE_SCHEMA}`)
    await connection!.run(`CREATE TABLE ${ws}.${WORKSPACE_SCHEMA}.manifest (manifest VARCHAR)`)
    await connection!.run(`INSERT INTO ${ws}.${WORKSPACE_SCHEMA}.manifest VALUES ($1)`, [JSON.stringify(manifest)])
    await connection!.run(`DETACH DATABASE ${ws}`)
    await moveIntoPlace(tempPath, filePath)
  } catch (error) {
    await connection!.run(`DETACH DATABASE IF EXISTS ${ws}`)
    fs.rmSync(tempPath, {force: true})
    fs.rmSync(`${tempPath}.wal`, {force: true})
    throw error
  }
  return null
}

async function loadProject({path: filePath}: {path: string}): Promise<ProjectManifest> {
  if (!fs.existsSync(filePath)) throw new Error(`${filePath} doesn't exist.`)
  const memory = quoteIdentifier(await currentDatabase())
  const ws = quoteIdentifier(WORKSPACE_ALIAS)
  await connection!.run(`DETACH DATABASE IF EXISTS ${ws}`)
  try {
    await connection!.run(`ATTACH ${quoteString(filePath)} AS ${ws} (READ_ONLY)`)
  } catch {
    throw invalidProjectError(filePath)
  }
  try {
    const manifest = await readProjectManifest(filePath)
    const existing = await connection!.runAndReadAll(
      `SELECT table_name FROM duckdb_tables() WHERE database_name = current_database() AND schema_name = 'main'`,
    )
    await connection!.run('BEGIN TRANSACTION')
    try {
      for (const [name] of existing.getRows()) {
        await connection!.run(`DROP TABLE ${memory}.main.${quoteIdentifier(String(name))}`)
      }
      const tableNames = new Set(manifest.tables.map((table) => table.name))
      for (const name of workspaceTableNames(manifest)) {
        const source = `${ws}.main.${quoteIdentifier(name)}`
        const select = await workspaceTableSelect(name, tableNames.has(name))
        await connection!.run(`CREATE TABLE ${memory}.main.${quoteIdentifier(name)} AS SELECT ${select} FROM ${source}`)
      }
      await connection!.run('COMMIT')
    } catch (error) {
      await connection!.run('ROLLBACK')
      throw error
    }
    return manifest
  } finally {
    await connection!.run(`DETACH DATABASE IF EXISTS ${ws}`)
  }
}

function invalidProjectError(filePath: string): Error {
  return new Error(`${filePath} was saved by an older version of Superintendent, which isn't supported anymore. Open it in the older Superintendent, then move its queries and CSVs over by hand.`)
}

async function workspaceTableSelect(name: string, isTable: boolean): Promise<string> {
  if (!isTable) return '*'
  if (await hasColumn(WORKSPACE_ALIAS, name, SUPER_ID_COLUMN)) return `* EXCLUDE (${quoteIdentifier(SUPER_ID_COLUMN)}), ${quoteIdentifier(SUPER_ID_COLUMN)}`
  return `*, ${SUPER_ID_SELECT}`
}

async function readProjectManifest(filePath: string): Promise<ProjectManifest> {
  let manifest: ProjectManifest
  try {
    const reader = await connection!.runAndReadAll(`SELECT manifest FROM ${quoteIdentifier(WORKSPACE_ALIAS)}.${WORKSPACE_SCHEMA}.manifest`)
    manifest = JSON.parse(String(reader.getRows()[0][0]))
  } catch {
    throw invalidProjectError(filePath)
  }
  if (typeof manifest.version !== 'number' || !Array.isArray(manifest.tables) || !Array.isArray(manifest.queries)) {
    throw invalidProjectError(filePath)
  }
  if (manifest.version > PROJECT_FILE_VERSION) {
    throw new Error(`${filePath} was saved by a newer version of Superintendent. Please update Superintendent to open it.`)
  }
  return manifest
}

async function hasColumn(database: string, table: string, column: string): Promise<boolean> {
  const reader = await connection!.runAndReadAll(
    `SELECT 1 FROM duckdb_columns() WHERE database_name = $1 AND schema_name = 'main' AND table_name = $2 AND column_name = $3`,
    [database, table, column],
  )
  return reader.currentRowCount > 0
}

async function deleteTable({name}: {name: string}): Promise<null> {
  await connection!.run(`DROP TABLE ${quoteIdentifier(name)}`)
  return null
}

async function renameTable({from, to}: {from: string, to: string}): Promise<null> {
  await connection!.run(`ALTER TABLE ${quoteIdentifier(from)} RENAME TO ${quoteIdentifier(to)}`)
  return null
}

async function updateCell({table, column, rowId, value}: {table: string, column: string, rowId: QueryRowId, value: string | null}): Promise<QueryRow> {
  const reader = await connection!.runAndReadAll(
    `UPDATE ${quoteIdentifier(table)} SET ${quoteIdentifier(column)} = $1 WHERE ${quoteIdentifier(SUPER_ID_COLUMN)} = $2 RETURNING *`,
    [value, rowId[SUPER_ID_COLUMN]],
  )
  const rows = toQueryRows(reader)
  if (rows.length !== 1) throw new Error('The row no longer exists. It may have been deleted since it was loaded.')
  return rows[0]
}

async function insertRow({table, values}: {table: string, values: InsertValues}): Promise<QueryRow> {
  const {columns, expressions, params} = buildInsertValues(values, `timezone('UTC', now())`)
  const target = quoteIdentifier(table)
  const superId = quoteIdentifier(SUPER_ID_COLUMN)
  const names = [superId, ...columns.map(quoteIdentifier)].join(', ')
  const placeholders = [`(SELECT coalesce(max(${superId}), -1) + 1 FROM ${target})`, ...expressions].join(', ')
  const reader = await connection!.runAndReadAll(`INSERT INTO ${target} (${names}) VALUES (${placeholders}) RETURNING *`, params)
  return toQueryRows(reader)[0]
}

async function deleteRow({table, rowId}: {table: string, rowId: QueryRowId}): Promise<null> {
  await connection!.run('BEGIN TRANSACTION')
  try {
    const result = await connection!.run(
      `DELETE FROM ${quoteIdentifier(table)} WHERE ${quoteIdentifier(SUPER_ID_COLUMN)} = $1`,
      [rowId[SUPER_ID_COLUMN]],
    )
    if (result.rowsChanged !== 1) {
      throw new Error(result.rowsChanged === 0
        ? 'The row no longer exists. It may have been deleted since it was loaded.'
        : `The delete matched ${result.rowsChanged} rows instead of one, so it was rolled back.`)
    }
    await connection!.run('COMMIT')
  } catch (error) {
    await connection!.run('ROLLBACK').catch((rollbackError) => reportError('Failed to roll back', rollbackError))
    throw error
  }
  return null
}

function hideSuperIdCandidates(message: string): string {
  return message.replace(/\nCandidate bindings: ([^\n]*)/, (_, list: string) => {
    const candidates = list.match(/"(?:[^"]|"")*"/g) ?? []
    const visible = candidates.filter((candidate) => !SUPER_ID_PATTERN.test(candidate.slice(1, -1).split('.').pop()!))
    return visible.length > 0 ? `\nCandidate bindings: ${visible.join(', ')}` : ''
  })
}

// DuckDB quotes the line around an error, so an error on the first line shows the CREATE TABLE that wraps the user's
// query, or the end of it after "..." when the line is long. The user's line starts right after it.
function hideCreatePrefix(message: string, prefix: string): string {
  return message.replace(/\nLINE 1: (\.\.\.)?([^\n]*)\n( *)\^/, (match, ellipsis: string | undefined, text: string, spaces: string) => {
    const hidden = ellipsis
      ? Array.from({length: prefix.length - 1}, (_, index) => prefix.slice(index)).find((suffix) => text.startsWith(suffix))
      : text.startsWith(prefix) ? prefix : undefined
    const width = hidden === undefined ? 0 : hidden.length + (ellipsis?.length ?? 0)
    if (hidden === undefined || spaces.length < width) return match
    return `\nLINE 1: ${text.slice(hidden.length)}\n${spaces.slice(width)}^`
  })
}

// Unparseable SQL counts as one statement so that running it reports the usual error.
async function countStatements(sql: string): Promise<number> {
  try {
    return (await connection!.extractStatements(sql)).count
  } catch {
    return 1
  }
}

async function runQuery({sql,replaceTableName, fromAgent = false}: {sql: string, replaceTableName: string | null, fromAgent?: boolean}): Promise<QueryResult> {
  const statement = sql.trim().replace(/;+$/, '')
  if (fromAgent) await checkAgentQuery(connection!, statement)
  const count = await countStatements(statement)
  if (count > 1) throw new Error(ONE_QUERY_AT_A_TIME)
  const tableName = replaceTableName ?? await getUniqueTableName(getRandomName())
  const prefix = `${replaceTableName !== null ? 'CREATE OR REPLACE TABLE' : 'CREATE TABLE'} ${quoteIdentifier(tableName)} AS `
  try {
    await connection!.run(`${prefix}${statement}`)
  } catch (error) {
    if (error instanceof Error && error.message.includes('CREATE TABLE AS requires a SELECT clause')) {
      throw new Error('Only queries that return rows (e.g. SELECT, WITH, PIVOT, DESCRIBE) can run here. To change data, edit the cells in the table.')
    }
    if (error instanceof Error) error.message = hideCreatePrefix(hideSuperIdCandidates(error.message), prefix)
    throw error
  }
  await dropSuperIdColumns(tableName)
  return await queryAllFromTable(tableName, 'query', [], [])
}

// A query like `SELECT * FROM a JOIN b` copies each table's id, and DuckDB renames the duplicates to _super_id_1, _super_id_2, ...
async function dropSuperIdColumns(table: string): Promise<void> {
  const reader = await connection!.runAndReadAll(
    `SELECT column_name FROM duckdb_columns() WHERE database_name = current_database() AND schema_name = 'main' AND table_name = $1`,
    [table],
  )
  for (const [name] of reader.getRows()) {
    if (SUPER_ID_PATTERN.test(String(name))) {
      await connection!.run(`ALTER TABLE ${quoteIdentifier(table)} DROP COLUMN ${quoteIdentifier(String(name))}`)
    }
  }
}

async function queryTable({table, type, filters, sorts}: {table: string, type: QueryResultType, filters: Filter[], sorts: Sort[]}): Promise<QueryResult> {
  return await queryAllFromTable(table, type, filters, sorts)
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

function buildWhereClause(filters: Filter[]): {clause: string, values: string[]} {
  const values: string[] = []
  const conditions = filters.map((filter) => {
    const column = quoteIdentifier(filter.name)
    if (filter.op === 'is_null' || filter.op === 'is_not_null') {
      return `${column} ${FILTER_OPERATORS[filter.op]}`
    }
    values.push(filter.value ?? '')
    return `${column} ${FILTER_OPERATORS[filter.op]} $${values.length}`
  })
  return {clause: conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : '', values}
}

const ROW_ID_COLUMN = '__super_row_id'

// The row id breaks ties so that pages fetched with OFFSET never overlap or skip rows.
function buildOrderByClause(sorts: Sort[]): string {
  const terms = sorts.map((sort) => `${quoteIdentifier(sort.name)} ${sort.direction === 'asc' ? 'ASC' : 'DESC'}`)
  return ` ORDER BY ${[...terms, quoteIdentifier(ROW_ID_COLUMN)].join(', ')}`
}

function buildFilteredSql(table: string, filters: Filter[]): {sql: string, values: string[]} {
  // DuckDB's rowid is only visible on the base table, not through a subquery, so it is selected under an alias first.
  const sqlWithRowId = `SELECT rowid AS ${quoteIdentifier(ROW_ID_COLUMN)}, * FROM ${quoteIdentifier(table)}`
  const where = buildWhereClause(filters)
  return {sql: `SELECT * FROM (${sqlWithRowId})${where.clause}`, values: where.values}
}

function isHiddenColumn(name: string): boolean {
  return name === ROW_ID_COLUMN || name === SUPER_ID_COLUMN
}

const VISIBLE_COLUMNS = `COLUMNS(lambda c: c NOT IN (${quoteString(ROW_ID_COLUMN)}, ${quoteString(SUPER_ID_COLUMN)}))`

function toQueryRows(reader: DuckDBResultReader): QueryRow[] {
  const columnNames = reader.columnNames().filter((name) => !isHiddenColumn(name))
  return reader.getRowObjectsJS().map((row) => ({
    rowId: row[SUPER_ID_COLUMN] === undefined ? null : {[SUPER_ID_COLUMN]: String(row[SUPER_ID_COLUMN])},
    values: columnNames.map((name) => row[name] as QueryRow['values'][number]),
  }))
}

async function loadMore({table, filters, sorts, offset}: {table: string, filters: Filter[], sorts: Sort[], offset: number}): Promise<QueryRow[]> {
  const filtered = buildFilteredSql(table, filters)
  const reader = await connection!.runAndReadAll(
    `${filtered.sql}${buildOrderByClause(sorts)} LIMIT ${MAX_ROW_LOAD_MORE} OFFSET ${Math.max(0, Math.floor(offset))}`,
    filtered.values,
  )
  return toQueryRows(reader)
}

async function queryAllFromTable(table: string, type: QueryResultType, filters: Filter[], sorts: Sort[]): Promise<QueryResult> {
  const sql = `SELECT * FROM ${quoteIdentifier(table)}`
  const where = buildFilteredSql(table, filters)
  const filteredSql = where.sql

  const numOfRowsResult = await connection!.runAndReadAll(`SELECT COUNT(*) AS number_of_rows FROM (${filteredSql})`, where.values)
  const numOfRows = numOfRowsResult.currentRowCount === 0 ? 0 : Number(numOfRowsResult.getRowObjectsJS()[0].number_of_rows)

  const result = await connection!.runAndReadAll(`${filteredSql}${buildOrderByClause(sorts)} LIMIT ${MAX_ROW_INITIAL_LOAD}`, where.values)

  if (await maybeFixColumnTypes(table, result)) {
    return await queryAllFromTable(table, type, filters, sorts)
  }

  const dataColumnIndices = result.columnNames().flatMap((name, index) => isHiddenColumn(name) ? [] : [index])
  const columnTypes = dataColumnIndices.map((index) => result.columnTypes()[index])
  const columnNames = dataColumnIndices.map((index) => result.columnNames()[index])
  const sampleSql = `SELECT * FROM "${table}" USING SAMPLE 100`
  const lengthClauses = columnTypes.map((colType, index) => {
    if (colType.typeId === DuckDBTypeId.TIMESTAMP) {
      // Example: Mon Mar 18 2024 10:59:00 GMT-0700 (Pacific Daylight Time)
      return `25 as "${columnNames[index]}"`
    } else {
      return `MAX(COALESCE(NULLIF(INSTR(CAST("${columnNames[index]}" AS text), chr(10)), 0), LENGTH(CAST("${columnNames[index]}" AS text)))) AS "${columnNames[index]}"`
    }
  })
  const metadataSql = `SELECT ${lengthClauses.join(',')} FROM (${sampleSql})`
  const metadataResult = await connection!.runAndReadAll(metadataSql)

  const columns: QueryColumn[] = columnTypes.map((colType, index) => {
    const userFacingType = convertTypeIdToSupportedUserFacingColumnType(colType.typeId)
    if (userFacingType === null) {
      throw new Error(`The column ${columnNames[index]} of the table ${table} has an unsupported column type: ${colType.typeId}`)
    }

    return {
      name: columnNames[index],
      maxCharWidthCount: 0,
      tpe: userFacingType
    }
  })

  const allRows = toQueryRows(result)

  if (metadataResult.currentRowCount > 0) {
    const columnMap: {[name: string]: QueryColumn} = {}
    for (const col of columns) {
      columnMap[col.name] = col
    }

    const row = (await metadataResult.getRowObjectsJS())[0]
    for (const key in row) {
      if (row[key] && Object.prototype.hasOwnProperty.call(columnMap, key)) {
        columnMap[key].maxCharWidthCount = Number(row[key])
      }
    }
  }

  return {
    name: table,
    sql,
    columns,
    rows: allRows,
    count: numOfRows,
    type,
    filters,
    sorts,
  }
}

async function maybeFixColumnTypes (table: string, result: DuckDBResultReader): Promise<boolean> {
  const columnTypes = result.columnTypes()
  const columnNames = result.columnNames()

  let fix = false

  const intTypes = new Set([DuckDBTypeId.TINYINT, DuckDBTypeId.SMALLINT, DuckDBTypeId.INTEGER, DuckDBTypeId.UTINYINT, DuckDBTypeId.USMALLINT, DuckDBTypeId.UINTEGER])
  const doubleTypes = new Set([DuckDBTypeId.DECIMAL, DuckDBTypeId.FLOAT])
  const timestampTypes = new Set([DuckDBTypeId.TIME, DuckDBTypeId.DATE, DuckDBTypeId.TIMESTAMP_S, DuckDBTypeId.TIMESTAMP_MS, DuckDBTypeId.TIMESTAMP_NS])
  const bigIntTypes = new Set([DuckDBTypeId.HUGEINT, DuckDBTypeId.UHUGEINT, DuckDBTypeId.UBIGINT])

  for await (const [index, columnType] of columnTypes.entries()) {
    const tpe = convertTypeIdToSupportedUserFacingColumnType(columnType.typeId)
    if (tpe !== null) {continue}

    if (intTypes.has(columnType.typeId)) {
      await execChangeColumnType(table, columnNames[index], 'BIGINT')
    } else if (doubleTypes.has(columnType.typeId)) {
      await execChangeColumnType(table, columnNames[index], 'DOUBLE')
    } else if (timestampTypes.has(columnType.typeId)) {
      await execChangeColumnType(table, columnNames[index], 'TIMESTAMP')
    } else if (bigIntTypes.has(columnType.typeId)) {
      await execChangeColumnType(table, columnNames[index], 'BIGINT')
        .catch(() => execChangeColumnType(table, columnNames[index], 'VARCHAR'))
    } else if (columnType.typeId === DuckDBTypeId.TIMESTAMP_TZ) {
      // A plain cast would convert to the session's local time zone. The grid shows timestamps in UTC.
      const column = quoteIdentifier(columnNames[index])
      await connection!.run(`ALTER TABLE ${quoteIdentifier(table)} ALTER COLUMN ${column} SET DATA TYPE TIMESTAMP USING timezone('UTC', ${column})`)
    } else if (columnType.typeId === DuckDBTypeId.ARRAY) {
      const arrayType = columnType as DuckDBArrayType
      await execChangeColumnType(table, columnNames[index], `${arrayType.valueType.toString()}[]`)
    } else {
      await execChangeColumnType(table, columnNames[index], 'VARCHAR')
    }

    fix = true
  }
  return fix
}


function convertTypeIdToSupportedUserFacingColumnType(typeId: DuckDBTypeId): string | null {
  switch (typeId) {
    case DuckDBTypeId.BIGINT:
      return 'bigint'
    case DuckDBTypeId.DOUBLE:
      return 'double'
    case DuckDBTypeId.BOOLEAN:
      return 'boolean'
    case DuckDBTypeId.VARCHAR:
      return 'varchar'
    case DuckDBTypeId.TIMESTAMP:
      return 'timestamp'
    case DuckDBTypeId.LIST:
      return 'list'
    default:
      return null
  }
}

const OTHER_DATE_FORMATS = [
  '%Y-%m-%d %H:%M',
  '%d-%b-%y',
  '%d %b %y',
  '%b %d, %y'
]

async function detectAndChangeMoreColumns (table: string): Promise<void> {
  const reader = await connection!.runAndReadAll(`SELECT * FROM "${table}" LIMIT 1`)
  const columnTypes = reader.columnTypes()
  const columnNames = reader.columnNames()

  for await (const [index, col] of columnTypes.entries()) {
    if (col.typeId !== DuckDBTypeId.VARCHAR) { continue }

    for (const df of OTHER_DATE_FORMATS) {
      try {
        await execChangeColumnType(table, columnNames[index], 'timestamp', df)
        break
      } catch (_unknown) {
        // Ignore error
      }
    }
  }
}

const THOUSANDS_SEPARATED_NUMBER = '^[+-]?(\\d{1,3}(,\\d{3})+|\\d+)(\\.\\d+)?$'

async function convertThousandsSeparatedColumns(table: string): Promise<void> {
  const reader = await connection!.runAndReadAll(`SELECT * FROM ${quoteIdentifier(table)} LIMIT 0`)
  const columnTypes = reader.columnTypes()
  const columnNames = reader.columnNames()

  for (const [index, col] of columnTypes.entries()) {
    if (col.typeId !== DuckDBTypeId.VARCHAR) continue

    const column = quoteIdentifier(columnNames[index])
    const value = `trim(${column})`
    const check = await connection!.runAndReadAll(
      `SELECT bool_and(regexp_full_match(${value}, '${THOUSANDS_SEPARATED_NUMBER}')), bool_or(contains(${value}, ',')), bool_or(contains(${value}, '.')) FROM ${quoteIdentifier(table)} WHERE ${column} IS NOT NULL AND ${value} <> ''`,
    )
    const [allNumbers, hasSeparator, hasDecimal] = check.getRows()[0]
    if (allNumbers !== true || hasSeparator !== true) continue

    const newType = hasDecimal === true ? 'DOUBLE' : 'BIGINT'
    try {
      await connection!.run(`ALTER TABLE ${quoteIdentifier(table)} ALTER COLUMN ${column} SET DATA TYPE ${newType} USING CAST(NULLIF(replace(${value}, ',', ''), '') AS ${newType})`)
    } catch (_unknown) {
      // Keep the column as text, e.g. when an integer doesn't fit in BIGINT.
    }
  }
}

async function execChangeColumnType (
  tableName: string,
  columnName: string,
  newColumnType: ColumnType,
  timestampFormat: string | null = null
): Promise<void> {
  let usingClause = ''

  if (newColumnType === 'timestamp') {
    usingClause = `USING strptime(${quoteIdentifier(columnName)}, '${timestampFormat}')`
  }

  await connection!.run(`ALTER TABLE ${quoteIdentifier(tableName)} ALTER COLUMN ${quoteIdentifier(columnName)} SET DATA TYPE ${newColumnType} ${usingClause}`)
}

// We need this because null_padding = true and parallel = false adds an all-null line as the last line.
async function removeLastNullLine (table: string, columns: QueryColumn[]): Promise<void> {
  const result = await connection!.run(`SELECT MAX(rowid) as rowid FROM "${table}"`)

  if (result.rowCount === 0) { return }

  const lastRowId = Number((await result.getRowObjectsJS())[0].rowid)

  await connection!.run(`DELETE FROM "${table}" where "rowid" = ${lastRowId} AND ${columns.map((c) => `"${c.name}" IS NULL`).join(' AND ')}`)
}

async function getUniqueTableName(base: string, num: number | null = null): Promise<string> {
  const candidate = base + (num ? `_${num}` : '')
  const sanitizedCandidate = candidate.toLowerCase()
  const reader = await connection!.runAndReadAll(
    'SELECT 1 FROM information_schema.tables WHERE lower(table_name) = $1',
    [sanitizedCandidate],
  )
  if (reader.currentRowCount > 0) {
    return getUniqueTableName(base, (num ?? 0) + 1)
  }
  return sanitizedCandidate
}

async function detectColumns(filePath: string, withHeader: boolean, separator: string, autoDetect: boolean, encoding: DuckDbEncoding): Promise<ColumnDetectionResult> {
  const stream = fs
    .createReadStream(filePath, {encoding: NODE_ENCODINGS[encoding]})
    .pipe(new Parser({
      bom: true,
      trim: true,
      delimiter: separator,
      skipEmptyLines: true,
      relaxQuotes: true,
      relaxColumnCount: true,
      toLine: 1
    }))

  const columnNames: string[] = []

  const sanitizedColumnNames = new Set<string>()
  const getColumnName = (base: string, num: number | null = null): string => {
    const candidate = num !== null ? `${base}_${num}` : base
    if (sanitizedColumnNames.has(candidate.toLowerCase()) || candidate.toLocaleLowerCase() === 'rowid') { // rowid is an internal duckdb column that we are using.
      return getColumnName(base, (num ?? 0) + 1)
    } else {
      return candidate
    }
  }

  try {
    for await (const row of stream) {
      row.forEach((candidate: string) => {
        if (!withHeader) {
          candidate = getRandomName()
        }

        const newName = getColumnName(sanitizeName(candidate))

        columnNames.push(newName)
        sanitizedColumnNames.add(newName.toLowerCase())
      })
      break
    }
  } catch (error) {
    if (error instanceof CsvError) {
      throw new Error(`Couldn't read the first line of the file with the delimiter ${delimiterLabel(separator)}. The file may use a different delimiter, so try another one.`)
    }
    throw error
  }

  let types: string[]
  let dateFormat = ''
  let timestampFormat = ''

  if (autoDetect) {
    try {
      // sample_size = -1 would scan the whole file and makes auto detection robust. It seems to add 10% of the run time of a 800MB file.
      const reader = await connection!.runAndReadAll(
        `SELECT Columns, DateFormat, TimestampFormat FROM sniff_csv(${quoteString(filePath)}, sample_size = -1, delim = ${quoteString(separator)}, header = ${withHeader}, escape = '"', null_padding = true, strict_mode = false, encoding = '${encoding}')`,
      )
      const sniffedRows = reader.getRowObjectsJS()
      types = (sniffedRows[0].Columns as any[]).map((c) => c.type)
      dateFormat = (sniffedRows[0].DateFormat as string | null) ?? ''
      timestampFormat = (sniffedRows[0].TimestampFormat as string | null) ?? ''
    } catch (error) {
      if (encoding === 'utf-8' && isInvalidUnicodeError(error)) throw error
      reportError('Failed to detect the column types', error)
      types = columnNames.map(() => 'varchar')
    }
  } else {
    types = columnNames.map(() => 'varchar')
  }

  return {
    columns: columnNames.map((name, index) => {
      return {
        name,
        maxCharWidthCount: 0,
        tpe: types[index] || 'varchar'
      }
    }),
    dateFormat,
    timestampFormat
  }
}

function sanitizeName(name: string): string {
  let sanitized = name.replace(/[^a-zA-Z0-9_]+/g, '_').replace(/^_+/g, '').replace(/_+$/g, '')

  if (sanitized === '') { sanitized = 'empty' }

  return sanitized
}

const jobs = new Map<string, AbortController>()

const DUCKDB_TYPES: Record<ColumnType, string> = {
  bigint: 'BIGINT',
  double: 'DOUBLE',
  boolean: 'BOOLEAN',
  timestamp: 'TIMESTAMP',
  varchar: 'VARCHAR',
}

function uniqueColumnNames(names: string[]): string[] {
  const taken = new Set<string>(['rowid'])
  return names.map((original) => {
    const name = SUPER_ID_PATTERN.test(original) ? original.replace(/^_+/, '') : original
    let candidate = name
    for (let suffix = 2; taken.has(candidate.toLowerCase()); suffix++) candidate = `${name}_${suffix}`
    taken.add(candidate.toLowerCase())
    return candidate
  })
}

const POSTGRES_TIMESTAMP = /^(\d{4,})-(\d{2})-(\d{2})(?: (\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?)?(?:([+-])(\d{2})(?::(\d{2}))?(?::(\d{2}))?)?( BC)?$/

// The result grid reads timestamps as JS Dates, which can't hold infinity, so it becomes NULL.
function parsePostgresTimestamp(text: string): DuckDBTimestampValue | null {
  if (text === 'infinity' || text === '-infinity') return null
  const match = POSTGRES_TIMESTAMP.exec(text)
  if (!match) throw new Error(`Unable to read the timestamp "${text}"`)
  const [, year, month, day, hour = '0', minute = '0', second = '0', fraction = '', sign, offsetHour = '0', offsetMinute = '0', offsetSecond = '0', bc] = match
  const date = new Date(0)
  date.setUTCFullYear(bc ? 1 - Number(year) : Number(year), Number(month) - 1, Number(day))
  date.setUTCHours(Number(hour), Number(minute), Number(second), 0)
  const offsetSeconds = (Number(offsetHour) * 3600 + Number(offsetMinute) * 60 + Number(offsetSecond)) * (sign === '-' ? -1 : 1)
  const micros = BigInt(date.getTime() - offsetSeconds * 1000) * 1000n + BigInt(fraction.padEnd(6, '0'))
  return timestampValue(micros)
}

function appendPostgresText(appender: DuckDBAppender, tpe: ColumnType, text: string | null): void {
  if (text === null) {
    appender.appendNull()
    return
  }
  switch (tpe) {
    case 'bigint':
      appender.appendBigInt(BigInt(text))
      break
    case 'double':
      appender.appendDouble(Number(text))
      break
    case 'boolean':
      appender.appendBoolean(text === 't')
      break
    case 'timestamp': {
      const value = parsePostgresTimestamp(text)
      if (value === null) appender.appendNull()
      else appender.appendTimestamp(value)
      break
    }
    default:
      appender.appendVarchar(text)
  }
}

async function downloadFromDatabase(requestId: number, {jobId, connection: databaseConnection, source, filters, sorts, table, replace}: {
  jobId: string
  connection: DatabaseConnection
  source: DatabaseSource
  filters: Filter[]
  sorts: Sort[]
  table: string
  replace: boolean
}): Promise<QueryResult> {
  const controller = new AbortController()
  jobs.set(jobId, controller)
  // A separate connection keeps the download's appends and transaction apart from queries run in the meantime.
  const downloadConnection = await instance!.connect()
  const stagingTable = `__super_download_${jobId.replace(/[^a-zA-Z0-9]/g, '_')}`
  let appender: DuckDBAppender | null = null
  let types: ColumnType[] = []
  let done = 0

  try {
    if (!replace && await tableExists(downloadConnection, table)) {
      throw new Error(`A Workspace table or query is already named "${table}".`)
    }

    await remote.streamRows({
      connection: databaseConnection,
      source,
      filters,
      sorts,
      signal: controller.signal,
      onColumns: async (columns) => {
        types = columns.map((column) => column.tpe)
        const names = uniqueColumnNames(columns.map((column) => column.name))
        const definitions = [...columns.map((column, index) => `${quoteIdentifier(names[index])} ${DUCKDB_TYPES[column.tpe]}`), `${quoteIdentifier(SUPER_ID_COLUMN)} BIGINT`]
        await downloadConnection.run(`CREATE TABLE ${quoteIdentifier(stagingTable)} (${definitions.join(', ')})`)
        appender = await downloadConnection.createAppender(stagingTable)
      },
      onRows: async (rows) => {
        for (const row of rows) {
          types.forEach((tpe, index) => appendPostgresText(appender!, tpe, row[index]))
          appender!.appendBigInt(BigInt(done++))
          appender!.endRow()
        }
        appender!.flushSync()
        port!.postMessage({id: requestId, progress: done})
      },
    })

    appender!.closeSync()
    appender = null

    await downloadConnection.run('BEGIN TRANSACTION')
    try {
      if (replace) {
        await downloadConnection.run(`DROP TABLE IF EXISTS ${quoteIdentifier(table)}`)
      } else if (await tableExists(downloadConnection, table)) {
        throw new Error(`A Workspace table or query is already named "${table}".`)
      }
      await downloadConnection.run(`ALTER TABLE ${quoteIdentifier(stagingTable)} RENAME TO ${quoteIdentifier(table)}`)
      await downloadConnection.run('COMMIT')
    } catch (error) {
      await downloadConnection.run('ROLLBACK').catch((rollbackError) => reportError('Failed to roll back', rollbackError))
      throw error
    }
  } catch (error) {
    try {
      (appender as DuckDBAppender | null)?.closeSync()
    } catch (closeError) {
      reportError('Failed to close the appender', closeError)
    }
    await downloadConnection.run(`DROP TABLE IF EXISTS ${quoteIdentifier(stagingTable)}`).catch((dropError) => reportError('Failed to drop the staging table', dropError))
    throw error
  } finally {
    jobs.delete(jobId)
    downloadConnection.closeSync()
  }

  return await queryAllFromTable(table, 'csv', [], [])
}

async function tableExists(conn: DuckDBConnection, table: string): Promise<boolean> {
  const reader = await conn.runAndReadAll('SELECT 1 FROM information_schema.tables WHERE lower(table_name) = lower($1)', [table])
  return reader.currentRowCount > 0
}

// The app sandbox only allows writing the exact file the user picked, so temporary files live in the
// app's own temp directory and are moved into place at the end.
function temporaryPath(target: string, suffix: string): string {
  return path.join(os.tmpdir(), `${path.basename(target)}.${suffix.replace(/[^a-zA-Z0-9]/g, '_')}.${process.pid}.${Date.now()}`)
}

async function moveIntoPlace(source: string, target: string): Promise<void> {
  try {
    await fs.promises.rename(source, target)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'EXDEV' && code !== 'EPERM') throw error
    await fs.promises.copyFile(source, target)
    await fs.promises.rm(source, {force: true})
  }
}

async function exportCsv(requestId: number, {jobId, source, filters, sorts, path: target, delimiter}: {
  jobId: string
  source: CsvExportSource
  filters: Filter[]
  sorts: Sort[]
  path: string
  delimiter: string
}): Promise<CsvExportResult> {
  if (!CSV_DELIMITERS.some((option) => option.value === delimiter)) throw new Error(`Unsupported delimiter: ${JSON.stringify(delimiter)}`)
  const controller = new AbortController()
  jobs.set(jobId, controller)
  const partPath = temporaryPath(target, `${jobId}.part`)
  const onProgress = (done: number): void => port!.postMessage({id: requestId, progress: done})
  try {
    const rows = source.kind === 'workspace'
      ? await exportWorkspaceCsv(source.table, filters, sorts, partPath, delimiter, controller.signal, onProgress)
      : await exportDatabaseCsv(source, filters, sorts, partPath, delimiter, controller.signal, onProgress)
    await moveIntoPlace(partPath, target)
    return {path: target, rows}
  } catch (error) {
    await fs.promises.rm(partPath, {force: true}).catch((removeError) => reportError('Failed to remove the partial export', removeError))
    throw controller.signal.aborted ? new Error('Canceled') : error
  } finally {
    jobs.delete(jobId)
  }
}

const EXPORT_PROGRESS_INTERVAL_MS = 200

async function exportWorkspaceCsv(table: string, filters: Filter[], sorts: Sort[], partPath: string, delimiter: string, signal: AbortSignal, onProgress: (done: number) => void): Promise<number> {
  const exportConnection = await instance!.connect()
  const interrupt = (): void => exportConnection.interrupt()
  signal.addEventListener('abort', interrupt)
  let timer: ReturnType<typeof setInterval> | undefined
  try {
    const filtered = buildFilteredSql(table, filters)
    const countReader = await exportConnection.runAndReadAll(`SELECT COUNT(*) AS count FROM (${filtered.sql})`, filtered.values)
    const total = Number(countReader.getRowObjectsJS()[0].count)

    await exportConnection.run('SET enable_progress_bar = true')
    await exportConnection.run('SET enable_progress_bar_print = false')
    // DuckDB reports progress as a percentage of the whole query, so it is converted to an estimated row count.
    timer = setInterval(() => {
      const {percentage} = exportConnection.progress
      if (percentage >= 0) onProgress(Math.min(total, Math.floor(total * percentage / 100)))
    }, EXPORT_PROGRESS_INTERVAL_MS)

    const select = `SELECT ${VISIBLE_COLUMNS} FROM (${filtered.sql})${buildOrderByClause(sorts)}`
    await exportConnection.run(`COPY (${select}) TO ${quoteString(partPath)} (FORMAT CSV, HEADER, DELIMITER ${quoteString(delimiter)})`, filtered.values)
    if (signal.aborted) throw new Error('Canceled')
    onProgress(total)
    return total
  } finally {
    clearInterval(timer)
    signal.removeEventListener('abort', interrupt)
    exportConnection.closeSync()
  }
}

function toCsvField(text: string | null, tpe: ColumnType, delimiter: string): string {
  if (text === null) return ''
  if (tpe === 'boolean') return text === 't' ? 'true' : 'false'
  if (text === '' || /["\r\n]/.test(text) || text.includes(delimiter)) return `"${text.replaceAll('"', '""')}"`
  return text
}

async function exportDatabaseCsv(
  {connection: databaseConnection, source}: Extract<CsvExportSource, {kind: 'database'}>,
  filters: Filter[],
  sorts: Sort[],
  partPath: string,
  delimiter: string,
  signal: AbortSignal,
  onProgress: (done: number) => void,
): Promise<number> {
  const file = await fs.promises.open(partPath, 'w')
  let types: ColumnType[] = []
  let done = 0
  try {
    await remote.streamRows({
      connection: databaseConnection,
      source,
      filters,
      sorts,
      signal,
      onColumns: async (columns) => {
        types = columns.map((column) => column.tpe)
        await file.write(`${columns.map((column) => toCsvField(column.name, 'varchar', delimiter)).join(delimiter)}\n`)
      },
      onRows: async (rows) => {
        await file.write(rows.map((row) => `${types.map((tpe, index) => toCsvField(row[index], tpe, delimiter)).join(delimiter)}\n`).join(''))
        done += rows.length
        onProgress(done)
      },
    })
  } finally {
    await file.close()
  }
  return done
}

async function copyCells(requestId: number, {jobId, source, filters, sorts, selection}: {
  jobId: string
  source: CsvExportSource
  filters: Filter[]
  sorts: Sort[]
  selection: CopySelection
}): Promise<ClipboardContent> {
  const controller = new AbortController()
  jobs.set(jobId, controller)
  const onProgress = (done: number): void => port!.postMessage({id: requestId, progress: done})
  try {
    const builder = new ClipboardBuilder(selection)
    if (source.kind === 'workspace') {
      await copyWorkspaceCells(source.table, filters, sorts, builder, selection, controller.signal, onProgress)
    } else {
      await copyDatabaseCells(source, filters, sorts, builder, selection, controller.signal, onProgress)
    }
    if (controller.signal.aborted) throw new Error('Canceled')
    return builder.build()
  } catch (error) {
    throw controller.signal.aborted ? new Error('Canceled') : error
  } finally {
    jobs.delete(jobId)
  }
}

async function aggregateColumns({jobId, source, filters, columns}: {
  jobId: string
  source: CsvExportSource
  filters: Filter[]
  columns: StatsColumn[]
}): Promise<ColumnStats[]> {
  const controller = new AbortController()
  jobs.set(jobId, controller)
  try {
    if (source.kind === 'database') {
      return await remote.aggregateColumns({connection: source.connection, source: source.source, filters, columns, signal: controller.signal})
    }
    return await aggregateWorkspaceColumns(source.table, filters, columns, controller.signal)
  } catch (error) {
    throw controller.signal.aborted ? new Error('Canceled') : error
  } finally {
    jobs.delete(jobId)
  }
}

async function aggregateWorkspaceColumns(table: string, filters: Filter[], columns: StatsColumn[], signal: AbortSignal): Promise<ColumnStats[]> {
  const aggregateConnection = await instance!.connect()
  const interrupt = (): void => aggregateConnection.interrupt()
  signal.addEventListener('abort', interrupt)
  try {
    const select = columns
      .map(({name}) => ['sum', 'min', 'max'].map((fn) => `${fn}(${quoteIdentifier(name)})::VARCHAR`).join(', '))
      .join(', ')
    const filtered = buildFilteredSql(table, filters)
    const reader = await aggregateConnection.runAndReadAll(`SELECT ${select} FROM (${filtered.sql})`, filtered.values)
    return toColumnStats(reader.getRows()[0], columns)
  } finally {
    signal.removeEventListener('abort', interrupt)
    aggregateConnection.closeSync()
  }
}

async function chartRows({jobId, source, filters, sorts, columns, limit}: {
  jobId: string
  source: CsvExportSource
  filters: Filter[]
  sorts: Sort[]
  columns: StatsColumn[]
  limit: number
}): Promise<ChartRows> {
  const controller = new AbortController()
  jobs.set(jobId, controller)
  try {
    const rows = source.kind === 'workspace'
      ? await workspaceChartRows(source.table, filters, sorts, columns, limit + 1, controller.signal)
      : await databaseChartRows(source, filters, sorts, columns, limit + 1, controller.signal)
    return {rows: rows.slice(0, limit), truncated: rows.length > limit}
  } catch (error) {
    throw controller.signal.aborted ? new Error('Canceled') : error
  } finally {
    jobs.delete(jobId)
  }
}

async function pivotGroups({jobId, source, filters, query}: {
  jobId: string
  source: CsvExportSource
  filters: Filter[]
  query: PivotQuery
}): Promise<PivotGroups> {
  const controller = new AbortController()
  jobs.set(jobId, controller)
  try {
    if (source.kind === 'database') {
      return await remote.pivotGroups({connection: source.connection, source: source.source, filters, query, signal: controller.signal})
    }
    return await workspacePivotGroups(source.table, filters, query, controller.signal)
  } catch (error) {
    throw controller.signal.aborted ? new Error('Canceled') : error
  } finally {
    jobs.delete(jobId)
  }
}

const WORKSPACE_PIVOT_DIALECT: PivotDialect = {
  quote: quoteIdentifier,
  bucket: (column, bucket) => `CAST(date_trunc('${bucket}', CAST(${column} AS TIMESTAMP)) AS VARCHAR)`,
  timestampText: (column) => `CAST(${column} AS VARCHAR)`,
}

async function workspacePivotGroups(table: string, filters: Filter[], query: PivotQuery, signal: AbortSignal): Promise<PivotGroups> {
  const pivotConnection = await instance!.connect()
  const interrupt = (): void => pivotConnection.interrupt()
  signal.addEventListener('abort', interrupt)
  try {
    const {select, groupBy, orderBy} = buildPivotSql(query, WORKSPACE_PIVOT_DIALECT)
    const filtered = buildFilteredSql(table, filters)
    const reader = await pivotConnection.runAndReadAll(`SELECT ${select} FROM (${filtered.sql})${groupBy}${orderBy} LIMIT ${query.limit + 1}`, filtered.values)
    return toPivotGroups(reader.getRowsJS(), query)
  } finally {
    signal.removeEventListener('abort', interrupt)
    pivotConnection.closeSync()
  }
}

async function workspaceChartRows(table: string, filters: Filter[], sorts: Sort[], columns: StatsColumn[], limit: number, signal: AbortSignal): Promise<ChartValue[][]> {
  const chartConnection = await instance!.connect()
  const interrupt = (): void => chartConnection.interrupt()
  signal.addEventListener('abort', interrupt)
  try {
    const select = columns.map(({name}) => quoteIdentifier(name)).join(', ')
    const filtered = buildFilteredSql(table, filters)
    const reader = await chartConnection.runAndReadAll(`SELECT ${select} FROM (${filtered.sql})${buildOrderByClause(sorts)} LIMIT ${limit}`, filtered.values)
    return reader.getRowsJS().map((row) => row.map((value, index) => toChartValue(value, columns[index].tpe)))
  } finally {
    signal.removeEventListener('abort', interrupt)
    chartConnection.closeSync()
  }
}

async function databaseChartRows(
  {connection: databaseConnection, source}: Extract<CsvExportSource, {kind: 'database'}>,
  filters: Filter[],
  sorts: Sort[],
  columns: StatsColumn[],
  limit: number,
  signal: AbortSignal,
): Promise<ChartValue[][]> {
  const rows: ChartValue[][] = []
  let indexes: number[] = []
  await remote.streamRows({
    connection: databaseConnection,
    source,
    filters,
    sorts,
    page: {limit, offset: 0},
    signal,
    onColumns: async (streamed) => {
      indexes = columns.map(({name}) => {
        const index = streamed.findIndex((column) => column.name === name)
        if (index === -1) throw new Error(`The result has no column named "${name}". Run the query again.`)
        return index
      })
    },
    onRows: async (batch) => {
      for (const row of batch) rows.push(indexes.map((index, column) => toChartValue(row[index], columns[column].tpe)))
    },
  })
  return rows
}

function buildLimitClause(selection: CopySelection): string {
  if (selection.rows === null) return ''
  return ` LIMIT ${selection.rows.end - selection.rows.start + 1} OFFSET ${selection.rows.start}`
}

function toClipboardValue(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'object') return JSON.stringify(value, (_key, item) => typeof item === 'bigint' ? item.toString() : item)
  return String(value)
}

async function copyWorkspaceCells(
  table: string,
  filters: Filter[],
  sorts: Sort[],
  builder: ClipboardBuilder,
  selection: CopySelection,
  signal: AbortSignal,
  onProgress: (done: number) => void,
): Promise<void> {
  const copyConnection = await instance!.connect()
  const interrupt = (): void => copyConnection.interrupt()
  signal.addEventListener('abort', interrupt)
  try {
    const filtered = buildFilteredSql(table, filters)
    const sql = `SELECT ${VISIBLE_COLUMNS} FROM (${filtered.sql})${buildOrderByClause(sorts)}${buildLimitClause(selection)}`
    const result = await copyConnection.stream(sql, filtered.values)
    builder.addHeader(selectColumns(result.columnNames(), selection))
    for await (const rows of result.yieldRowsJs()) {
      if (signal.aborted) throw new Error('Canceled')
      for (const row of rows) builder.addRow(selectColumns(row, selection).map(toClipboardValue))
      onProgress(builder.rows)
    }
  } finally {
    signal.removeEventListener('abort', interrupt)
    copyConnection.closeSync()
  }
}

function toDatabaseClipboardValue(text: string | null, tpe: ColumnType): string {
  if (text === null) return ''
  if (tpe === 'boolean') return text === 't' ? 'true' : 'false'
  return text
}

async function copyDatabaseCells(
  {connection: databaseConnection, source}: Extract<CsvExportSource, {kind: 'database'}>,
  filters: Filter[],
  sorts: Sort[],
  builder: ClipboardBuilder,
  selection: CopySelection,
  signal: AbortSignal,
  onProgress: (done: number) => void,
): Promise<void> {
  let types: ColumnType[] = []
  await remote.streamRows({
    connection: databaseConnection,
    source,
    filters,
    sorts,
    page: selection.rows === null ? null : {limit: selection.rows.end - selection.rows.start + 1, offset: selection.rows.start},
    signal,
    onColumns: async (columns) => {
      types = selectColumns(columns.map((column) => column.tpe), selection)
      builder.addHeader(selectColumns(columns.map((column) => column.name), selection))
    },
    onRows: async (rows) => {
      for (const row of rows) builder.addRow(selectColumns(row, selection).map((text, index) => toDatabaseClipboardValue(text, types[index])))
      onProgress(builder.rows)
    },
  })
}
