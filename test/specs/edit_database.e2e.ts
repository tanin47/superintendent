import fs from 'node:fs'
import { $, browser, expect } from '@wdio/globals'
import { expectTable } from '../pageobjects/workspace.ts'
import { addPostgres, CONNECTION, editConnection, field, openDatabaseTable, restartWithoutDatabases, withPostgres } from '../pageobjects/postgres.ts'
import { databasesFile } from '../paths.ts'

const DATABASE = 'edit_pg'

function dialog() {
    return $('dialog[open]')
}

describe('Edit database connection', () => {
    beforeEach(async () => {
        await withPostgres(async (client) => {
            await client.query('DROP TABLE IF EXISTS cars')
            await client.query('CREATE TABLE cars (id integer PRIMARY KEY, make text)')
            await client.query(`INSERT INTO cars VALUES (1, 'Saab'), (2, 'Volvo')`)
        })
        await addPostgres(DATABASE)
    })

    afterEach(async () => {
        await restartWithoutDatabases()
    })

    afterAll(async () => {
        await withPostgres((client) => client.query('DROP TABLE IF EXISTS cars'))
    })

    it('shows the current connection', async () => {
        await editConnection(DATABASE)

        await expect(field('Name').$('input')).toHaveValue(DATABASE)
        await expect(field('Host').$('input')).toHaveValue(CONNECTION.host)
        await expect(field('Port').$('input')).toHaveValue(String(CONNECTION.port))
        await expect(field('Database').$('input')).toHaveValue(CONNECTION.database)
        await expect(field('User').$('input')).toHaveValue(CONNECTION.user)
        await expect(field('Password').$('input')).toHaveValue(CONNECTION.password)
        await expect(field('SSL').$('select')).toHaveValue('disable')
    })

    it('keeps the old connection when the new one fails', async () => {
        await editConnection(DATABASE)
        await field('Password').$('input').setValue('wrong')
        await dialog().$('button=Save').click()

        await expect(dialog().$('textarea.text-error')).toHaveValue(expect.stringContaining('password authentication failed'))
        await dialog().$('button=Cancel').click()
        await expect(dialog()).not.toBeExisting()

        await openDatabaseTable(DATABASE, 'cars')
        await expectTable({ columns: ['id', 'make'], rows: [['1', 'Saab'], ['2', 'Volvo']] })
    })

    it('saves the new connection and uses it after the app reopens', async () => {
        await editConnection(DATABASE)
        await field('SSL').$('select').selectByVisibleText('Prefer')
        await dialog().$('button=Save').click()
        await expect(dialog()).not.toBeExisting()
        await browser.waitUntil(() => fs.readFileSync(databasesFile(), 'utf8').includes('"ssl": "prefer"'))

        await browser.reloadSession()

        await editConnection(DATABASE)
        await expect(field('SSL').$('select')).toHaveValue('prefer')
        await dialog().$('button=Cancel').click()

        await openDatabaseTable(DATABASE, 'cars')
        await expectTable({ columns: ['id', 'make'], rows: [['1', 'Saab'], ['2', 'Volvo']] })
    })
})
