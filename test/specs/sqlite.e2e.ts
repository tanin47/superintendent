import { $, expect } from '@wdio/globals'
import {
    applyFilter,
    clickCell,
    clickSort,
    deleteRow,
    expectTable,
    exportCsv,
    newQuery,
    openFilter,
    openInsertRow,
    queryTab,
    resultTab,
    runQuery,
    setInsertValue,
    submitInsertRow,
    restartFresh,
} from '../pageobjects/workspace.ts'
import { chooseQuerySource, openDatabaseTable } from '../pageobjects/postgres.ts'
import { addSqlite, querySqlite, seedSqlite } from '../pageobjects/sqlite.ts'

const DATABASE = 'test_sqlite'
const COLUMNS = ['id', 'name', 'email', 'active']
const HAR = ['1', 'Har', 'har@example.com', 'true']
const JOY = ['2', 'Joy', 'joy@example.com', 'false']
const ANN = ['3', 'Ann', null, null]

const SEED = `
    CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT, active BOOLEAN);
    INSERT INTO users VALUES (1, 'Har', 'har@example.com', 1), (2, 'Joy', 'joy@example.com', 0), (3, 'Ann', NULL, NULL);
    CREATE TABLE logs (message TEXT);
    INSERT INTO logs VALUES ('started'), ('stopped');
    CREATE VIEW active_users AS SELECT name FROM users WHERE active;
`

