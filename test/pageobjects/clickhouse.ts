import { $, expect } from '@wdio/globals'
import { field } from './postgres.ts'

export const CLICKHOUSE = {
    host: process.env.CLICKHOUSE_HOST ?? 'localhost',
    port: Number(process.env.CLICKHOUSE_PORT ?? 58123),
    https: process.env.CLICKHOUSE_HTTPS === '1',
    database: 'super_test',
    user: 'super_test_user',
    password: 'test',
}

export async function runClickhouse(sql: string, database: string | null = CLICKHOUSE.database): Promise<string> {
    const url = new URL(`${CLICKHOUSE.https ? 'https' : 'http'}://${CLICKHOUSE.host}:${CLICKHOUSE.port}/`)
    if (database !== null) url.searchParams.set('database', database)
    const response = await fetch(url, {
        method: 'POST',
        body: sql,
        headers: { 'X-ClickHouse-User': CLICKHOUSE.user, 'X-ClickHouse-Key': CLICKHOUSE.password },
    })
    const text = await response.text()
    if (!response.ok) throw new Error(text)
    return text
}

export async function seedClickhouse(statements: string[]): Promise<void> {
    await runClickhouse(`DROP DATABASE IF EXISTS ${CLICKHOUSE.database}`, null)
    await runClickhouse(`CREATE DATABASE ${CLICKHOUSE.database}`, null)
    for (const statement of statements) await runClickhouse(statement)
}

export async function addClickhouse(name: string, password: string = CLICKHOUSE.password): Promise<void> {
    await $('button[title="Add database"]').click()
    const dialog = $('dialog[open]')
    await dialog.$('button*=ClickHouse').click()
    await expect(dialog.$('h3')).toHaveText('Add ClickHouse')

    await field('Name').$('input').setValue(name)
    if (!CLICKHOUSE.https) await dialog.$('label*=Use HTTPS').$('input').click()
    await field('Host').$('input').setValue(CLICKHOUSE.host)
    await field('Port').$('input').setValue(String(CLICKHOUSE.port))
    await field('Database').$('input').setValue(CLICKHOUSE.database)
    await field('User').$('input').setValue(CLICKHOUSE.user)
    await field('Password').$('input').setValue(password)

    await dialog.$('button=Add').click()
}
