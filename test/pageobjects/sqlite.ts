import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { $, expect } from '@wdio/globals'
import { field } from './postgres.ts'

export function sqliteFile(cid: string = process.env.WDIO_WORKER_ID!): string {
    return path.resolve(`.wdio/sqlite/${cid}.sqlite`)
}

export function seedSqlite(sql: string): string {
    const file = sqliteFile()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.rmSync(file, { force: true })
    const db = new DatabaseSync(file)
    db.exec(sql)
    db.close()
    return file
}

export function querySqlite(sql: string): Record<string, unknown>[] {
    const db = new DatabaseSync(sqliteFile(), { readOnly: true })
    try {
        return db.prepare(sql).all() as Record<string, unknown>[]
    } finally {
        db.close()
    }
}

export async function addSqlite(name: string, file: string = sqliteFile()): Promise<void> {
    await $('button[title="Add database"]').click()
    const dialog = $('dialog[open]')
    await dialog.$('button*=SQLite').click()
    await expect(dialog.$('h3')).toHaveText('Add SQLite')

    await field('Name').$('input').setValue(name)
    await dialog.$('input[placeholder="/path/to/database.sqlite"]').setValue(file)

    await dialog.$('button=Add').click()
    await expect(dialog).not.toBeExisting()
}
