import { $, expect } from '@wdio/globals'
import {
    applyFilter,
    clickSort,
    expectTable,
    exportCsv,
    newQuery,
    openFilter,
    queryTab,
    resultTab,
    runQuery,
    restartFresh,
} from '../pageobjects/workspace.ts'
import { chooseQuerySource, openDatabaseTable } from '../pageobjects/postgres.ts'
import { addClickhouse, runClickhouse, seedClickhouse } from '../pageobjects/clickhouse.ts'

const DATABASE = 'test_ch'
const COLUMNS = ['id', 'name', 'email', 'active', 'joined_at']
const HAR = ['1', 'Har', 'har@example.com', 'true', '2024-01-15T10:30:00.000Z']
const JOY = ['2', 'Joy', 'joy@example.com', 'false', '2024-02-20T08:00:00.000Z']
const ANN = ['3', 'Ann', null, 'true', '2024-03-01T00:00:00.000Z']

const SEED = [
    `CREATE TABLE users (id UInt32, name String, email Nullable(String), active Bool, joined_at DateTime('UTC'))
     ENGINE = MergeTree ORDER BY id`,
    `INSERT INTO users VALUES
        (1, 'Har', 'har@example.com', true, '2024-01-15 10:30:00'),
        (2, 'Joy', 'joy@example.com', false, '2024-02-20 08:00:00'),
        (3, 'Ann', NULL, true, '2024-03-01 00:00:00')`,
    `CREATE VIEW active_users AS SELECT name FROM users WHERE active ORDER BY id`,
]

describe('ClickHouse', () => {
    beforeEach(async () => {
        await seedClickhouse(SEED)
        await addClickhouse(DATABASE)
        await expect($('dialog[open]')).not.toBeExisting()
        await openDatabaseTable(DATABASE, 'users')
        await expectTable({ columns: COLUMNS, rows: [HAR, JOY, ANN] })
    })

    afterEach(async () => {
        await restartFresh()
    })

    afterAll(async () => {
        await runClickhouse('DROP DATABASE IF EXISTS super_test', null)
    })

    it('says editing is not supported', async () => {
        const edit = resultTab().$('[data-testid="result-edit"]')
        await expect(edit).toBeDisabled()
        await expect(edit.parentElement()).toHaveAttribute('data-tip', "Editing isn't supported for ClickHouse.")

        await chooseQuerySource(DATABASE)
        await runQuery('SELECT name FROM users ORDER BY id')
        await expectTable({ columns: ['name'], rows: [['Har'], ['Joy'], ['Ann']] })
        await expect(resultTab().$('[data-testid="result-edit"]').parentElement()).toHaveAttribute('data-tip', "Editing isn't supported for ClickHouse.")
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

    it('filters by a timestamp and a boolean', async () => {
        await openFilter('joined_at')
        await $('dialog[open] select').selectByVisibleText('>=')
        await $('dialog[open] input[type="datetime-local"]').setValue('2024-02-01T00:00')
        await $('dialog[open]').$('button=Apply').click()
        await expectTable({ columns: COLUMNS, rows: [JOY, ANN] })

        await openFilter('active')
        await $('dialog[open]').$('label=The value is true').click()
        await $('dialog[open]').$('button=Apply').click()
        await expectTable({ columns: COLUMNS, rows: [ANN] })
    })

    it('opens a view', async () => {
        await openDatabaseTable(DATABASE, 'active_users')
        await expectTable({ columns: ['name'], rows: [['Har'], ['Ann']] })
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

    it('shows the error of a failed query', async () => {
        await chooseQuerySource(DATABASE)
        await runQuery('SELECT nope FROM users')
        await expect(queryTab().$('pre.text-error')).toHaveText(`There's no column "nope". The available columns are: id, name, email, active, joined_at.`)
    })

    it('refuses to run more than one statement', async () => {
        await chooseQuerySource(DATABASE)
        await runQuery('SELECT name FROM users; SELECT email FROM users')
        await expect(queryTab().$('pre.text-error')).toHaveText('Only one query can run at a time. Run each query in its own tab.')
    })

    it('exports the filtered rows to CSV', async () => {
        await applyFilter('name', 'Joy')
        await expectTable({ columns: COLUMNS, rows: [JOY] })

        expect(await exportCsv('users', '1 filter applied', 1)).toBe(
            'id,name,email,active,joined_at\n' +
            '2,Joy,joy@example.com,false,2024-02-20 08:00:00\n'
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
        await expectTable({ columns: ['name'], rows: [['Ann'], ['Har']] })
    })
})

describe('ClickHouse connection', () => {
    afterEach(async () => {
        await restartFresh()
    })

    it('explains when the password is wrong', async () => {
        await addClickhouse(DATABASE, 'wrong')
        await expect($('dialog[open] textarea.text-error')).toHaveValue(expect.stringContaining('Authentication failed'))
    })
})
