import { expect } from '@wdio/globals'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { activeTopTab, applyFilter, exportCsv, restartApp, restartFresh, resultTab, runQuery, saveProject, workspaceItem } from '../pageobjects/workspace.ts'
import { addPostgres, chooseQuerySource, openDatabaseTable } from '../pageobjects/postgres.ts'
import { addSqlite, seedSqlite } from '../pageobjects/sqlite.ts'
import { readProjectManifest } from '../pageobjects/project.ts'
import { callTool, closeDialog, connect, readToken, setEnabled } from '../pageobjects/mcp.ts'

function pivot() {
    return resultTab().$('[data-testid="pivot-view"]')
}

function setting(name: string) {
    return resultTab().$(`[data-testid="pivot-${name}"]`)
}

async function togglePivot(): Promise<void> {
    await resultTab().$('[data-testid="result-pivot"]').click()
}

async function texts(testid: string): Promise<string[]> {
    return await resultTab().$$(`[data-testid="${testid}"]`).map((element) => element.getText())
}

async function expectGrid(rows: string[][]): Promise<void> {
    await browser.waitUntil(async () => {
        const body = await resultTab().$$('[data-testid="pivot-body-row"]').map((row) => row.$$('td').map((cell) => cell.getText()))
        return JSON.stringify(body) === JSON.stringify(rows)
    }, { timeoutMsg: `The pivot grid didn't become ${JSON.stringify(rows)}` }).catch(async (error) => {
        const body = await resultTab().$$('[data-testid="pivot-body-row"]').map((row) => row.$$('td').map((cell) => cell.getText()))
        throw new Error(`${error.message}. It shows ${JSON.stringify(body)}`)
    })
}

async function expectStats(sum: string, min: string, max: string): Promise<void> {
    await expect(resultTab().$('[data-testid="selection-sum"]')).toHaveText(sum)
    await expect(resultTab().$('[data-testid="selection-min"]')).toHaveText(min)
    await expect(resultTab().$('[data-testid="selection-max"]')).toHaveText(max)
}

async function expectSeries(series: string): Promise<void> {
    await expect(resultTab().$('[data-testid="chart-canvas"]')).toHaveAttribute('data-series', series)
}

async function callJson(client: Client, name: string, args: Record<string, unknown> = {}): Promise<any> {
    const result = await callTool(client, name, args)
    if (result.isError) throw new Error(`${name} failed: ${result.text}`)
    return JSON.parse(result.text)
}

const SALES = `SELECT * FROM (VALUES ('a', 'x', 1, 10), ('b', 'x', 2, 20), ('a', 'y', 3, 30)) AS t(cat, region, n, m)`

