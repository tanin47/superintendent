import path from 'node:path'

export const CSV_DIR = path.resolve('test/csvs')
export const EXPORTS_DIR = path.resolve('.wdio/exports')
export const WORKSPACE_FILE = path.resolve('.wdio/workspaces/test.superdb')
export const DATABASES_DIR = path.resolve('.wdio/databases')

export function exportDir(cid: string = process.env.WDIO_WORKER_ID!): string {
    return path.join(EXPORTS_DIR, cid)
}

export function preferencesFile(cid: string = process.env.WDIO_WORKER_ID!): string {
    return path.join(DATABASES_DIR, `${cid}.preferences.json`)
}

export function databasesFile(cid: string = process.env.WDIO_WORKER_ID!): string {
    return path.join(DATABASES_DIR, `${cid}.json`)
}
