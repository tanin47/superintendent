import { $, $$, expect } from '@wdio/globals'
import { applyFilter, clearFilter, clickCell, clickSort, deleteRow, expectTable, exportCsv, openFilter, insertModes, openInsertRow, pinnedWarning, resultTab, setInsertMode, setInsertValue, submitInsertRow, restartFresh } from '../pageobjects/workspace.ts'
import { openDatabaseTable } from '../pageobjects/postgres.ts'
import { addSqlServer, describeSqlServer, sqlServerBatch, sqlServerRows } from '../pageobjects/sqlserver.ts'

const DATABASE = 'test_sqlserver'
const COLUMNS = ['id', 'name', 'email']
const HAR = ['1', 'Har', 'har@example.com']
const JOY = ['2', 'Joy', 'joy@example.com']
const ANN = ['3', 'Ann', null]
const TABLES = 'users, logs, events, tags, readings'

async function seed(): Promise<void> {
    await sqlServerBatch(`
        DROP TABLE IF EXISTS ${TABLES};
        CREATE TABLE users (id int IDENTITY PRIMARY KEY, name nvarchar(100) NOT NULL, email nvarchar(100));
        INSERT INTO users (name, email) VALUES ('Har', 'har@example.com'), ('Joy', 'joy@example.com'), ('Ann', NULL);
        CREATE TABLE logs (message nvarchar(100));
        INSERT INTO logs VALUES ('started'), ('stopped');
        CREATE TABLE events (id int IDENTITY PRIMARY KEY, happened_at datetime2 NOT NULL);
        CREATE TABLE tags (name nvarchar(50) PRIMARY KEY);
        INSERT INTO tags VALUES ('red');
        CREATE TABLE readings (taken_at datetime2 PRIMARY KEY, value int);
        INSERT INTO readings VALUES ('2024-01-15 10:30:00.1234567', 1);
    `)
}

describeSqlServer('SQL Server table', () => {
    beforeEach(async () => {
        await seed()
        await addSqlServer(DATABASE)
        await openDatabaseTable(DATABASE, 'users')
        await expectTable({ columns: COLUMNS, rows: [HAR, JOY, ANN] })
    })

    afterEach(async () => {
        await restartFresh()
    })

    afterAll(async () => {
        await sqlServerBatch(`DROP TABLE IF EXISTS ${TABLES}`)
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

        const rows = await sqlServerRows('SELECT id, email FROM users ORDER BY id')
        expect(rows).toEqual([
            { id: 1, email: 'har@new.example.com' },
            { id: 2, email: null },
            { id: 3, email: null },
        ])
    })

    it('edits a row whose key is a datetime2 with more precision than milliseconds', async () => {
        await openDatabaseTable(DATABASE, 'readings')
        await expectTable({ columns: ['taken_at', 'value'], rows: [['2024-01-15T10:30:00.123Z', '1']] })

        await resultTab().$('[data-testid="result-edit"]').click()
        await clickCell(0, 'value')
        await $('dialog[open] input[type="number"]').setValue('2')
        await $('dialog[open]').$('button=Update').click()
        await expect($('dialog[open]')).not.toBeExisting()
        await expectTable({ columns: ['taken_at', 'value'], rows: [['2024-01-15T10:30:00.123Z', '2']] })

        const rows = await sqlServerRows('SELECT value FROM readings')
        expect(rows).toEqual([{ value: 2 }])
    })

    it('shows an error and keeps the value when the update fails', async () => {
        await resultTab().$('[data-testid="result-edit"]').click()
        await clickCell(0, 'name')
        await $('dialog[open]').$('label=NULL').click()
        await $('dialog[open]').$('button=Update').click()

        await expect($('dialog[open] textarea.text-error')).toHaveValue(expect.stringContaining("Cannot insert the value NULL into column 'name'"))
        await $('dialog[open]').$('button=Cancel').click()
        await expectTable({ columns: COLUMNS, rows: [HAR, JOY, ANN] })
    })

    it('deletes a row from the database', async () => {
        await resultTab().$('[data-testid="result-edit"]').click()
        await deleteRow(1)
        await expect($('dialog[open]')).not.toBeExisting()
        await expectTable({ columns: COLUMNS, rows: [HAR, ANN] })

        const rows = await sqlServerRows('SELECT id FROM users ORDER BY id')
        expect(rows).toEqual([{ id: 1 }, { id: 3 }])
    })

    it('shows an error when the row no longer exists', async () => {
        await sqlServerBatch('DELETE FROM users WHERE id = 2')

        await resultTab().$('[data-testid="result-edit"]').click()
        await deleteRow(1)
        await expect($('dialog[open] textarea.text-error')).toHaveValue(expect.stringContaining('The row no longer exists'))
        await $('dialog[open]').$('button=Cancel').click()
        await expectTable({ columns: COLUMNS, rows: [HAR, JOY, ANN] })
    })

    it('adds a row and lets the database fill in the IDENTITY id', async () => {
        await resultTab().$('[data-testid="result-edit"]').click()
        await openInsertRow('users')
        expect(await insertModes('name')).toEqual(['Value'])
        expect(await insertModes('email')).toEqual(['Value', 'NULL'])
        const id = $$('dialog[open] [data-testid="insert-field"]')[0]
        await expect(id).toHaveText(expect.stringContaining('Generated'))
        await expect(id).toHaveText(expect.stringContaining('IDENTITY'))
        await setInsertValue('name', 'Bob')
        await submitInsertRow()
        await expect($('dialog[open]')).not.toBeExisting()

        await expectTable({ columns: COLUMNS, rows: [['4', 'Bob', null], HAR, JOY, ANN] })
        await expect(pinnedWarning()).toHaveText(expect.stringContaining('1 new row pinned at the top'))

        const rows = await sqlServerRows('SELECT id, name, email FROM users WHERE id = 4')
        expect(rows).toEqual([{ id: 4, name: 'Bob', email: null }])
    })

    it('shows an error when the new row breaks a constraint', async () => {
        await openDatabaseTable(DATABASE, 'tags')
        await expectTable({ columns: ['name'], rows: [['red']] })

        await resultTab().$('[data-testid="result-edit"]').click()
        await openInsertRow('tags')
        await setInsertValue('name', 'red')
        await submitInsertRow()

        await expect($('dialog[open] textarea.text-error')).toHaveValue(expect.stringContaining('Violation of PRIMARY KEY constraint'))
        await $('dialog[open]').$('button=Cancel').click()
        await expectTable({ columns: ['name'], rows: [['red']] })
    })

    it('fills a timestamp with the current time', async () => {
        await openDatabaseTable(DATABASE, 'events')
        await expectTable({ columns: ['id', 'happened_at'], rows: [] })

        await resultTab().$('[data-testid="result-edit"]').click()
        await openInsertRow('events')
        await setInsertMode('happened_at', 'Now')
        await submitInsertRow()
        await expect($('dialog[open]')).not.toBeExisting()

        const rows = await sqlServerRows('SELECT id, CASE WHEN ABS(DATEDIFF(SECOND, happened_at, SYSUTCDATETIME())) < 60 THEN 1 ELSE 0 END AS recent FROM events')
        expect(rows).toEqual([{ id: 1, recent: 1 }])
    })

    it('shows datetimes in UTC as stored', async () => {
        await sqlServerBatch(`INSERT INTO events VALUES ('2024-01-15 10:30:00.123456')`)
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
