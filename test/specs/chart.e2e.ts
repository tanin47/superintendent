import { expect } from '@wdio/globals'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { activeTopTab, applyFilter, projectDirty, restartApp, restartFresh, resultTab, runQuery, saveProject, workspaceItem } from '../pageobjects/workspace.ts'
import { addPostgres, chooseQuerySource, openDatabaseTable } from '../pageobjects/postgres.ts'
import { addSqlite, seedSqlite } from '../pageobjects/sqlite.ts'
import { readProjectManifest } from '../pageobjects/project.ts'
import { callTool, closeDialog, connect, readToken, setEnabled } from '../pageobjects/mcp.ts'

function chart() {
    return resultTab().$('[data-testid="chart-view"]')
}

function setting(name: string) {
    return chart().$(`[data-testid="chart-${name}"]`)
}

async function showChart(): Promise<void> {
    await resultTab().$('[data-testid="result-view-chart"]').click()
    await expect(chart()).toBeDisplayed()
}

async function expectSeries(series: string): Promise<void> {
    await expect(setting('canvas')).toHaveAttribute('data-series', series)
}

async function expectNote(text: string): Promise<void> {
    await expect(chart().$('[data-testid="chart-notes"]')).toHaveText(expect.stringContaining(text))
}

async function callJson(client: Client, name: string, args: Record<string, unknown> = {}): Promise<any> {
    const result = await callTool(client, name, args)
    if (result.isError) throw new Error(`${name} failed: ${result.text}`)
    return JSON.parse(result.text)
}

const SALES = `SELECT * FROM (VALUES ('a', 'x', 1, 10), ('b', 'x', 2, 20), ('a', 'y', 3, 30)) AS t(cat, region, n, m)`

describe('Charts', () => {
    describe('Workspace', () => {
        afterEach(async () => {
            await restartFresh()
        })

        it('draws a line over time and switches back to the table', async () => {
            await runQuery(`SELECT TIMESTAMP '2024-01-01' + INTERVAL (range) DAY AS day, range * 2 AS revenue, range AS refunds FROM range(10)`)
            await showChart()
            await expectSeries('line:revenue=10,line:refunds=10')
            await expect(setting('x')).toHaveValue('day')

            await resultTab().$('[data-testid="result-view-table"]').click()
            await expect(chart()).not.toBeExisting()
            await expect(resultTab().$$('[data-testid="result-row"]')).toBeElementsArrayOfSize(10)
        })

        it('compares categories, adds and removes series, and splits by a column', async () => {
            await runQuery(SALES)
            await showChart()
            await expectSeries('bar:n=3,bar:m=3')
            await expectNote('cat repeats')

            await chart().$$('[data-testid="chart-y-remove"]')[0].click()
            await expectSeries('bar:m=3')
            await setting('y-add').selectByVisibleText('n')
            await expectSeries('bar:m=3,bar:n=3')

            await setting('split').selectByVisibleText('region')
            await expectSeries('bar:x=2,bar:y=1')
            await expect(chart().$$('[data-testid="chart-y"]')).toBeElementsArrayOfSize(1)

            await setting('type-line').click()
            await expectSeries('line:x=2,line:y=1')
            await setting('type-pie').click()
            await expectSeries('pie:m=3')
        })

        it('charts the rows that are not loaded and follows the filters', async () => {
            await runQuery('SELECT range AS n, range * 2 AS m FROM range(5000)')
            await expect(resultTab()).toHaveText(expect.stringContaining('1,000 loaded'))
            await showChart()
            await expectSeries('scatter:m=5000')

            await resultTab().$('[data-testid="result-view-table"]').click()
            await applyFilter('n', '42')
            await showChart()
            await expectSeries('scatter:m=1')
        })

        it('charts the first 50,000 rows of a bigger result', async () => {
            await runQuery('SELECT range AS n, range * 2 AS m FROM range(60000)')
            await showChart()
            await expectSeries('scatter:m=50000')
            await expectNote('Showing the first 50,000 of 60,000 rows')
        })

        it('explains that a result without number columns has nothing to chart', async () => {
            await runQuery(`SELECT 'a' AS name`)
            await showChart()
            await expect(setting('empty')).toHaveText(expect.stringContaining('no number columns'))
        })

        it('saves the chart with the project', async () => {
            await runQuery(SALES, 'sales')
            await showChart()
            await setting('type-area').click()
            await setting('log').click()
            await expectSeries('area:n=3,area:m=3')
            await saveProject()

            const manifest = await readProjectManifest()
            expect(manifest.charts).toEqual([
                { database: null, name: 'sales', view: 'chart', config: { type: 'area', x: 'cat', y: ['n', 'm'], splitBy: null, stacked: false, logScale: true } },
            ])

            await restartApp()
            await workspaceItem('sales').click()
            await expect(activeTopTab()).toHaveText('sales')
            await expect(chart()).toBeDisplayed()
            await expectSeries('area:n=3,area:m=3')
            await expect(setting('log')).toBeSelected()
            await expect(projectDirty()).not.toBeExisting()
        })
    })

    describe('SQLite', () => {
        const DATABASE = 'test_sqlite'

        beforeEach(async () => {
            seedSqlite(`
                CREATE TABLE points (id INTEGER PRIMARY KEY, amount REAL);
                WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM seq WHERE i < 3000)
                INSERT INTO points SELECT i, i * 0.5 FROM seq;
            `)
            await addSqlite(DATABASE)
        })

        afterEach(async () => {
            await restartFresh()
        })

        it('charts all the rows of a table', async () => {
            await openDatabaseTable(DATABASE, 'points')
            await showChart()
            await expectSeries('scatter:amount=3000')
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

        it('reads the timestamps of a query', async () => {
            await chooseQuerySource(DATABASE)
            await runQuery(`SELECT day, extract(doy FROM day)::int AS n FROM generate_series('2020-01-01'::timestamp, '2025-06-30', '1 day') AS day`)
            await showChart()
            await expect(setting('x')).toHaveValue('day')
            await expectSeries(`line:n=${Math.round((Date.UTC(2025, 5, 30) - Date.UTC(2020, 0, 1)) / 86400000) + 1}`)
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

        it('shows a result tab as a chart', async () => {
            await runQuery(SALES, 'sales')
            await expect(resultTab().$$('[data-testid="result-row"]')).toBeElementsArrayOfSize(3)
            const { resultTabs } = await callJson(client, 'list_tabs')
            const id = resultTabs[0].id

            const shown = await callJson(client, 'set_result_tab_chart', { id, type: 'line', y: ['m'], split_by: 'region' })
            expect(shown).toEqual({ id, view: 'chart', chart: { type: 'line', x: 'cat', y: ['m'], split_by: 'region', stacked: false, log_scale: false } })
            await expectSeries('line:x=2,line:y=1')
            expect((await callJson(client, 'list_tabs')).resultTabs[0].chart.type).toBe('line')

            const refused = await callTool(client, 'set_result_tab_chart', { id, y: ['cat'] })
            expect(refused.isError).toBe(true)
            expect(refused.text).toContain('number columns: n, m')

            await callJson(client, 'set_result_tab_chart', { id, view: 'table' })
            await expect(chart()).not.toBeExisting()
            expect((await callJson(client, 'list_tabs')).resultTabs[0].chart).toBeUndefined()
        })
    })
})
