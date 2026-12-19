import {MessageChannelMain, MessagePortMain, utilityProcess, UtilityProcess} from 'electron';
import * as path from 'node:path';
import type {CsvImportOptions} from '../common/csv';
import {redactSecrets} from '../common/redact';
import {engineOf, type ErrorDetails} from '../common/errorDetails';
import {track} from './tracking';
import {markReported} from '../common/reportedErrors';
import type {ChartRows} from '../common/chart';
import type {PivotGroups, PivotQuery} from '../common/pivot';
import type {ClipboardContent, ColumnStats, CopySelection, CsvExportResult, CsvExportSource, DatabaseQueryResult, DatabaseTableInfo, Filter, InsertValues, DatabaseConnection, DatabaseSource, TableRef, QueryResult, QueryResultType, QueryRow, QueryRowId, Sort, StatsColumn, ProjectManifest} from "../common/types";

type Pending = { method: string; source: string; resolve: (value: any) => void; reject: (reason: Error) => void; onProgress?: (done: number) => void }

const UNTRACKED_ERRORS = new Set(['Canceled', 'The window was closed.'])

function sourceOf(params: object | null): string {
  const {connection, source} = (params ?? {}) as {connection?: DatabaseConnection, source?: CsvExportSource}
  if (connection) return engineOf(connection)
  if (source?.kind === 'database') return engineOf(source.connection)
  return 'workspace'
}

export class DatabaseApi {
  private channel: MessageChannelMain | null = null
  private databaseProcess: UtilityProcess | null = null
  private requestId: number = 0
  private waitResult: Map<number, Pending> = new Map()

  async makeRequest<T>(method: string, params: object | null = null, port: MessagePortMain | null = null, onProgress?: (done: number) => void): Promise<T> {
    if (!this.databaseProcess) throw new Error('The window was closed.')
    const id = this.requestId++
    const promise = new Promise<T>((resolve, reject) => {
      this.waitResult.set(id, {method, source: sourceOf(params), resolve, reject, onProgress})
    })
    this.databaseProcess!.postMessage({id, method, params}, port ? [port] : undefined)
    return promise
  }

  async initialize(): Promise<void> {
    this.channel = new MessageChannelMain();
    this.databaseProcess = utilityProcess.fork(path.join(__dirname, 'database.cjs'));

    this.channel.port2.start();
    this.channel.port2.on('message', (e) => {
      const pending = this.waitResult.get(e.data.id)
      if (!pending) { return }
      if (e.data.progress !== undefined) {
        pending.onProgress?.(e.data.progress)
        return
      }
      this.waitResult.delete(e.data.id)
      if (e.data.error) {
        const details = e.data.details as ErrorDetails | undefined
        if (!UNTRACKED_ERRORS.has(e.data.error)) track('error', {where: pending.method, source: pending.source, ...details})
        pending.reject(markReported(new Error(e.data.error)))
      } else {
        pending.resolve(e.data.result)
      }
    });

    await this.makeRequest('initialize', null, this.channel.port1)
  }

  dispose(): void {
    this.databaseProcess?.kill()
    this.databaseProcess = null
    this.channel?.port2.close()
    this.channel = null
    for (const pending of this.waitResult.values()) pending.reject(new Error('The window was closed.'))
    this.waitResult.clear()
  }

  async importCsv(options: CsvImportOptions): Promise<QueryResult> {
    return await this.makeRequest('importCsv', options)
  }

  async deleteTable(name: string): Promise<void> {
    await this.makeRequest('deleteTable', {name})
  }

  async renameTable(from: string, to: string): Promise<void> {
    await this.makeRequest('renameTable', {from, to})
  }

  async updateCell(table: string, column: string, rowId: QueryRowId, value: string | null): Promise<QueryRow> {
    return await this.makeRequest('updateCell', {table, column, rowId, value})
  }

  async insertRow(table: string, values: InsertValues): Promise<QueryRow> {
    return await this.makeRequest('insertRow', {table, values})
  }

  async deleteRow(table: string, rowId: QueryRowId): Promise<void> {
    await this.makeRequest('deleteRow', {table, rowId})
  }

