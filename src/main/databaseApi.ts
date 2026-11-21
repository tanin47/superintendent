import {MessageChannelMain, MessagePortMain, utilityProcess, UtilityProcess} from 'electron';
import * as path from 'node:path';
import type {CsvImportOptions} from '../common/csv';
import {redactSecrets} from '../common/redact';
import type {ClipboardContent, CopySelection, CsvExportResult, CsvExportSource, DatabaseQueryResult, DatabaseTableInfo, Filter, InsertValues, PostgresConnectionConfig, PostgresSource, PostgresTableRef, QueryResult, QueryResultType, QueryRow, QueryRowId, Sort, WorkspaceManifest} from "../common/types";

type Pending = { resolve: (value: any) => void; reject: (reason: Error) => void; onProgress?: (done: number) => void }

export class DatabaseApi {
  private channel: MessageChannelMain | null = null
  private databaseProcess: UtilityProcess | null = null
  private requestId: number = 0
  private waitResult: Map<number, Pending> = new Map()

  async makeRequest<T>(method: string, params: object | null = null, port: MessagePortMain | null = null, onProgress?: (done: number) => void): Promise<T> {
    const id = this.requestId++
    const promise = new Promise<T>((resolve, reject) => {
      this.waitResult.set(id, {resolve, reject, onProgress})
    })
    console.log(`Invoke method:${method}, id:${id}`, redactSecrets(params))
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
        pending.reject(new Error(e.data.error))
      } else {
        pending.resolve(e.data.result)
      }
    });

    await this.makeRequest('initialize', null, this.channel.port1)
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

  async runQuery(sql: string, replaceTableName: string | null): Promise<QueryResult> {
    return await this.makeRequest('runQuery', {sql, replaceTableName})
  }

  async queryTable(table: string, type: QueryResultType, filters: Filter[], sorts: Sort[]): Promise<QueryResult> {
    return await this.makeRequest('queryTable', {table, type, filters, sorts})
  }

  async loadMore(table: string, filters: Filter[], sorts: Sort[], offset: number): Promise<QueryRow[]> {
    return await this.makeRequest('loadMore', {table, filters, sorts, offset})
  }

  async postgresUpdateCell(connection: PostgresConnectionConfig, table: PostgresTableRef, column: string, rowId: QueryRowId, value: string | null): Promise<QueryRow> {
    return await this.makeRequest('postgres.updateCell', {connection, table, column, rowId, value})
  }

  async postgresInsertRow(connection: PostgresConnectionConfig, table: PostgresTableRef, values: InsertValues): Promise<QueryRow> {
    return await this.makeRequest('postgres.insertRow', {connection, table, values})
  }

  async postgresDeleteRow(connection: PostgresConnectionConfig, table: PostgresTableRef, rowId: QueryRowId): Promise<void> {
    await this.makeRequest('postgres.deleteRow', {connection, table, rowId})
  }

  async postgresViewTable(connection: PostgresConnectionConfig, table: PostgresTableRef, filters: Filter[], sorts: Sort[], offset: number): Promise<DatabaseQueryResult> {
    return await this.makeRequest('postgres.viewTable', {connection, table, filters, sorts, offset})
  }

  async postgresLoadTables(connection: PostgresConnectionConfig): Promise<DatabaseTableInfo[]> {
    return await this.makeRequest('postgres.loadTables', {connection})
  }

  async postgresRunQuery(connection: PostgresConnectionConfig, sql: string, filters: Filter[], sorts: Sort[], offset: number): Promise<DatabaseQueryResult> {
    return await this.makeRequest('postgres.runQuery', {connection, sql, filters, sorts, offset})
  }

  async postgresDownload(
    jobId: string,
    connection: PostgresConnectionConfig,
    source: PostgresSource,
    filters: Filter[],
    sorts: Sort[],
    table: string,
    replace: boolean,
    onProgress: (done: number) => void,
  ): Promise<QueryResult> {
    return await this.makeRequest('postgres.download', {jobId, connection, source, filters, sorts, table, replace}, null, onProgress)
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

  async saveWorkspace(path: string, manifest: WorkspaceManifest): Promise<void> {
    await this.makeRequest('saveWorkspace', {path, manifest})
  }

  async loadWorkspace(path: string): Promise<WorkspaceManifest> {
    return await this.makeRequest('loadWorkspace', {path})
  }

  async cancelJob(jobId: string): Promise<void> {
    await this.makeRequest('cancelJob', {jobId})
  }
}
