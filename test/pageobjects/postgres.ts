import fs from 'node:fs'
import { $, browser, expect } from '@wdio/globals'
import pg from 'pg'
import { databasesFile } from '../paths.ts'
import { queryTab } from './workspace.ts'

export const CONNECTION = {
    host: 'localhost',
    port: 5432,
    database: 'super_test',
    user: 'super_test_user',
    password: 'test',
}

export async function withPostgres<T>(action: (client: pg.Client) => Promise<T>): Promise<T> {
    const client = new pg.Client(CONNECTION)
    await client.connect()
    try {
        return await action(client)
    } finally {
        await client.end()
    }
}

export async function restartWithoutDatabases(): Promise<void> {
    fs.rmSync(databasesFile(), { force: true })
    await browser.reloadSession()
}

export function field(label: string) {
    return $('dialog[open]').$(`label*=${label}`)
}

export async function addPostgres(name: string): Promise<void> {
    await $('button[title="Add database"]').click()
    const dialog = $('dialog[open]')
    await expect(dialog.$('h3')).toHaveText('Add database')
    await dialog.$('button*=PostgreSQL').click()
    await expect(dialog.$('h3')).toHaveText('Add PostgreSQL')

    await field('Name').$('input').setValue(name)
    await field('Host').$('input').setValue(CONNECTION.host)
    await field('Port').$('input').setValue(String(CONNECTION.port))
    await field('Database').$('input').setValue(CONNECTION.database)
    await field('User').$('input').setValue(CONNECTION.user)
    await field('Password').$('input').setValue(CONNECTION.password)
    await field('SSL').$('select').selectByVisibleText('Disable')

    await dialog.$('button=Add').click()
    await expect(dialog).not.toBeExisting()
}

export function databaseItem(name: string) {
    return $(`summary[title^="${name} ·"]`)
}

export async function openDatabaseMenu(name: string): Promise<void> {
    await databaseItem(name).moveTo()
    await databaseItem(name).$('[data-item-menu-trigger]').click()
}

export async function editConnection(name: string): Promise<void> {
    await openDatabaseMenu(name)
    await $('[data-item-menu]').$('button=Edit').click()
    await expect($('dialog[open]').$('h3')).toHaveText('Edit PostgreSQL')
}

export async function openDatabaseTable(database: string, table: string): Promise<void> {
    const details = databaseItem(database).parentElement()
    if (!(await details.getProperty('open'))) await databaseItem(database).click()
    await details.$(`div[title="${table}"]`).click()
}

export async function chooseQuerySource(database: string): Promise<void> {
    const tab = queryTab()
    await tab.$('[title="Where this query runs"]').click()
    await tab.$('ul.dropdown-content').$(`button*=${database}`).click()
    await expect(tab.$('[title="Where this query runs"]')).toHaveText(database)
}
