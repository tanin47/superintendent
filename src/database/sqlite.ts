import {Worker} from 'node:worker_threads'
import * as path from 'node:path'
import {reportError} from './errorReporting'
import type {ColumnStats, DatabaseQueryResult, DatabaseSource, DatabaseTableInfo, Filter, InsertValues, QueryRow, QueryRowId, Sort, SqliteConnectionConfig, StatsColumn, TableRef} from '../common/types'
import type {StreamColumn} from './postgres'
import type {PivotGroups, PivotQuery} from '../common/pivot'
import type {SqliteOperation} from './sqliteWorker'

type WorkerMessage =
  | {type: 'result', value: unknown}
  | {type: 'error', message: string, code?: string}
  | {type: 'report', source: string, message: string}
  | {type: 'columns', columns: StreamColumn[]}
  | {type: 'rows', rows: (string | null)[][]}

// node:sqlite blocks while a statement runs, so each call gets its own worker thread. That keeps DuckDB responsive and
// lets a canceled stream stop by terminating the worker.
function call<T>(op: SqliteOperation, params: object, signal?: AbortSignal, onEvent?: (message: WorkerMessage) => Promise<void>): Promise<T> {
  return new Promise((resolve, reject) => {
    const ack = new SharedArrayBuffer(4)
    const flag = new Int32Array(ack)
    const worker = new Worker(path.join(__dirname, 'sqliteWorker.cjs'))
    let settled = false
    let events: Promise<void> = Promise.resolve()

    const finish = (settle: () => void): void => {
      if (settled) return
      settled = true
      signal?.removeEventListener('abort', abort)
      void worker.terminate()
      settle()
    }
    const abort = (): void => finish(() => reject(new Error('Canceled')))

    signal?.addEventListener('abort', abort)
    worker.on('message', (message: WorkerMessage) => {
      if (message.type === 'result') {
        void events.then(() => finish(() => resolve(message.value as T)))
      } else if (message.type === 'error') {
        finish(() => reject(Object.assign(new Error(message.message), {code: message.code})))
      } else if (message.type === 'report') {
        reportError(message.source, new Error(message.message))
      } else {
        events = events
          .then(() => onEvent!(message))
          .then(() => {
            Atomics.store(flag, 0, 1)
            Atomics.notify(flag, 0)
          }, (error) => finish(() => reject(error)))
      }
    })
    worker.on('error', (error) => finish(() => reject(error)))
    worker.on('exit', (code) => finish(() => reject(new Error(`The SQLite worker stopped unexpectedly with code ${code}.`))))
    if (signal?.aborted) {
      abort()
      return
    }
    worker.postMessage({op, params, ack})
  })
}

export function loadTables(params: {connection: SqliteConnectionConfig}): Promise<DatabaseTableInfo[]> {
  return call('loadTables', params)
}

export function runQuery(params: {connection: SqliteConnectionConfig, sql: string, filters?: Filter[], sorts?: Sort[], offset?: number, readOnly?: boolean}): Promise<DatabaseQueryResult> {
  return call('runQuery', params)
}

export function viewTable(params: {connection: SqliteConnectionConfig, table: TableRef, filters?: Filter[], sorts?: Sort[], offset?: number}): Promise<DatabaseQueryResult> {
  return call('viewTable', params)
}

export function updateCell(params: {connection: SqliteConnectionConfig, table: TableRef, column: string, rowId: QueryRowId, value: string | null}): Promise<QueryRow> {
  return call('updateCell', params)
}

export function insertRow(params: {connection: SqliteConnectionConfig, table: TableRef, values: InsertValues}): Promise<QueryRow> {
  return call('insertRow', params)
}

export function deleteRow(params: {connection: SqliteConnectionConfig, table: TableRef, rowId: QueryRowId}): Promise<null> {
  return call('deleteRow', params)
}

export function aggregateColumns({signal, ...params}: {connection: SqliteConnectionConfig, source: DatabaseSource, filters: Filter[], columns: StatsColumn[], signal: AbortSignal}): Promise<ColumnStats[]> {
  return call('aggregateColumns', params, signal)
}

export function pivotGroups({signal, ...params}: {connection: SqliteConnectionConfig, source: DatabaseSource, filters: Filter[], query: PivotQuery, signal: AbortSignal}): Promise<PivotGroups> {
  return call('pivotGroups', params, signal)
}

export async function streamRows({connection, source, filters, sorts, page = null, signal, onColumns, onRows}: {
  connection: SqliteConnectionConfig
  source: DatabaseSource
  filters: Filter[]
  sorts: Sort[]
  page?: {limit: number, offset: number} | null
  signal: AbortSignal
  onColumns: (columns: StreamColumn[]) => Promise<void>
  onRows: (rows: (string | null)[][]) => Promise<void>
}): Promise<void> {
  await call('streamRows', {connection, source, filters, sorts, page}, signal, async (message) => {
    if (message.type === 'columns') await onColumns(message.columns)
    else if (message.type === 'rows') await onRows(message.rows)
  })
}
