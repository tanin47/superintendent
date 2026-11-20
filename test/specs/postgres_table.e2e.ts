import { $, expect } from '@wdio/globals'
import { applyFilter, clearFilter, clickCell, clickSort, deleteSelectedRows, expectTable, exportCsv, openFilter, resultTab, selectRows } from '../pageobjects/workspace.ts'
import { addPostgres, restartWithoutDatabases, openDatabaseTable, withPostgres } from '../pageobjects/postgres.ts'

const DATABASE = 'test_pg'
const COLUMNS = ['id', 'name', 'email']
const HAR = ['1', 'Har', 'har@example.com']
const JOY = ['2', 'Joy', 'joy@example.com']
const ANN = ['3', 'Ann', null]

async function seed(): Promise<void> {
    await withPostgres(async (client) => {
        await client.query('DROP TABLE IF EXISTS users, logs')
        await client.query('CREATE TABLE users (id integer PRIMARY KEY, name text NOT NULL, email text)')
        await client.query(`INSERT INTO users VALUES (1, 'Har', 'har@example.com'), (2, 'Joy', 'joy@example.com'), (3, 'Ann', NULL)`)
        await client.query('CREATE TABLE logs (message text)')
        await client.query(`INSERT INTO logs VALUES ('started'), ('stopped')`)
    })
}

