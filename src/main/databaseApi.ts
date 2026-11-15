import {MessageChannelMain, MessagePortMain, utilityProcess, UtilityProcess} from 'electron';
import * as path from 'node:path';

export class DatabaseApi {
  private port: MessagePortMain | null = null
  private databaseProcess: UtilityProcess | null = null
  private requestId: number = 0
  private waitResult: Map<number, (value: any | PromiseLike<any>) => void> = new Map()

  async initialize(): Promise<void> {
    const { port1, port2 } = new MessageChannelMain();
    this.databaseProcess = utilityProcess.fork(path.join(__dirname, 'database.cjs'));

    this.port = port2;
    this.port.start();
    this.port.on('message', (e) => {
      if (this.waitResult.has(e.data.id)) {
        const resolve = this.waitResult.get(e.data.id)
        if (resolve) { resolve(e.data.result) }
      }
    });

    const id = this.requestId++
    const promise = new Promise<void>((resolve, reject) => {
      this.waitResult.set(id, resolve)
    })
    console.log('Invoke initialize', id)
    this.databaseProcess.postMessage({id: id, method: 'initialize'}, [port1]);
    return promise
  }

  async query(sql: string): Promise<string> {
    const id = this.requestId++
    const promise = new Promise<string>((resolve, reject) => {
      this.waitResult.set(id, resolve)
    })
    console.log('Invoke query', id, sql)
    this.databaseProcess!.postMessage({id, method: 'query', params: {sql}})

    return promise
  }
}
