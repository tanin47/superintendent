import { $, $$, expect } from '@wdio/globals'
import {
    activeTopTab,
    applyFilter,
    clearFilter,
    clickSort,
    expectTable,
    exportCsv,
    importCsv,
    newQuery,
    openFilter,
    queryTab,
    resultTab,
    runQuery,
    restartFresh,
} from '../pageobjects/workspace.ts'
import { addPostgres, chooseQuerySource, withPostgres } from '../pageobjects/postgres.ts'

const DATABASE = 'test_pg'
const SQL = 'SELECT name, team, salary FROM employees ORDER BY salary DESC'
const COLUMNS = ['name', 'team', 'salary']
const ANN = ['Ann', 'eng', '120']
const HAR = ['Har', 'eng', '100']
const JOY = ['Joy', 'ops', '80']

async function seed(): Promise<void> {
    await withPostgres(async (client) => {
        await client.query('DROP TABLE IF EXISTS employees')
        await client.query('CREATE TABLE employees (id integer PRIMARY KEY, name text NOT NULL, team text, salary integer)')
        await client.query(`INSERT INTO employees VALUES (1, 'Har', 'eng', 100), (2, 'Joy', 'ops', 80), (3, 'Ann', 'eng', 120)`)
    })
}

async function queryName(): Promise<string> {
    return activeTopTab().getText()
}

function queryError() {
    return queryTab().$('pre.text-error')
}

describe('PostgreSQL query', () => {
    beforeEach(async () => {
        await seed()
        await addPostgres(DATABASE)
        await chooseQuerySource(DATABASE)
        await runQuery(SQL)
        await expectTable({ columns: COLUMNS, rows: [ANN, HAR, JOY] })
    })

    afterEach(async () => {
        await restartFresh()
    })

    afterAll(async () => {
        await withPostgres((client) => client.query('DROP TABLE IF EXISTS employees'))
    })

    it('sorts a column ascending, descending, then back to the query order', async () => {
        await clickSort('name')
        await expect(resultTab().$('i.ph-sort-ascending')).toBeDisplayed()
        await expectTable({ columns: COLUMNS, rows: [ANN, HAR, JOY] })

        await clickSort('name')
        await expect(resultTab().$('i.ph-sort-descending')).toBeDisplayed()
        await expectTable({ columns: COLUMNS, rows: [JOY, HAR, ANN] })

        await clickSort('name')
        await expect(resultTab().$('i.ph-sort-descending')).not.toBeExisting()
        await expectTable({ columns: COLUMNS, rows: [ANN, HAR, JOY] })
    })

    it('filters a text column and clears the filter', async () => {
        await applyFilter('team', 'ops')
        await expectTable({ columns: COLUMNS, rows: [JOY] })

        await clearFilter('team')
        await expectTable({ columns: COLUMNS, rows: [ANN, HAR, JOY] })
    })

    it('filters a number column', async () => {
        await openFilter('salary')
        await $('dialog[open] select').selectByVisibleText('>')
        await $('dialog[open] input[type="number"]').setValue('90')
        await $('dialog[open]').$('button=Apply').click()
        await expect(resultTab().$('span=Filtered by salary')).toBeDisplayed()
        await expectTable({ columns: COLUMNS, rows: [ANN, HAR] })
    })

    it('filters a query that ends with a semicolon and a line comment', async () => {
        await runQuery(`${SQL}; -- top earners first`)
        await expectTable({ columns: COLUMNS, rows: [ANN, HAR, JOY] })

        await applyFilter('team', 'eng')
        await expectTable({ columns: COLUMNS, rows: [ANN, HAR] })
    })

    it('does not allow editing a query result', async () => {
        await expect(resultTab().$('[data-testid="result-edit"]')).toBeDisabled()
    })

    it('edits the query and re-runs it into the same result', async () => {
        const name = await queryName()
        await expect($(`div[title="${name}"] i.ph-file-sql`)).toBeExisting()

        await runQuery("SELECT name, salary FROM employees WHERE team = 'eng' ORDER BY name")
        await expectTable({ columns: ['name', 'salary'], rows: [['Ann', '120'], ['Har', '100']] })

        expect(await queryName()).toBe(name)
        await expect($$('div[role="tab"]')).toBeElementsArrayOfSize(2)
    })

    it('changes data when the user runs a write', async () => {
        await runQuery("UPDATE employees SET salary = 130 WHERE name = 'Ann' RETURNING name, salary")
        await expectTable({ columns: ['name', 'salary'], rows: [['Ann', '130']] })
        const updated = await withPostgres((client) => client.query("SELECT salary FROM employees WHERE name = 'Ann'"))
        expect(updated.rows[0].salary).toBe(130)
    })

    it('shows the database error', async () => {
        await runQuery('SELECT nope FROM employees')
        await expect(queryError()).toHaveText(`There's no column "nope". The available columns are: id, name, team, salary.`)
    })

    it('refuses to run more than one statement', async () => {
        await newQuery()
        await chooseQuerySource(DATABASE)
        await runQuery('SELECT name FROM employees; DELETE FROM employees')
        await expect(queryError()).toHaveText('Only one query can run at a time. Run each query in its own tab.')
    })

    it('explains that a Workspace table cannot be queried on the database', async () => {
        await importCsv('normal.csv')
        await runQuery('SELECT * FROM normal')
        await expect(queryError()).toHaveText(expect.stringContaining('"normal" is a Workspace table.'))
    })

    it('exports to CSV', async () => {
        expect(await exportCsv(await queryName(), 'No filters or sorts', 3)).toBe(
            'name,team,salary\n' +
            'Ann,eng,120\n' +
            'Har,eng,100\n' +
            'Joy,ops,80\n'
        )
    })

    it('exports to CSV in the sorted order', async () => {
        await clickSort('salary')
        await expectTable({ columns: COLUMNS, rows: [JOY, HAR, ANN] })

        expect(await exportCsv(await queryName(), '1 sort applied', 3)).toBe(
            'name,team,salary\n' +
            'Joy,ops,80\n' +
            'Har,eng,100\n' +
            'Ann,eng,120\n'
        )
    })

    it('exports only the filtered rows to CSV', async () => {
        await applyFilter('team', 'ops')
        await expectTable({ columns: COLUMNS, rows: [JOY] })

        expect(await exportCsv(await queryName(), '1 filter applied', 1)).toBe(
            'name,team,salary\n' +
            'Joy,ops,80\n'
        )
    })

    it('downloads the result to the Workspace and queries it there', async () => {
        const name = await queryName()

        await resultTab().$('[data-testid="result-download"]').click()
        const dialog = $('dialog[open]')
        await expect(dialog.$('h3')).toHaveText('Download to Workspace')
        await expect(dialog.$('label*=Workspace table name').$('input')).toHaveValue(name)
        await dialog.$('label*=Workspace table name').$('input').setValue('employees_copy')
        await dialog.$('button=Download').click()
        await expect(dialog).not.toBeExisting()

        await expect(resultTab().$('[data-testid="result-download"]')).not.toBeExisting()
        await expectTable({ columns: COLUMNS, rows: [ANN, HAR, JOY] })
        await expect($(`div[title^="employees_copy\\A Downloaded from ${DATABASE}.${name}"]`)).toBeExisting()

        await newQuery()
        await runQuery('SELECT name, salary * 2 AS doubled FROM employees_copy ORDER BY name')
        await expectTable({ columns: ['name', 'doubled'], rows: [['Ann', '240'], ['Har', '200'], ['Joy', '160']] })
    })
})
