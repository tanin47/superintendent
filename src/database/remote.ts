import * as clickhouse from './clickhouse'
import * as mysql from './mysql'
import * as postgres from './postgres'
import * as snowflake from './snowflake'
import * as sqlserver from './sqlserver'
import * as sqlite from './sqlite'
import {isClickhouseConnection, isMysqlConnection, isSnowflakeConnection, isSqliteConnection, isSqlServerConnection, type ColumnStats, type DatabaseConnection, type DatabaseQueryResult, type DatabaseSource, type DatabaseTableInfo, type Filter, type InsertValues, type QueryRow, type QueryRowId, type Sort, type StatsColumn, type TableRef} from '../common/types'

import type {PivotGroups, PivotQuery} from '../common/pivot'

export type {StreamColumn} from './postgres'

export function loadTables({connection}: {connection: DatabaseConnection}): Promise<DatabaseTableInfo[]> {
  if (isSqliteConnection(connection)) return sqlite.loadTables({connection})
  if (isClickhouseConnection(connection)) return clickhouse.loadTables({connection})
  if (isSnowflakeConnection(connection)) return snowflake.loadTables({connection})
  if (isMysqlConnection(connection)) return mysql.loadTables({connection})
  if (isSqlServerConnection(connection)) return sqlserver.loadTables({connection})
  return postgres.loadTables({connection})
}

export function runQuery({connection, ...params}: {connection: DatabaseConnection, sql: string, filters?: Filter[], sorts?: Sort[], offset?: number, readOnly?: boolean}): Promise<DatabaseQueryResult> {
  if (isSqliteConnection(connection)) return sqlite.runQuery({connection, ...params})
  if (isClickhouseConnection(connection)) return clickhouse.runQuery({connection, ...params})
  if (isSnowflakeConnection(connection)) return snowflake.runQuery({connection, ...params})
  if (isMysqlConnection(connection)) return mysql.runQuery({connection, ...params})
  if (isSqlServerConnection(connection)) return sqlserver.runQuery({connection, ...params})
  return postgres.runQuery({connection, ...params})
}

export function viewTable({connection, ...params}: {connection: DatabaseConnection, table: TableRef, filters?: Filter[], sorts?: Sort[], offset?: number}): Promise<DatabaseQueryResult> {
  if (isSqliteConnection(connection)) return sqlite.viewTable({connection, ...params})
  if (isClickhouseConnection(connection)) return clickhouse.viewTable({connection, ...params})
  if (isSnowflakeConnection(connection)) return snowflake.viewTable({connection, ...params})
  if (isMysqlConnection(connection)) return mysql.viewTable({connection, ...params})
  if (isSqlServerConnection(connection)) return sqlserver.viewTable({connection, ...params})
  return postgres.viewTable({connection, ...params})
}

export function updateCell({connection, ...params}: {connection: DatabaseConnection, table: TableRef, column: string, rowId: QueryRowId, value: string | null}): Promise<QueryRow> {
  if (isSqliteConnection(connection)) return sqlite.updateCell({connection, ...params})
  if (isClickhouseConnection(connection)) return clickhouse.updateCell()
  if (isSnowflakeConnection(connection)) return snowflake.updateCell()
  if (isMysqlConnection(connection)) return mysql.updateCell({connection, ...params})
  if (isSqlServerConnection(connection)) return sqlserver.updateCell({connection, ...params})
  return postgres.updateCell({connection, ...params})
}

export function insertRow({connection, ...params}: {connection: DatabaseConnection, table: TableRef, values: InsertValues}): Promise<QueryRow> {
  if (isSqliteConnection(connection)) return sqlite.insertRow({connection, ...params})
  if (isClickhouseConnection(connection)) return clickhouse.insertRow()
  if (isSnowflakeConnection(connection)) return snowflake.insertRow()
  if (isMysqlConnection(connection)) return mysql.insertRow({connection, ...params})
  if (isSqlServerConnection(connection)) return sqlserver.insertRow({connection, ...params})
  return postgres.insertRow({connection, ...params})
}

export function deleteRow({connection, ...params}: {connection: DatabaseConnection, table: TableRef, rowId: QueryRowId}): Promise<null> {
  if (isSqliteConnection(connection)) return sqlite.deleteRow({connection, ...params})
  if (isClickhouseConnection(connection)) return clickhouse.deleteRow()
  if (isSnowflakeConnection(connection)) return snowflake.deleteRow()
  if (isMysqlConnection(connection)) return mysql.deleteRow({connection, ...params})
  if (isSqlServerConnection(connection)) return sqlserver.deleteRow({connection, ...params})
  return postgres.deleteRow({connection, ...params})
}

type StreamParams = Omit<Parameters<typeof postgres.streamRows>[0], 'connection' | 'source'> & {connection: DatabaseConnection, source: DatabaseSource}

// Rows are streamed as text in the Postgres format: booleans are 't' or 'f' and timestamps use Postgres's ISO output.
export function streamRows({connection, ...params}: StreamParams): Promise<void> {
  if (isSqliteConnection(connection)) return sqlite.streamRows({connection, ...params})
  if (isClickhouseConnection(connection)) return clickhouse.streamRows({connection, ...params})
  if (isSnowflakeConnection(connection)) return snowflake.streamRows({connection, ...params})
  if (isMysqlConnection(connection)) return mysql.streamRows({connection, ...params})
  if (isSqlServerConnection(connection)) return sqlserver.streamRows({connection, ...params})
  return postgres.streamRows({connection, ...params})
}

export function aggregateColumns({connection, ...params}: {connection: DatabaseConnection, source: DatabaseSource, filters: Filter[], columns: StatsColumn[], signal: AbortSignal}): Promise<ColumnStats[]> {
  if (isSqliteConnection(connection)) return sqlite.aggregateColumns({connection, ...params})
  if (isClickhouseConnection(connection)) return clickhouse.aggregateColumns({connection, ...params})
  if (isSnowflakeConnection(connection)) return snowflake.aggregateColumns({connection, ...params})
  if (isMysqlConnection(connection)) return mysql.aggregateColumns({connection, ...params})
  if (isSqlServerConnection(connection)) return sqlserver.aggregateColumns({connection, ...params})
  return postgres.aggregateColumns({connection, ...params})
}

export function pivotGroups({connection, ...params}: {connection: DatabaseConnection, source: DatabaseSource, filters: Filter[], query: PivotQuery, signal: AbortSignal}): Promise<PivotGroups> {
  if (isSqliteConnection(connection)) return sqlite.pivotGroups({connection, ...params})
  if (isClickhouseConnection(connection)) return clickhouse.pivotGroups({connection, ...params})
  if (isSnowflakeConnection(connection)) return snowflake.pivotGroups({connection, ...params})
  if (isMysqlConnection(connection)) return mysql.pivotGroups({connection, ...params})
  if (isSqlServerConnection(connection)) return sqlserver.pivotGroups({connection, ...params})
  return postgres.pivotGroups({connection, ...params})
}
