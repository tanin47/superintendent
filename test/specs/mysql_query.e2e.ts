import { $, browser, expect } from '@wdio/globals'
import { activeTopTab, applyFilter, clickSort, expectTable, exportCsv, newQuery, queryTab, resultTab, runQuery, restartFresh } from '../pageobjects/workspace.ts'
import { chooseQuerySource } from '../pageobjects/postgres.ts'
import { addMysql, mysqlRows, withMysql } from '../pageobjects/mysql.ts'

const DATABASE = 'test_mysql'
const SQL = 'SELECT name, team, salary FROM employees ORDER BY salary DESC'
const COLUMNS = ['name', 'team', 'salary']
const ANN = ['Ann', 'eng', '120']
const HAR = ['Har', 'eng', '100']
const JOY = ['Joy', 'ops', '80']

async function seed(): Promise<void> {
    await withMysql(async (client) => {
        await client.query('DROP TABLE IF EXISTS employees, created_by_query')
        await client.query('CREATE TABLE employees (id int PRIMARY KEY, name varchar(100) NOT NULL, team varchar(100), salary int)')
        await client.query(`INSERT INTO employees VALUES (1, 'Har', 'eng', 100), (2, 'Joy', 'ops', 80), (3, 'Ann', 'eng', 120)`)
    })
}

function queryError() {
    return queryTab().$('pre.text-error')
}

describe('MySQL query', () => {
    beforeEach(async () => {
        await seed()
        await addMysql(DATABASE)
        await chooseQuerySource(DATABASE)
        await runQuery(SQL)
        await expectTable({ columns: COLUMNS, rows: [ANN, HAR, JOY] })
    })

    afterEach(async () => {
        await restartFresh()
    })

    afterAll(async () => {
        await withMysql((client) => client.query('DROP TABLE IF EXISTS employees, created_by_query'))
    })

    it('sorts and filters the query result', async () => {
        await clickSort('salary')
        await expectTable({ columns: COLUMNS, rows: [JOY, HAR, ANN] })

        await applyFilter('team', 'eng')
        await expectTable({ columns: COLUMNS, rows: [HAR, ANN] })
    })

    it('filters a query that ends with a semicolon and a line comment', async () => {
        await runQuery(`${SQL}; -- the highest paid first`)
        await expectTable({ columns: COLUMNS, rows: [ANN, HAR, JOY] })
        await applyFilter('team', 'ops')
        await expectTable({ columns: COLUMNS, rows: [JOY] })
    })

    it('runs a query with backtick-quoted identifiers', async () => {
        await runQuery('SELECT `name` FROM `employees` WHERE `team` = \'ops\'')
        await expectTable({ columns: ['name'], rows: [['Joy']] })
    })

    it('does not allow editing a query result', async () => {
        await expect(resultTab().$('[data-testid="result-edit"]')).toBeDisabled()
    })

    it('changes data and creates tables when the user runs a write', async () => {
        await runQuery("UPDATE employees SET salary = 130 WHERE name = 'Ann'")
        await browser.waitUntil(async () => (await mysqlRows("SELECT salary FROM employees WHERE name = 'Ann'"))[0].salary === 130, { timeoutMsg: 'The salary was never updated' })
        await runQuery('CREATE TABLE created_by_query (x int)')
        await browser.waitUntil(async () => (await mysqlRows("SHOW TABLES LIKE 'created_by_query'")).length === 1, { timeoutMsg: 'The table was never created' })
    })

    it('shows the database error', async () => {
        await runQuery('SELECT nope FROM employees')
        await expect(queryError()).toHaveText("There's no column `nope`. The available columns are: id, name, team, salary.")
    })

    it('refuses to run more than one statement', async () => {
        await newQuery()
        await chooseQuerySource(DATABASE)
        await runQuery('SELECT name FROM employees; DELETE FROM employees')
        await expect(queryError()).toHaveText('Only one query can run at a time. Run each query in its own tab.')
        expect(await mysqlRows('SELECT count(*) AS n FROM employees')).toEqual([{ n: 3 }])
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
