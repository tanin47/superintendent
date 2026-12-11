import { $, $$, expect } from '@wdio/globals'
import { applyFilter, clearFilter, clickCell, clickSort, deleteRow, expectTable, exportCsv, openFilter, insertModes, openInsertRow, pinnedWarning, resultTab, setInsertMode, setInsertValue, submitInsertRow, restartFresh } from '../pageobjects/workspace.ts'
import { openDatabaseTable } from '../pageobjects/postgres.ts'
import { addMysql, mysqlRows, withMysql } from '../pageobjects/mysql.ts'

const DATABASE = 'test_mysql'
const COLUMNS = ['id', 'name', 'email']
const HAR = ['1', 'Har', 'har@example.com']
const JOY = ['2', 'Joy', 'joy@example.com']
const ANN = ['3', 'Ann', null]

async function seed(): Promise<void> {
    await withMysql(async (client) => {
        await client.query('DROP TABLE IF EXISTS users, logs, events')
        await client.query('CREATE TABLE users (id int PRIMARY KEY AUTO_INCREMENT, name varchar(100) NOT NULL, email varchar(100))')
        await client.query(`INSERT INTO users VALUES (1, 'Har', 'har@example.com'), (2, 'Joy', 'joy@example.com'), (3, 'Ann', NULL)`)
        await client.query('CREATE TABLE logs (message varchar(100))')
        await client.query(`INSERT INTO logs VALUES ('started'), ('stopped')`)
        await client.query('CREATE TABLE events (id int PRIMARY KEY AUTO_INCREMENT, happened_at datetime(6) NOT NULL)')
    })
}

