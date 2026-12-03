import { $, expect } from '@wdio/globals'
import sql from 'mssql'
import { field } from './postgres.ts'

export const SQLSERVER = {
    host: process.env.SQLSERVER_HOST ?? '127.0.0.1',
    port: Number(process.env.SQLSERVER_PORT ?? 51433),
    database: 'super_test',
    user: 'super_test_user',
    password: 'test',
}

// SQL Server only runs on x64 Linux and Windows, so CI tests it on Linux and skips it elsewhere.
export const describeSqlServer = process.env.SKIP_SQLSERVER ? xdescribe : describe

export async function withSqlServer<T>(action: (pool: sql.ConnectionPool) => Promise<T>): Promise<T> {
    const pool = new sql.ConnectionPool({
        server: SQLSERVER.host,
        port: SQLSERVER.port,
        database: SQLSERVER.database,
        user: SQLSERVER.user,
        password: SQLSERVER.password,
        options: { encrypt: true, trustServerCertificate: true },
    })
    await pool.connect()
    try {
        return await action(pool)
    } finally {
        await pool.close()
    }
}

export async function sqlServerRows(text: string): Promise<Record<string, unknown>[]> {
    return withSqlServer(async (pool) => (await pool.request().query(text)).recordset.map((row) => ({ ...row })))
}

export async function sqlServerBatch(text: string): Promise<void> {
    await withSqlServer((pool) => pool.request().batch(text))
}

export async function addSqlServer(name: string, password: string = SQLSERVER.password): Promise<void> {
    await $('button[title="Add database"]').click()
    const dialog = $('dialog[open]')
    await dialog.$('button*=SQL Server').click()
    await expect(dialog.$('h3')).toHaveText('Add SQL Server')

    await field('Name').$('input').setValue(name)
    await field('Host').$('input').setValue(SQLSERVER.host)
    await field('Port').$('input').setValue(String(SQLSERVER.port))
    await field('Database').$('input').setValue(SQLSERVER.database)
    await field('User').$('input').setValue(SQLSERVER.user)
    await field('Password').$('input').setValue(password)

    await dialog.$('button=Add').click()
    await expect(dialog).not.toBeExisting()
}
