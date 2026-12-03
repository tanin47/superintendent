import { $, expect } from '@wdio/globals'
import mysql from 'mysql2/promise'
import { field } from './postgres.ts'

export const MYSQL = {
    host: process.env.MYSQL_HOST ?? '127.0.0.1',
    port: Number(process.env.MYSQL_PORT ?? 53306),
    database: 'super_test',
    user: 'super_test_user',
    password: 'test',
}

export async function withMysql<T>(action: (client: mysql.Connection) => Promise<T>): Promise<T> {
    const options = { ...MYSQL, dateStrings: true, timezone: 'Z' }
    const client = await mysql.createConnection({ ...options, ssl: { rejectUnauthorized: false } }).catch((error) => {
        if (error.code !== 'HANDSHAKE_NO_SSL_SUPPORT') throw error
        return mysql.createConnection(options)
    })
    try {
        return await action(client)
    } finally {
        await client.end()
    }
}

export async function mysqlRows(sql: string): Promise<Record<string, unknown>[]> {
    return withMysql(async (client) => {
        const [rows] = await client.query<mysql.RowDataPacket[]>(sql)
        return rows.map((row) => ({ ...row }))
    })
}

export async function addMysql(name: string, password: string = MYSQL.password): Promise<void> {
    await $('button[title="Add database"]').click()
    const dialog = $('dialog[open]')
    await dialog.$('button*=MySQL').click()
    await expect(dialog.$('h3')).toHaveText('Add MySQL')

    await field('Name').$('input').setValue(name)
    await field('Host').$('input').setValue(MYSQL.host)
    await field('Port').$('input').setValue(String(MYSQL.port))
    await field('Database').$('input').setValue(MYSQL.database)
    await field('User').$('input').setValue(MYSQL.user)
    await field('Password').$('input').setValue(password)

    await dialog.$('button=Add').click()
    await expect(dialog).not.toBeExisting()
}