  async runQuery(sql: string, replaceTableName: string | null, fromAgent: boolean): Promise<QueryResult> {
    return await this.makeRequest('runQuery', {sql, replaceTableName, fromAgent, reportErrors: false})
  }

  async queryTable(table: string, type: QueryResultType, filters: Filter[], sorts: Sort[]): Promise<QueryResult> {
    return await this.makeRequest('queryTable', {table, type, filters, sorts})
  }

  async loadMore(table: string, filters: Filter[], sorts: Sort[], offset: number): Promise<QueryRow[]> {
    return await this.makeRequest('loadMore', {table, filters, sorts, offset})
  }

  async databaseUpdateCell(connection: DatabaseConnection, table: TableRef, column: string, rowId: QueryRowId, value: string | null): Promise<QueryRow> {
    return await this.makeRequest('database.updateCell', {connection, table, column, rowId, value})
  }

  async databaseInsertRow(connection: DatabaseConnection, table: TableRef, values: InsertValues): Promise<QueryRow> {
    return await this.makeRequest('database.insertRow', {connection, table, values})
  }

  async databaseDeleteRow(connection: DatabaseConnection, table: TableRef, rowId: QueryRowId): Promise<void> {
    await this.makeRequest('database.deleteRow', {connection, table, rowId})
  }

  async databaseViewTable(connection: DatabaseConnection, table: TableRef, filters: Filter[], sorts: Sort[], offset: number): Promise<DatabaseQueryResult> {
    return await this.makeRequest('database.viewTable', {connection, table, filters, sorts, offset})
  }

  async databaseLoadTables(connection: DatabaseConnection): Promise<DatabaseTableInfo[]> {
    return await this.makeRequest('database.loadTables', {connection})
  }

  async databaseRunQuery(connection: DatabaseConnection, sql: string, filters: Filter[], sorts: Sort[], offset: number, readOnly: boolean, reportErrors: boolean): Promise<DatabaseQueryResult> {
    return await this.makeRequest('database.runQuery', {connection, sql, filters, sorts, offset, readOnly, reportErrors})
  }

  async databaseDownload(
    jobId: string,
    connection: DatabaseConnection,
    source: DatabaseSource,
    filters: Filter[],
    sorts: Sort[],
    table: string,
    replace: boolean,
    onProgress: (done: number) => void,
  ): Promise<QueryResult> {
    return await this.makeRequest('database.download', {jobId, connection, source, filters, sorts, table, replace}, null, onProgress)
  }

  async exportCsv(
    jobId: string,
    source: CsvExportSource,
    filters: Filter[],
    sorts: Sort[],
    path: string,
    delimiter: string,
    onProgress: (done: number) => void,
  ): Promise<CsvExportResult> {
    return await this.makeRequest('exportCsv', {jobId, source, filters, sorts, path, delimiter}, null, onProgress)
  }

  async copyCells(
    jobId: string,
    source: CsvExportSource,
    filters: Filter[],
    sorts: Sort[],
    selection: CopySelection,
    onProgress: (done: number) => void,
  ): Promise<ClipboardContent> {
    return await this.makeRequest('copyCells', {jobId, source, filters, sorts, selection}, null, onProgress)
  }

  async aggregateColumns(jobId: string, source: CsvExportSource, filters: Filter[], columns: StatsColumn[]): Promise<ColumnStats[]> {
    return await this.makeRequest('aggregateColumns', {jobId, source, filters, columns})
  }

  async chartRows(jobId: string, source: CsvExportSource, filters: Filter[], sorts: Sort[], columns: StatsColumn[], limit: number): Promise<ChartRows> {
    return await this.makeRequest('chartRows', {jobId, source, filters, sorts, columns, limit})
  }

  async pivotGroups(jobId: string, source: CsvExportSource, filters: Filter[], query: PivotQuery): Promise<PivotGroups> {
    return await this.makeRequest('pivotGroups', {jobId, source, filters, query})
  }

  async saveProject(path: string, manifest: ProjectManifest): Promise<void> {
    await this.makeRequest('saveProject', {path, manifest})
  }

  async loadProject(path: string): Promise<ProjectManifest> {
    return await this.makeRequest('loadProject', {path})
  }

  async cancelJob(jobId: string): Promise<void> {
    await this.makeRequest('cancelJob', {jobId})
  }
}