describe('SQLite', () => {
    beforeEach(async () => {
        seedSqlite(SEED)
        await addSqlite(DATABASE)
        await openDatabaseTable(DATABASE, 'users')
        await expectTable({ columns: COLUMNS, rows: [HAR, JOY, ANN] })
    })

    afterEach(async () => {
        await restartFresh()
    })

    it('sorts and filters a table', async () => {
        await clickSort('name')
        await expectTable({ columns: COLUMNS, rows: [ANN, HAR, JOY] })
        await clickSort('name')
        await clickSort('name')

        await openFilter('id')
        await $('dialog[open] select').selectByVisibleText('>')
        await $('dialog[open] input[type="number"]').setValue('1')
        await $('dialog[open]').$('button=Apply').click()
        await expectTable({ columns: COLUMNS, rows: [JOY, ANN] })
    })

    it('edits cells and saves them to the file', async () => {
        await resultTab().$('[data-testid="result-edit"]').click()
        await clickCell(0, 'email')
        await $('dialog[open] textarea').setValue('har@new.example.com')
        await $('dialog[open]').$('button=Update').click()
        await expect($('dialog[open]')).not.toBeExisting()

        await clickCell(1, 'active')
        await $('dialog[open] select').selectByVisibleText('true')
        await $('dialog[open]').$('button=Update').click()
        await expect($('dialog[open]')).not.toBeExisting()
        await expectTable({ columns: COLUMNS, rows: [['1', 'Har', 'har@new.example.com', 'true'], ['2', 'Joy', 'joy@example.com', 'true'], ANN] })

        expect(querySqlite('SELECT id, email, active FROM users ORDER BY id')).toEqual([
            { id: 1, email: 'har@new.example.com', active: 1 },
            { id: 2, email: 'joy@example.com', active: 1 },
            { id: 3, email: null, active: null },
        ])
    })

    it('shows the error when an update breaks a constraint', async () => {
        await resultTab().$('[data-testid="result-edit"]').click()
        await clickCell(0, 'name')
        await $('dialog[open]').$('label=NULL').click()
        await $('dialog[open]').$('button=Update').click()

        await expect($('dialog[open] textarea.text-error')).toHaveValue(expect.stringContaining('NOT NULL constraint failed: users.name'))
        await $('dialog[open]').$('button=Cancel').click()
        await expectTable({ columns: COLUMNS, rows: [HAR, JOY, ANN] })
    })

    it('edits and deletes rows of a table without a primary key', async () => {
        await openDatabaseTable(DATABASE, 'logs')
        await expectTable({ columns: ['message'], rows: [['started'], ['stopped']] })

        await resultTab().$('[data-testid="result-edit"]').click()
        await clickCell(0, 'message')
        await $('dialog[open] textarea').setValue('booted')
        await $('dialog[open]').$('button=Update').click()
        await expect($('dialog[open]')).not.toBeExisting()
        await deleteRow(1)
        await expect($('dialog[open]')).not.toBeExisting()

        await expectTable({ columns: ['message'], rows: [['booted']] })
        expect(querySqlite('SELECT message FROM logs')).toEqual([{ message: 'booted' }])
    })

    it('adds a row and lets SQLite fill in the row id', async () => {
        await resultTab().$('[data-testid="result-edit"]').click()
        await openInsertRow('users')
        await setInsertValue('name', 'Bob')
        await submitInsertRow()
        await expect($('dialog[open]')).not.toBeExisting()
        await expectTable({ columns: COLUMNS, rows: [['4', 'Bob', null, null], HAR, JOY, ANN] })

        expect(querySqlite('SELECT id, name, email FROM users WHERE id = 4')).toEqual([{ id: 4, name: 'Bob', email: null }])
    })

    it('does not allow editing a view', async () => {
        await openDatabaseTable(DATABASE, 'active_users')
        await expectTable({ columns: ['name'], rows: [['Har']] })
        await expect(resultTab().$('[data-testid="result-edit"]')).toBeDisabled()
    })

    it('runs a query and filters a computed column as a number', async () => {
        await chooseQuerySource(DATABASE)
        await runQuery('SELECT name, id * 5 AS points FROM users ORDER BY id')
        await expectTable({ columns: ['name', 'points'], rows: [['Har', '5'], ['Joy', '10'], ['Ann', '15']] })

        await openFilter('points')
        await $('dialog[open] select').selectByVisibleText('>')
        await $('dialog[open] input[type="number"]').setValue('9')
        await $('dialog[open]').$('button=Apply').click()
        await expectTable({ columns: ['name', 'points'], rows: [['Joy', '10'], ['Ann', '15']] })
    })

    it('refuses to run more than one statement', async () => {
        await chooseQuerySource(DATABASE)
        await runQuery('SELECT name FROM users; DELETE FROM users')
        await expect(queryTab().$('pre.text-error')).toHaveText('Only one query can run at a time. Run each query in its own tab.')
        expect(querySqlite('SELECT count(*) AS n FROM users')).toEqual([{ n: 3 }])
    })

    it('exports the filtered rows to CSV', async () => {
        await applyFilter('name', 'Joy')
        await expectTable({ columns: COLUMNS, rows: [JOY] })

        expect(await exportCsv('users', '1 filter applied', 1)).toBe(
            'id,name,email,active\n' +
            '2,Joy,joy@example.com,false\n'
        )
    })

    it('downloads a table to the Workspace and queries it there', async () => {
        await resultTab().$('[data-testid="result-download"]').click()
        const dialog = $('dialog[open]')
        await dialog.$('button=Download').click()
        await expect(dialog).not.toBeExisting()
        await expectTable({ columns: COLUMNS, rows: [HAR, JOY, ANN] })

        await newQuery()
        await runQuery('SELECT name FROM users WHERE active ORDER BY name')
        await expectTable({ columns: ['name'], rows: [['Har']] })
    })

    it('explains when the file does not exist', async () => {
        await $('button[title="Add database"]').click()
        const dialog = $('dialog[open]')
        await dialog.$('button*=SQLite').click()
        await dialog.$('input[placeholder="/path/to/database.sqlite"]').setValue('/nonexistent/missing.sqlite')
        await dialog.$('button=Add').click()
        await expect(dialog.$('textarea.text-error')).toHaveValue(expect.stringContaining("/nonexistent/missing.sqlite doesn't exist."))
    })
})
