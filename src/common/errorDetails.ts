import {isClickhouseConnection, isMysqlConnection, isSnowflakeConnection, isSqliteConnection, isSqlServerConnection, type DatabaseConnection, type DatabaseEngine} from './types'

export type ErrorDetails = {error: string, code: string}

const NAME = /^[A-Za-z][A-Za-z0-9]{0,39}$/
const CODE = /^[A-Z0-9_]{1,40}$/
const DUCKDB_TYPE = /^([A-Z][a-z]+(?: [A-Z][a-z]+)?) Error: /
const CLICKHOUSE_CODE = /^Code: (\d{1,4})\. /

// Error messages can contain the user's data, SQL, hostnames and file paths, so only the class and a machine-readable code
// are kept for tracking. Anything that doesn't look like a code is dropped.
export function errorDetails(error: unknown): ErrorDetails {
  const name = error instanceof Error && NAME.test(error.name) ? error.name : 'unknown'
  const code = typeof error === 'object' && error !== null ? (error as {code?: unknown}).code : undefined
  if ((typeof code === 'string' || typeof code === 'number') && CODE.test(String(code))) return {error: name, code: String(code)}
  const message = error instanceof Error ? error.message : ''
  const duckdb = DUCKDB_TYPE.exec(message)
  if (duckdb) return {error: name, code: `DuckDB ${duckdb[1]}`}
  const clickhouse = CLICKHOUSE_CODE.exec(message)
  if (clickhouse) return {error: name, code: `ClickHouse ${clickhouse[1]}`}
  return {error: name, code: 'none'}
}

export function engineOf(connection: DatabaseConnection): DatabaseEngine {
  if (isSqliteConnection(connection)) return 'sqlite'
  if (isClickhouseConnection(connection)) return 'clickhouse'
  if (isSnowflakeConnection(connection)) return 'snowflake'
  if (isMysqlConnection(connection)) return 'mysql'
  if (isSqlServerConnection(connection)) return 'sqlserver'
  return 'postgresql'
}