describe('Pivot', () => {
    describe('Workspace', () => {
        afterEach(async () => {
            await restartFresh()
        })

        it('groups the rows, adds a column, changes the value, and turns off', async () => {
            await runQuery(SALES)
            await togglePivot()
            await expect(pivot()).toBeDisplayed()
            await expect(resultTab().$('[data-testid="result-pivot"]')).toHaveAttribute('data-active')
            await expectGrid([['a', '4'], ['b', '2']])
            expect(await texts('pivot-value-header')).toEqual(['Sum of n'])
            expect(await texts('pivot-row-number')).toEqual(['1', '2'])

            await setting('column').selectByVisibleText('region')
            await expectGrid([['a', '1', '3'], ['b', '2', '0']])
            expect(await texts('pivot-value-header')).toEqual(['x', 'y'])

            expect(await setting('value-aggregate').$$('option').map((option) => option.getText())).toEqual(['Sum', 'Count', 'Count distinct', 'Average', 'Max', 'Min'])
            await setting('value-aggregate').selectByVisibleText('Count')
            await expectGrid([['a', '1', '1'], ['b', '1', '0']])
            await expect(setting('value-column')).not.toBeExisting()

            await setting('value-aggregate').selectByVisibleText('Average')
            await expect(setting('value-column')).toHaveValue('n')
            await expectGrid([['a', '1', '3'], ['b', '2', '0']])

            await setting('value-column').selectByVisibleText('m')
            await expectGrid([['a', '10', '30'], ['b', '20', '0']])

            await setting('column').selectByVisibleText('None')
            expect(await texts('pivot-value-header')).toEqual(['Average of m'])

            await togglePivot()
            await expect(pivot()).not.toBeExisting()
            await expect(resultTab().$$('[data-testid="result-row"]')).toBeElementsArrayOfSize(3)
        })

        it('exports the pivoted table as CSV', async () => {
            await runQuery(SALES, 'sales')
            await togglePivot()
            await setting('column').selectByVisibleText('region')
            await setting('value-aggregate').selectByVisibleText('Count')
            await expectGrid([['a', '1', '1'], ['b', '1', '0']])

            expect(await exportCsv('sales', 'Pivot table', 2)).toBe(
                'cat,x,y\n' +
                'a,1,1\n' +
                'b,1,0\n',
            )
        })

        it('shows the sum, min, and max of the selected cells', async () => {
            await runQuery(SALES)
            await togglePivot()
            await setting('column').selectByVisibleText('region')
            await expectGrid([['a', '1', '3'], ['b', '2', '0']])

            await resultTab().$$('[data-testid="pivot-row-number"]')[0].click()
            await expectStats('4', '1', '3')

            const headers = await resultTab().$$('[data-testid="pivot-value-header"]')
            await headers[0].click()
            await expectStats('3', '1', '2')

            const cells = await resultTab().$$('[data-testid="pivot-cell"]')
            await browser.action('pointer').move({ origin: cells[1] }).down().move({ origin: cells[3] }).up().perform()
            await expect(resultTab().$$('[data-testid="pivot-cell"][data-selected]')).toBeElementsArrayOfSize(2)
            await expectStats('3', '0', '3')

            await resultTab().$('[data-testid="pivot-select-all"]').click()
            await expectStats('6', '0', '3')
        })

        it('treats NULL as 0 except for count distinct', async () => {
            await runQuery(`SELECT * FROM (VALUES ('a', 'x', 4), ('a', 'x', NULL), ('b', 'y', NULL)) AS t(cat, region, n)`)
            await togglePivot()
            await setting('column').selectByVisibleText('region')
            await expectGrid([['a', '4', '0'], ['b', '0', '0']])

            await setting('value-aggregate').selectByVisibleText('Average')
            await expectGrid([['a', '2', '0'], ['b', '0', '0']])

            await setting('value-aggregate').selectByVisibleText('Min')
            await expectGrid([['a', '0', '0'], ['b', '0', '0']])

            await setting('value-aggregate').selectByVisibleText('Count')
            await expectGrid([['a', '2', '0'], ['b', '0', '1']])

            await setting('value-aggregate').selectByVisibleText('Count distinct')
            await setting('value-column').selectByVisibleText('n')
            await expectGrid([['a', '1', ''], ['b', '', '0']])
        })

        it('treats NULL as 0 when the database groups the rows', async () => {
            await runQuery(`SELECT 'a' AS cat, CASE WHEN range % 2 = 0 THEN NULL ELSE 2 END AS n FROM range(2000)`)
            await expect(resultTab()).toHaveText(expect.stringContaining('1,000 loaded'))
            await togglePivot()
            await expectGrid([['a', '2,000']])
            await setting('value-aggregate').selectByVisibleText('Average')
            await expectGrid([['a', '1']])
            await setting('value-aggregate').selectByVisibleText('Min')
            await expectGrid([['a', '0']])
        })

        it('groups every row in the database and buckets the timestamp column', async () => {
            await runQuery(`SELECT TIMESTAMP '2024-01-01' + INTERVAL (range) HOUR AS at, range % 2 AS odd FROM range(2000)`)
            await expect(resultTab()).toHaveText(expect.stringContaining('1,000 loaded'))
            await togglePivot()
            await expect(resultTab().$$('[data-testid="pivot-body-row"]')).toBeElementsArrayOfSize(2000)
            expect(await texts('pivot-row-header')).toEqual(['at'])
            await expect(resultTab().$('[data-testid="pivot-row-bucket"]')).not.toBeExisting()

            await resultTab().$('[data-testid="pivot-row-remove"]').click()
            await setting('row-add').selectByVisibleText('odd')
            await setting('column').selectByVisibleText('at')
            await expect(setting('column-bucket')).toHaveValue('month')
            await expectGrid([['0', '0', '0', '0'], ['1', '372', '348', '280']])
            expect(await texts('pivot-value-header')).toEqual(['2024-01', '2024-02', '2024-03'])

            await setting('column-bucket').selectByVisibleText('Quarter')
            await expectGrid([['0', '0'], ['1', '1,000']])
        })

        it('buckets the loaded rows of a small result by week', async () => {
            await runQuery(`SELECT DATE '2024-01-01' + INTERVAL (range) DAY AS day FROM range(10)`)
            await togglePivot()
            await resultTab().$('[data-testid="pivot-row-remove"]').click()
            await setting('column').selectByVisibleText('day')
            await setting('column-bucket').selectByVisibleText('Week')
            await expectGrid([['7', '3']])
            expect(await texts('pivot-value-header')).toEqual(['2024-01-01', '2024-01-08'])
        })

        it('follows the filters and shows the rows of a cell', async () => {
            await runQuery(SALES)
            await applyFilter('region', 'x')
            await togglePivot()
            await expectGrid([['a', '1'], ['b', '2']])

            await resultTab().$$('[data-testid="pivot-cell"]')[1].doubleClick()
            await expect(pivot()).not.toBeExisting()
            await expect(resultTab().$('span=Filtered by region, cat')).toBeDisplayed()
            await expect(resultTab().$$('[data-testid="result-row"]')).toBeElementsArrayOfSize(1)
        })

        it('charts the pivot', async () => {
            await runQuery(SALES)
            await togglePivot()
            await setting('column').selectByVisibleText('region')
            await resultTab().$('[data-testid="result-view-chart"]').click()
            await expect(resultTab().$('[data-testid="chart-view"]')).toBeDisplayed()
            await expectSeries('bar:x=2,bar:y=1')
            await expect(resultTab().$('[data-testid="chart-x"]')).not.toBeExisting()

            await setting('column').selectByVisibleText('None')
            await setting('value-column').selectByVisibleText('m')
            await expectSeries('bar:Sum of m=2')

            await resultTab().$('[data-testid="chart-type-line"]').click()
            await expectSeries('line:Sum of m=2')
        })

        it('stacks the bars of each month on a time axis', async () => {
            await runQuery(`SELECT TIMESTAMP '2024-01-01' + INTERVAL (d) DAY AS at, r AS reason FROM (VALUES (4, 'x'), (35, 'x'), (36, 'y'), (64, 'x')) AS t(d, r)`)
            await togglePivot()
            await resultTab().$('[data-testid="pivot-row-remove"]').click()
            await setting('row-add').selectByVisibleText('at')
            await setting('column').selectByVisibleText('reason')
            await resultTab().$('[data-testid="result-view-chart"]').click()
            await resultTab().$('[data-testid="chart-type-bar"]').click()
            await expectSeries('bar:x=3,bar:y=1')

            await resultTab().$('[data-testid="chart-stacked"]').click()
            await expectSeries('bar:x=4,bar:y=4')
        })

        it('saves the pivot with the project', async () => {
            await runQuery(SALES, 'sales')
            await togglePivot()
            await setting('column').selectByVisibleText('region')
            await expectGrid([['a', '1', '3'], ['b', '2', '0']])
            await saveProject()

            const manifest = await readProjectManifest()
            expect(manifest.charts).toEqual([
                {
                    database: null,
                    name: 'sales',
                    view: 'table',
                    config: null,
                    pivot: { enabled: true, rows: [{ column: 'cat', bucket: null }], column: { column: 'region', bucket: null }, value: { column: 'n', aggregate: 'sum' } },
                },
            ])

            await restartApp()
            await workspaceItem('sales').click()
            await expect(activeTopTab()).toHaveText('sales')
            await expectGrid([['a', '1', '3'], ['b', '2', '0']])
        })
    })

    describe('SQLite', () => {
        const DATABASE = 'test_sqlite'

        beforeEach(async () => {
            seedSqlite(`
                CREATE TABLE orders (id INTEGER PRIMARY KEY, status TEXT, placed_at TEXT, amount REAL);
                WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM seq WHERE i < 3000)
                INSERT INTO orders SELECT i, CASE WHEN i % 3 = 0 THEN 'open' ELSE 'closed' END, datetime('2024-01-01', '+' || (i - 1) || ' hours'), 0.5 FROM seq;
            `)
            await addSqlite(DATABASE)
        })

        afterEach(async () => {
            await restartFresh()
        })

        it('pivots all the rows of a table', async () => {
            await openDatabaseTable(DATABASE, 'orders')
            await expect(resultTab()).toHaveText(expect.stringContaining('1,000 loaded'))
            await togglePivot()
            await expectGrid([['closed', '3,000,000'], ['open', '1,501,500']])

            await setting('value-aggregate').selectByVisibleText('Count distinct')
            await setting('value-column').selectByVisibleText('placed_at')
            await expectGrid([['closed', '2,000'], ['open', '1,000']])
        })
    })

    describe('PostgreSQL', () => {
        const DATABASE = 'test_pg'

        beforeEach(async () => {
            await addPostgres(DATABASE)
        })

        afterEach(async () => {
            await restartFresh()
        })

        it('pivots the rows of a query with a monthly column', async () => {
            await chooseQuerySource(DATABASE)
            await runQuery(`SELECT at, (extract(hour FROM at)::int % 2 = 0) AS even FROM generate_series('2024-01-01'::timestamp, '2024-03-31 23:00', '1 hour') AS at`)
            await togglePivot()
            await expectGrid([['false', '1,092'], ['true', '1,092']])
            await setting('column').selectByVisibleText('at')
            await expect(setting('column-bucket')).toHaveValue('month')
            await expectGrid([['false', '372', '348', '372'], ['true', '372', '348', '372']])
        })
    })

    describe('MCP', () => {
        let client: Client

        beforeAll(async () => {
            await restartFresh()
            await setEnabled(true)
            const token = await readToken()
            await closeDialog()
            client = await connect(token)
        })

        afterAll(async () => {
            await client.close()
            await restartFresh()
        })

        it('pivots a result tab', async () => {
            await runQuery(SALES, 'sales')
            await expect(resultTab().$$('[data-testid="result-row"]')).toBeElementsArrayOfSize(3)
            const { resultTabs } = await callJson(client, 'list_tabs')
            const id = resultTabs[0].id

            const shown = await callJson(client, 'set_result_tab_pivot', { id, rows: [{ column: 'region' }], value: { aggregate: 'sum', column: 'm' } })
            expect(shown).toEqual({
                id,
                view: 'table',
                pivot: { enabled: true, rows: [{ column: 'region', bucket: null }], column: null, value: { aggregate: 'sum', column: 'm' } },
            })
            await expectGrid([['x', '30'], ['y', '30']])
            expect((await callJson(client, 'list_tabs')).resultTabs[0].pivot.rows).toEqual([{ column: 'region', bucket: null }])

            const refused = await callTool(client, 'set_result_tab_pivot', { id, value: { aggregate: 'sum', column: 'cat' } })
            expect(refused.isError).toBe(true)
            expect(refused.text).toContain('sum needs a number column: n, m')

            const charted = await callJson(client, 'set_result_tab_chart', { id, type: 'line' })
            expect(charted.chart).toEqual({ type: 'line', stacked: false, log_scale: false, plots: 'pivot' })
            await expectSeries('line:Sum of m=2')
            expect((await callTool(client, 'set_result_tab_chart', { id, x: 'cat' })).text).toContain('set_result_tab_pivot')

            await callJson(client, 'set_result_tab_pivot', { id, enabled: false, view: 'table' })
            await expect(pivot()).not.toBeExisting()
            expect((await callJson(client, 'list_tabs')).resultTabs[0].pivot).toBeUndefined()
        })
    })
})
