import * as postgres from './postgres'
import * as sqlite from './sqlite'
import {isSqliteConnection, type DatabaseConnection, type DatabaseQueryResult, type DatabaseSource, type DatabaseTableInfo, type Filter, type InsertValues, type QueryRow, type QueryRowId, type Sort, type TableRef} from '../common/types'

export type {StreamColumn} from './postgres'

export function loadTables({connection}: {connection: DatabaseConnection}): Promise<DatabaseTableInfo[]> {
  return isSqliteConnection(connection) ? sqlite.loadTables({connection}) : postgres.loadTables({connection})
}

export function runQuery({connection, ...params}: {connection: DatabaseConnection, sql: string, filters?: Filter[], sorts?: Sort[], offset?: number}): Promise<DatabaseQueryResult> {
  return isSqliteConnection(connection) ? sqlite.runQuery({connection, ...params}) : postgres.runQuery({connection, ...params})
}

export function viewTable({connection, ...params}: {connection: DatabaseConnection, table: TableRef, filters?: Filter[], sorts?: Sort[], offset?: number}): Promise<DatabaseQueryResult> {
  return isSqliteConnection(connection) ? sqlite.viewTable({connection, ...params}) : postgres.viewTable({connection, ...params})
}

export function updateCell({connection, ...params}: {connection: DatabaseConnection, table: TableRef, column: string, rowId: QueryRowId, value: string | null}): Promise<QueryRow> {
  return isSqliteConnection(connection) ? sqlite.updateCell({connection, ...params}) : postgres.updateCell({connection, ...params})
}

export function insertRow({connection, ...params}: {connection: DatabaseConnection, table: TableRef, values: InsertValues}): Promise<QueryRow> {
  return isSqliteConnection(connection) ? sqlite.insertRow({connection, ...params}) : postgres.insertRow({connection, ...params})
}

export function deleteRow({connection, ...params}: {connection: DatabaseConnection, table: TableRef, rowId: QueryRowId}): Promise<null> {
  return isSqliteConnection(connection) ? sqlite.deleteRow({connection, ...params}) : postgres.deleteRow({connection, ...params})
}

type StreamParams = Omit<Parameters<typeof postgres.streamRows>[0], 'connection' | 'source'> & {connection: DatabaseConnection, source: DatabaseSource}

// Rows are streamed as text in the Postgres format: booleans are 't' or 'f' and timestamps use Postgres's ISO output.
export function streamRows({connection, ...params}: StreamParams): Promise<void> {
  return isSqliteConnection(connection) ? sqlite.streamRows({connection, ...params}) : postgres.streamRows({connection, ...params})
}
