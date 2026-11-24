import fs from 'node:fs'
import { DuckDBInstance } from '@duckdb/node-api'
import { machineFile, projectFile } from '../paths.ts'

export async function readProjectManifest(file: string = projectFile()): Promise<any> {
    const instance = await DuckDBInstance.create(file, { access_mode: 'READ_ONLY' })
    const connection = await instance.connect()
    try {
        const reader = await connection.runAndReadAll('SELECT manifest FROM super_workspace.manifest')
        return JSON.parse(String(reader.getRows()[0][0]))
    } finally {
        connection.closeSync()
        instance.closeSync()
    }
}

export function readMachineFile(): string {
    return fs.existsSync(machineFile()) ? fs.readFileSync(machineFile(), 'utf8') : ''
}