describe('MySQL table', () => {
    beforeEach(async () => {
        await seed()
        await addMysql(DATABASE)
        await openDatabaseTable(DATABASE, 'users')
        await expectTable({ columns: COLUMNS, rows: [HAR, JOY, ANN] })
    })

    afterEach(async () => {
        await restartFresh()
    })

    afterAll(async () => {
        await withMysql((client) => client.query('DROP TABLE IF EXISTS users, logs, events'))
    })

    it('sorts a column ascending, descending, then back to unsorted', async () => {
        await clickSort('name')
        await expectTable({ columns: COLUMNS, rows: [ANN, HAR, JOY] })

        await clickSort('name')
        await expectTable({ columns: COLUMNS, rows: [JOY, HAR, ANN] })

        await clickSort('name')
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
        await expectTable({ columns: COLUMNS, rows: [JOY, ANN] })
    })

    it('filters NULL values', async () => {
        await openFilter('email')
        await $('dialog[open]').$('label=The value is NULL').click()
        await $('dialog[open]').$('button=Apply').click()
        await expectTable({ columns: COLUMNS, rows: [ANN] })
    })

    it('edits a cell and saves it to the database', async () => {
        await resultTab().$('[data-testid="result-edit"]').click()
        await clickCell(0, 'email')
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

        const rows = await mysqlRows('SELECT id, email FROM users ORDER BY id')
        expect(rows).toEqual([
            { id: 1, email: 'har@new.example.com' },
            { id: 2, email: null },
            { id: 3, email: null },
        ])
    })

    it('edits a key column', async () => {
        await resultTab().$('[data-testid="result-edit"]').click()
        await clickCell(0, 'id')
        await $('dialog[open] input[type="number"]').setValue('10')
        await $('dialog[open]').$('button=Update').click()
        await expect($('dialog[open]')).not.toBeExisting()
        await expectTable({ columns: COLUMNS, rows: [['10', 'Har', 'har@example.com'], JOY, ANN] })

        await clickCell(0, 'name')
        await $('dialog[open] textarea').setValue('Harry')
        await $('dialog[open]').$('button=Update').click()
        await expect($('dialog[open]')).not.toBeExisting()

        const rows = await mysqlRows('SELECT id, name FROM users WHERE id = 10')
        expect(rows).toEqual([{ id: 10, name: 'Harry' }])
    })

    it('shows an error and keeps the value when the update fails', async () => {
        await resultTab().$('[data-testid="result-edit"]').click()
        await clickCell(0, 'name')
        await $('dialog[open]').$('label=NULL').click()
        await $('dialog[open]').$('button=Update').click()

        await expect($('dialog[open] textarea.text-error')).toHaveValue(expect.stringContaining("Column 'name' cannot be null"))
        await $('dialog[open]').$('button=Cancel').click()
        await expectTable({ columns: COLUMNS, rows: [HAR, JOY, ANN] })
    })

    it('deletes a row from the database', async () => {
        await resultTab().$('[data-testid="result-edit"]').click()
        await deleteRow(1)
        await expect($('dialog[open]')).not.toBeExisting()
        await expectTable({ columns: COLUMNS, rows: [HAR, ANN] })

        const rows = await mysqlRows('SELECT id FROM users ORDER BY id')
        expect(rows).toEqual([{ id: 1 }, { id: 3 }])
    })

    it('shows an error when the row no longer exists', async () => {
        await withMysql((client) => client.query('DELETE FROM users WHERE id = 2'))

        await resultTab().$('[data-testid="result-edit"]').click()
        await deleteRow(1)
        await expect($('dialog[open] textarea.text-error')).toHaveValue(expect.stringContaining('The row no longer exists'))
        await $('dialog[open]').$('button=Cancel').click()
        await expectTable({ columns: COLUMNS, rows: [HAR, JOY, ANN] })
    })

    it('adds a row and lets the database fill in the AUTO_INCREMENT id', async () => {
        await resultTab().$('[data-testid="result-edit"]').click()
        await openInsertRow('users')
        expect(await insertModes('id')).toEqual(['Value', 'Default'])
        expect(await insertModes('name')).toEqual(['Value'])
        expect(await insertModes('email')).toEqual(['Value', 'NULL'])
        await expect($$('dialog[open] [data-testid="insert-field-expression"]')[0]).toHaveText('AUTO_INCREMENT')
        await setInsertValue('name', 'Bob')
        await submitInsertRow()
        await expect($('dialog[open]')).not.toBeExisting()

        await expectTable({ columns: COLUMNS, rows: [['4', 'Bob', null], HAR, JOY, ANN] })
        await expect(pinnedWarning()).toHaveText(expect.stringContaining('1 new row pinned at the top'))

        const rows = await mysqlRows('SELECT id, name, email FROM users WHERE id = 4')
        expect(rows).toEqual([{ id: 4, name: 'Bob', email: null }])
    })

    it('shows an error when the new row breaks a constraint', async () => {
        await resultTab().$('[data-testid="result-edit"]').click()
        await openInsertRow('users')
        await setInsertValue('id', '1')
        await setInsertValue('name', 'Bob')
        await submitInsertRow()

        await expect($('dialog[open] textarea.text-error')).toHaveValue(expect.stringContaining('Duplicate entry'))
        await $('dialog[open]').$('button=Cancel').click()
        await expectTable({ columns: COLUMNS, rows: [HAR, JOY, ANN] })
    })

    it('fills a timestamp with the current time', async () => {
        await openDatabaseTable(DATABASE, 'events')
        await expectTable({ columns: ['id', 'happened_at'], rows: [] })

        await resultTab().$('[data-testid="result-edit"]').click()
        await openInsertRow('events')
        await setInsertMode('happened_at', 'Now')
        await submitInsertRow()
        await expect($('dialog[open]')).not.toBeExisting()

        const rows = await mysqlRows('SELECT id, TIMESTAMPDIFF(SECOND, happened_at, UTC_TIMESTAMP(6)) < 60 AS recent FROM events')
        expect(rows).toEqual([{ id: 1, recent: 1 }])
    })

    it('shows datetimes in UTC as stored', async () => {
        await withMysql((client) => client.query(`INSERT INTO events VALUES (1, '2024-01-15 10:30:00.123456')`))
        await openDatabaseTable(DATABASE, 'events')
        await expectTable({ columns: ['id', 'happened_at'], rows: [['1', '2024-01-15T10:30:00.123Z']] })
    })

    it('disables editing a table without a primary key or unique index', async () => {
        await openDatabaseTable(DATABASE, 'logs')
        await expectTable({ columns: ['message'], rows: [['started'], ['stopped']] })
        await expect(resultTab().$('[data-testid="result-edit"]')).toBeDisabled()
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

    it('downloads the filtered rows to the Workspace', async () => {
        await applyFilter('name', 'Joy')
        await expectTable({ columns: COLUMNS, rows: [JOY] })

        await resultTab().$('[data-testid="result-download"]').click()
        const dialog = $('dialog[open]')
        await expect(dialog.$('label*=Workspace table name').$('input')).toHaveValue('users')
        await dialog.$('button=Download').click()
        await expect(dialog).not.toBeExisting()

        await expectTable({ columns: COLUMNS, rows: [JOY] })
        await expect($(`div[title^="users\\A Downloaded from ${DATABASE}.users"]`)).toBeExisting()
    })
})
