import fs from 'node:fs'
import { $, browser, expect } from '@wdio/globals'
import { clickSort, expectTable } from '../pageobjects/workspace.ts'
import { addPostgres, databaseItem, editConnection, field, openDatabaseTable, restartWithoutDatabases, withPostgres } from '../pageobjects/postgres.ts'
import { databasesFile } from '../paths.ts'

const DATABASE = 'rename_pg'
const RENAMED = 'renamed_pg'
const COLUMNS = ['id', 'name']
const REX = ['1', 'Rex']
const TOM = ['2', 'Tom']

function dialog() {
    return $('dialog[open]')
}

describe('Rename database', () => {
    beforeEach(async () => {
        await withPostgres(async (client) => {
            await client.query('DROP TABLE IF EXISTS dogs')
            await client.query('CREATE TABLE dogs (id integer PRIMARY KEY, name text)')
            await client.query(`INSERT INTO dogs VALUES (1, 'Rex'), (2, 'Tom')`)
        })
        await addPostgres(DATABASE)
    })

    afterEach(async () => {
        await restartWithoutDatabases()
    })

    afterAll(async () => {
        await withPostgres((client) => client.query('DROP TABLE IF EXISTS dogs'))
    })

    it('renames the database and keeps the open tabs working', async () => {
        await openDatabaseTable(DATABASE, 'dogs')
        await expectTable({ columns: COLUMNS, rows: [REX, TOM] })

        await editConnection(DATABASE)
        await field('Name').$('input').setValue(RENAMED)
        await dialog().$('button=Save').click()
        await expect(dialog()).not.toBeExisting()

        await expect(databaseItem(RENAMED)).toBeDisplayed()
        await expect(databaseItem(DATABASE)).not.toBeExisting()
        await expect($(`[title="dogs · ${RENAMED}"]`)).toBeDisplayed()

        await clickSort('name')
        await clickSort('name')
        await expectTable({ columns: COLUMNS, rows: [TOM, REX] })

        await browser.waitUntil(() => fs.readFileSync(databasesFile(), 'utf8').includes(RENAMED))
        await browser.reloadSession()
        await expect(databaseItem(RENAMED)).toBeDisplayed()
        await expect(databaseItem(DATABASE)).not.toBeExisting()
        await openDatabaseTable(RENAMED, 'dogs')
        await expectTable({ columns: COLUMNS, rows: [REX, TOM] })
    })

    it('does not allow a name that is already taken', async () => {
        await addPostgres(RENAMED)

        await editConnection(DATABASE)
        await field('Name').$('input').setValue(RENAMED)
        await expect(dialog().$('p.text-error')).toHaveText(`A database named "${RENAMED}" already exists.`)
        await expect(dialog().$('button=Save')).toBeDisabled()
        await dialog().$('button=Cancel').click()

        await expect(databaseItem(DATABASE)).toBeDisplayed()
        await expect(databaseItem(RENAMED)).toBeDisplayed()
    })
})
