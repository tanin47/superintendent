import {Client, types, type ClientConfig, type FieldDef} from 'pg'
import Cursor from 'pg-cursor'
import type {ColumnType, DatabaseQueryResult, DatabaseTableInfo, Filter, FilterOp, PostgresConnectionConfig, QueryColumn, QueryRow, Sort} from '../common/types'

const MAX_ROW_INITIAL_LOAD = 1000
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

function toColumnType(oid: number): ColumnType {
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
      await client.end().catch(() => undefined)
      const isLast = index === attempts.length - 1
      if (isLast || !(error instanceof Error) || !/does not support SSL/i.test(error.message)) throw error
    }
  }
  throw new Error('Unable to connect')
}

async function withClient<T>(config: PostgresConnectionConfig, fn: (client: Client) => Promise<T>): Promise<T> {
  let client: Client
  try {
    client = await connect(config)
  } catch (error) {
    throw describeError(error)
  }
  try {
    return await fn(client)
  } catch (error) {
    throw describeError(error)
  } finally {
    await client.end().catch((error) => console.error('Failed to close the Postgres connection', error))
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
  return new Error(lines.join('\n'))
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

function buildStatement(sql: string, filters: Filter[], sorts: Sort[]): {text: string, values: string[]} {
  if (filters.length === 0 && sorts.length === 0) return {text: sql.trim().replace(/;+$/, ''), values: []}
  const statement = sql.trim().replace(/;(\s|--[^\n]*)*$/, '')

  const values: string[] = []
  const conditions = filters.map((filter) => {
    const column = quoteIdentifier(filter.name)
    if (filter.op === 'is_null' || filter.op === 'is_not_null') return `${column} ${FILTER_OPERATORS[filter.op]}`
    values.push(filter.value ?? '')
    return `${column} ${FILTER_OPERATORS[filter.op]} $${values.length}`
  })
  const where = conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : ''
  const orderBy = sorts.length > 0
    ? ` ORDER BY ${sorts.map((sort) => `${quoteIdentifier(sort.name)} ${sort.direction === 'asc' ? 'ASC' : 'DESC'}`).join(', ')}`
    : ''
  // The newlines keep a trailing line comment in the user's SQL from swallowing the closing parenthesis.
  return {text: `SELECT * FROM (\n${statement}\n) AS q${where}${orderBy}`, values}
}

export async function runQuery({connection, sql, filters = [], sorts = []}: {
  connection: PostgresConnectionConfig
  sql: string
  filters?: Filter[]
  sorts?: Sort[]
}): Promise<DatabaseQueryResult> {
  const {text, values} = buildStatement(sql, filters, sorts)
  return withClient(connection, async (client) => {
    const cursor = client.query(new Cursor(text, values, {rowMode: 'array', types: typeParsers}))
    const {rows: rawRows, fields} = await readCursor(cursor, MAX_ROW_INITIAL_LOAD + 1)
    const hasMore = rawRows.length > MAX_ROW_INITIAL_LOAD

    const rows: QueryRow[] = rawRows.slice(0, MAX_ROW_INITIAL_LOAD).map((row, index) => ({
      rowId: String(index + 1),
      values: row.map(toDisplayValue),
    }))

    const columns: QueryColumn[] = fields.map((field, colIndex) => {
      const tpe = toColumnType(field.dataTypeID)
      return {
        name: field.name,
        tpe,
        maxCharWidthCount: tpe === 'timestamp'
          ? TIMESTAMP_CHAR_WIDTH
          : rows.reduce((max, row) => Math.max(max, charWidth(row.values[colIndex])), 0),
      }
    })

    return {columns, rows, hasMore}
  })
}