describe('PostgreSQL table', () => {
    beforeEach(async () => {
        await seed()
        await addPostgres(DATABASE)
        await openDatabaseTable(DATABASE, 'users')
        await expectTable({ columns: COLUMNS, rows: [HAR, JOY, ANN] })
    })

    afterEach(async () => {
        await restartWithoutDatabases()
    })

    afterAll(async () => {
        await withPostgres((client) => client.query('DROP TABLE IF EXISTS users, logs'))
    })

    it('sorts a column ascending, descending, then back to unsorted', async () => {
        await clickSort('name')
        await expect(resultTab().$('i.ph-sort-ascending')).toBeDisplayed()
        await expectTable({ columns: COLUMNS, rows: [ANN, HAR, JOY] })

        await clickSort('name')
        await expect(resultTab().$('i.ph-sort-descending')).toBeDisplayed()
        await expectTable({ columns: COLUMNS, rows: [JOY, HAR, ANN] })

        await clickSort('name')
        await expect(resultTab().$('i.ph-sort-descending')).not.toBeExisting()
        await expectTable({ columns: COLUMNS, rows: [HAR, JOY, ANN] })
    })

    it('filters a text column and clears the filter', async () => {
        await applyFilter('name', 'Joy')
        await expectTable({ columns: COLUMNS, rows: [JOY] })

        await clearFilter('name')
        await expectTable({ columns: COLUMNS, rows: [HAR, JOY, ANN] })
    })

    it('filters a number column', async () => {
        await openFilter('id')
        await $('dialog[open] select').selectByVisibleText('>')
        await $('dialog[open] input[type="number"]').setValue('1')
        await $('dialog[open]').$('button=Apply').click()
        await expect(resultTab().$('span=Filtered by id')).toBeDisplayed()
        await expectTable({ columns: COLUMNS, rows: [JOY, ANN] })
    })

    it('filters NULL values', async () => {
        await openFilter('email')
        await $('dialog[open]').$('label=The value is NULL').click()
        await $('dialog[open]').$('button=Apply').click()
        await expect(resultTab().$('span=Filtered by email')).toBeDisplayed()
        await expectTable({ columns: COLUMNS, rows: [ANN] })
    })

    it('edits a cell and saves it to the database', async () => {
        await resultTab().$('button=Edit').click()
        await clickCell(0, 'email')

        await expect($('dialog[open] h3')).toHaveText('Edit email')
        const textarea = $('dialog[open] textarea')
        await expect(textarea).toHaveValue('har@example.com')
        await textarea.setValue('har@new.example.com')
        await $('dialog[open]').$('button=Update').click()
        await expect($('dialog[open]')).not.toBeExisting()
        await expectTable({ columns: COLUMNS, rows: [['1', 'Har', 'har@new.example.com'], JOY, ANN] })

        await clickCell(1, 'email')
        await $('dialog[open]').$('label=NULL').click()
        await $('dialog[open]').$('button=Update').click()
        await expect($('dialog[open]')).not.toBeExisting()
        await expectTable({ columns: COLUMNS, rows: [['1', 'Har', 'har@new.example.com'], ['2', 'Joy', null], ANN] })

        await resultTab().$('button=Done editing').click()
        await expect(resultTab().$('button=Edit')).toBeDisplayed()

        const rows = await withPostgres((client) => client.query('SELECT id, email FROM users ORDER BY id'))
        expect(rows.rows).toEqual([
            { id: 1, email: 'har@new.example.com' },
            { id: 2, email: null },
            { id: 3, email: null },
        ])
    })

    it('shows an error and keeps the value when the update fails', async () => {
        await resultTab().$('button=Edit').click()
        await clickCell(0, 'name')
        await $('dialog[open]').$('label=NULL').click()
        await $('dialog[open]').$('button=Update').click()

        await expect($('dialog[open] textarea.text-error')).toHaveValue(expect.stringContaining('null value in column "name"'))
        await $('dialog[open]').$('button=Cancel').click()
        await expect($('dialog[open]')).not.toBeExisting()
        await expectTable({ columns: COLUMNS, rows: [HAR, JOY, ANN] })
    })

    it('deletes the selected rows from the database', async () => {
        await resultTab().$('button=Edit').click()
        await selectRows(0, 1)
        await deleteSelectedRows('2 rows')
        await expect($('dialog[open]')).not.toBeExisting()
        await expectTable({ columns: COLUMNS, rows: [ANN] })
        await expect(resultTab()).toHaveText(expect.stringContaining('1 row'))

        const rows = await withPostgres((client) => client.query('SELECT id FROM users ORDER BY id'))
        expect(rows.rows).toEqual([{ id: 3 }])
    })

    it('deletes nothing when a selected row no longer exists', async () => {
        await withPostgres((client) => client.query('DELETE FROM users WHERE id = 2'))

        await resultTab().$('button=Edit').click()
        await selectRows(0, 1)
        await deleteSelectedRows('2 rows')
        await expect($('dialog[open] textarea.text-error')).toHaveValue(expect.stringContaining('Only 1 of the 2 rows still exist'))
        await $('dialog[open]').$('button=Cancel').click()
        await expect($('dialog[open]')).not.toBeExisting()
        await expectTable({ columns: COLUMNS, rows: [HAR, JOY, ANN] })

        const rows = await withPostgres((client) => client.query('SELECT id FROM users ORDER BY id'))
        expect(rows.rows).toEqual([{ id: 1 }, { id: 3 }])
    })

    it('disables editing a table without a primary key or unique index', async () => {
        await openDatabaseTable(DATABASE, 'logs')
        await expectTable({ columns: ['message'], rows: [['started'], ['stopped']] })
        await expect(resultTab().$('button=Edit')).toBeDisabled()
    })

    it('exports to CSV', async () => {
        expect(await exportCsv('users', 'No filters or sorts', 3)).toBe(
            'id,name,email\n' +
            '1,Har,har@example.com\n' +
            '2,Joy,joy@example.com\n' +
            '3,Ann,\n'
        )
    })

    it('exports to CSV in the sorted order', async () => {
        await clickSort('name')
        await expectTable({ columns: COLUMNS, rows: [ANN, HAR, JOY] })

        expect(await exportCsv('users', '1 sort applied', 3)).toBe(
            'id,name,email\n' +
            '3,Ann,\n' +
            '1,Har,har@example.com\n' +
            '2,Joy,joy@example.com\n'
        )
    })

    it('exports only the filtered rows to CSV', async () => {
        await applyFilter('name', 'Joy')
        await expectTable({ columns: COLUMNS, rows: [JOY] })

        expect(await exportCsv('users', '1 filter applied', 1)).toBe(
            'id,name,email\n' +
            '2,Joy,joy@example.com\n'
        )
    })

    it('downloads the filtered rows to the Workspace', async () => {
        await applyFilter('name', 'Joy')
        await expectTable({ columns: COLUMNS, rows: [JOY] })

        await resultTab().$('button=Download to Workspace').click()
        const dialog = $('dialog[open]')
        await expect(dialog.$('h3')).toHaveText('Download to Workspace')
        await expect(dialog).toHaveText(expect.stringContaining('1 filter applied'))
        await expect(dialog.$('label*=Workspace table name').$('input')).toHaveValue('users')
        await dialog.$('button=Download').click()
        await expect(dialog).not.toBeExisting()

        await expect(resultTab().$('button=Download to Workspace')).not.toBeExisting()
        await expectTable({ columns: COLUMNS, rows: [JOY] })
        await expect($('div[title^="users\\A Downloaded from test_pg.users"]')).toBeExisting()
    })
})
