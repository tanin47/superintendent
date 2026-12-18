import { $, browser, expect } from '@wdio/globals'
import { activeTopTab, applyFilter, clickSort, expectTable, exportCsv, newQuery, queryTab, resultTab, runQuery, restartFresh } from '../pageobjects/workspace.ts'
import { chooseQuerySource } from '../pageobjects/postgres.ts'
import { addSqlServer, describeSqlServer, sqlServerBatch, sqlServerRows } from '../pageobjects/sqlserver.ts'

const DATABASE = 'test_sqlserver'
const SQL = 'SELECT name, team, salary FROM employees ORDER BY salary DESC'
const COLUMNS = ['name', 'team', 'salary']
const ANN = ['Ann', 'eng', '120']
const HAR = ['Har', 'eng', '100']
const JOY = ['Joy', 'ops', '80']

async function seed(): Promise<void> {
    await sqlServerBatch(`
        DROP TABLE IF EXISTS employees, created_by_query;
        CREATE TABLE employees (id int PRIMARY KEY, name nvarchar(100) NOT NULL, team nvarchar(100), salary int);
        INSERT INTO employees VALUES (1, 'Har', 'eng', 100), (2, 'Joy', 'ops', 80), (3, 'Ann', 'eng', 120);
    `)
}

function queryError() {
    return queryTab().$('pre.text-error')
}

describeSqlServer('SQL Server query', () => {
    beforeEach(async () => {
        await seed()
        await addSqlServer(DATABASE)
        await chooseQuerySource(DATABASE)
        await runQuery(SQL)
        await expectTable({ columns: COLUMNS, rows: [ANN, HAR, JOY] })
    })

    afterEach(async () => {
        await restartFresh()
    })

    afterAll(async () => {
        await sqlServerBatch('DROP TABLE IF EXISTS employees, created_by_query')
    })

    it('sorts and filters a query that ends with ORDER BY', async () => {
        await clickSort('salary')
        await expectTable({ columns: COLUMNS, rows: [JOY, HAR, ANN] })

        await applyFilter('team', 'eng')
        await expectTable({ columns: COLUMNS, rows: [HAR, ANN] })
    })

    it('filters a query that ends with a semicolon and a line comment', async () => {
        await runQuery(`SELECT name, team, salary FROM employees; -- everyone`)
        await applyFilter('team', 'ops')
        await expectTable({ columns: COLUMNS, rows: [JOY] })
    })

    it('refuses to run more than one statement', async () => {
        await runQuery("SELECT name FROM employees DELETE FROM employees WHERE name = 'Joy'")
        await expect(queryError()).toHaveText('Only one query can run at a time. Run each query in its own tab.')
        expect(await sqlServerRows('SELECT name FROM employees ORDER BY name')).toEqual([{ name: 'Ann' }, { name: 'Har' }, { name: 'Joy' }])

        await runQuery("IF 1 < 2 SELECT name FROM employees WHERE salary > 90 ORDER BY name ELSE SELECT 'none' AS name")
        await expectTable({ columns: ['name'], rows: [['Ann'], ['Har']] })
    })

    it('runs a query with bracket-quoted identifiers and a CTE', async () => {
        await runQuery("WITH ops AS (SELECT [name] FROM [dbo].[employees] WHERE [team] = 'ops') SELECT * FROM ops")
        await expectTable({ columns: ['name'], rows: [['Joy']] })
    })

    it('shows bits, dates, times and binary values', async () => {
        await runQuery("SELECT CAST(1 AS bit) AS flag, CAST('2024-01-15' AS date) AS day, CAST('2024-01-15 10:30:00.1234567' AS datetime2) AS at, CAST('10:30:15.25' AS time) AS clock, 0xCAFE AS bytes, CAST(9007199254740993 AS bigint) AS big")
        await expectTable({
            columns: ['flag', 'day', 'at', 'clock', 'bytes', 'big'],
            rows: [['true', '2024-01-15T00:00:00.000Z', '2024-01-15T10:30:00.123Z', '10:30:15.250', '\\xcafe', '9007199254740993']],
        })
    })

    it('does not allow editing a query result', async () => {
        await expect(resultTab().$('[data-testid="result-edit"]')).toBeDisabled()
    })

    it('changes data and creates tables when the user runs a write', async () => {
        await runQuery("UPDATE employees SET salary = 130 WHERE name = 'Ann'")
        await browser.waitUntil(async () => (await sqlServerRows("SELECT salary FROM employees WHERE name = 'Ann'"))[0].salary === 130, { timeoutMsg: 'The salary was never updated' })
        await runQuery('CREATE TABLE created_by_query (x int)')
        await browser.waitUntil(async () => (await sqlServerRows("SELECT name FROM sys.tables WHERE name = 'created_by_query'")).length === 1, { timeoutMsg: 'The table was never created' })
    })

    it('shows the database error', async () => {
        await runQuery('SELECT nope FROM employees')
        await expect(queryError()).toHaveText("There's no column [nope]. The available columns are: id, name, team, salary.")
    })

    it('exports to CSV', async () => {
        expect(await exportCsv(await activeTopTab().getText(), 'No filters or sorts', 3)).toBe(
            'name,team,salary\n' +
            'Ann,eng,120\n' +
            'Har,eng,100\n' +
            'Joy,ops,80\n'
        )
    })

    it('downloads the result to the Workspace and queries it there', async () => {
        await resultTab().$('[data-testid="result-download"]').click()
        const dialog = $('dialog[open]')
        await dialog.$('label*=Workspace table name').$('input').setValue('employees_copy')
        await dialog.$('button=Download').click()
        await expect(dialog).not.toBeExisting()

        await newQuery()
        await runQuery('SELECT name, salary * 2 AS doubled FROM employees_copy ORDER BY name')
        await expectTable({ columns: ['name', 'doubled'], rows: [['Ann', '240'], ['Har', '200'], ['Joy', '160']] })
    })
})
