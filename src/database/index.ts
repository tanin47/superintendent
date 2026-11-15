import {MessageEvent, MessagePortMain} from 'electron';
import {DuckDBConnection, DuckDBInstance} from "@duckdb/node-api";

console.log('The database process is starting...')

let instance: DuckDBInstance | null = null
let connection: DuckDBConnection | null = null
let port: MessagePortMain | null = null

process.parentPort.on('message', (e) => {
  console.log('Received', e)
  void handleMethodCall(e)
})

async function handleMethodCall(e: MessageEvent): Promise<void> {
  const data = e.data
  console.log('Received', data)
  switch (data.method) {
    case 'initialize':
      await initialize(e.ports)
      port!.postMessage({id: data.id, result: null})
      break
    case 'query':
      const result = await query(data.params)
      console.log('Replied', result)
      port!.postMessage({id: data.id, result})
      break
  }
}

async function initialize(ports: readonly MessagePortMain[]): Promise<void> {
  port = ports[0]
  console.log('Received a port from the main process')

  instance = await DuckDBInstance.create(':memory:');
  connection = await instance.connect();
  console.log('The database is initialized')
}

async function query({sql}: {sql: string}): Promise<string> {
  const reader = await connection!.runAndReadAll(sql)
  return JSON.stringify(reader.getRowsJson())
}
