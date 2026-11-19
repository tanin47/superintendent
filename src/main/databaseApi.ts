import {MessageChannelMain, MessagePortMain, utilityProcess, UtilityProcess} from 'electron';
import * as path from 'node:path';
import type {CsvImportOptions} from '../common/csv';
import type {DatabaseQueryResult, DatabaseTableInfo, Filter, PostgresConnectionConfig, PostgresTableRef, QueryResult, QueryResultType, QueryRow, QueryRowId, Sort} from "../common/types";

type Pending = { resolve: (value: any) => void; reject: (reason: Error) => void }

export class DatabaseApi {
  private channel: MessageChannelMain | null = null
  private databaseProcess: UtilityProcess | null = null
  private requestId: number = 0
  private waitResult: Map<number, Pending> = new Map()

  async makeRequest<T>(method: string, params: object | null = null, port: MessagePortMain | null = null): Promise<T> {
    const id = this.requestId++
    const promise = new Promise<T>((resolve, reject) => {
      this.waitResult.set(id, {resolve, reject})
    })
    console.log(`Invoke method:${method}, id:${id}`, params)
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

  async updateCell(table: string, column: string, rowId: QueryRowId, value: string | null): Promise<void> {
    await this.makeRequest('updateCell', {table, column, rowId, value})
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

  async postgresViewTable(connection: PostgresConnectionConfig, table: PostgresTableRef, filters: Filter[], sorts: Sort[], offset: number): Promise<DatabaseQueryResult> {
    return await this.makeRequest('postgres.viewTable', {connection, table, filters, sorts, offset})
  }

  async postgresLoadTables(connection: PostgresConnectionConfig): Promise<DatabaseTableInfo[]> {
    return await this.makeRequest('postgres.loadTables', {connection})
  }

  async postgresRunQuery(connection: PostgresConnectionConfig, sql: string, filters: Filter[], sorts: Sort[], offset: number): Promise<DatabaseQueryResult> {
    return await this.makeRequest('postgres.runQuery', {connection, sql, filters, sorts, offset})
  }
}
