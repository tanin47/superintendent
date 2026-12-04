import path from 'node:path'

export const CSV_DIR = path.resolve('test/csvs')
export const EXPORTS_DIR = path.resolve('.wdio/exports')
export const DATABASES_DIR = path.resolve('.wdio/databases')
export const FAKE_CLAUDE = path.resolve('test/fake-claude.mjs')
export const FAKE_CODEX = path.resolve('test/fake-codex.mjs')

export function exportDir(cid: string = process.env.WDIO_WORKER_ID!): string {
    return path.join(EXPORTS_DIR, cid)
}

export function preferencesFile(cid: string = process.env.WDIO_WORKER_ID!): string {
    return path.join(DATABASES_DIR, `${cid}.preferences.json`)
}

export function projectFile(cid: string = process.env.WDIO_WORKER_ID!): string {
    return path.resolve('.wdio/projects', cid, 'test.super')
}

export function machineFile(cid: string = process.env.WDIO_WORKER_ID!): string {
    return path.join(DATABASES_DIR, `${cid}.machine.json`)
}

export function historyFile(cid: string = process.env.WDIO_WORKER_ID!): string {
    return path.join(DATABASES_DIR, `${cid}.history.json`)
}

export function mcpFile(cid: string = process.env.WDIO_WORKER_ID!): string {
    return path.join(DATABASES_DIR, `${cid}.mcp.json`)
}

export function mcpPort(cid: string = process.env.WDIO_WORKER_ID!): number {
    return 27873 + Number(cid.split('-').pop())
}

export function userDataDir(cid: string = process.env.WDIO_WORKER_ID!): string {
    return path.resolve('.wdio/user-data', cid, 'profile')
}
