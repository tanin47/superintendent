import path from 'node:path'
import { $, browser, expect } from '@wdio/globals'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { CSV_DIR } from '../paths.ts'
import { callTool, closeDialog, connect, setEnabled, readToken, url } from '../pageobjects/mcp.ts'
import { addPostgres, CONNECTION, withPostgres } from '../pageobjects/postgres.ts'
import { addMysql, MYSQL, mysqlRows, withMysql } from '../pageobjects/mysql.ts'
import { activeTopTab, expectTable, queryTab, restartFresh, resultTab } from '../pageobjects/workspace.ts'

const DATABASE = 'test_pg'
const OTHER_DATABASE = 'other_pg'
const MYSQL_DATABASE = 'test_mysql'
const OTHER_USER = 'mcp_other_user'
const SECRET = 'Sekret_Value_42'

function sidebarItem(name: string) {
    return $('[data-testid="sidebar"]').$(`div[title="${name}"]`)
}

async function tabTitles(pane: 'top' | 'bottom'): Promise<string[]> {
    const tabs = pane === 'top' ? $('main').$$('div[role="tab"]') : $('section.pane-bottom').$$('div[role="tab"]')
    return tabs.map((tab) => tab.getText())
}

function resultTabs() {
    return $('section.pane-bottom').$$('div[role="tab"]')
}

async function callJson(client: Client, name: string, args: Record<string, unknown> = {}): Promise<any> {
    const result = await callTool(client, name, args)
    if (result.isError) throw new Error(`${name} failed: ${result.text}`)
    return JSON.parse(result.text)
}

describe('MCP server', () => {
    let token: string
    let client: Client

    beforeAll(async () => {
        await withPostgres(async (pg) => {
            await pg.query('DROP TABLE IF EXISTS mcp_employees')
            await pg.query('CREATE TABLE mcp_employees (id integer PRIMARY KEY, name text NOT NULL, team text)')
            await pg.query(`INSERT INTO mcp_employees VALUES (1, 'Har', 'eng'), (2, 'Joy', 'ops')`)
            await pg.query(`DROP ROLE IF EXISTS ${OTHER_USER}`)
            await pg.query(`CREATE ROLE ${OTHER_USER} LOGIN PASSWORD '${SECRET}'`)
        })
        await withMysql(async (client) => {
            await client.query('DROP TABLE IF EXISTS mcp_mysql_rows, mcp_created')
            await client.query('CREATE TABLE mcp_mysql_rows (id int PRIMARY KEY, name varchar(100) NOT NULL)')
            await client.query(`INSERT INTO mcp_mysql_rows VALUES (1, 'Har'), (2, 'Joy')`)
        })
        await restartFresh()
        await addPostgres(DATABASE)
        await addPostgres(OTHER_DATABASE, { user: OTHER_USER, password: SECRET })
        await addMysql(MYSQL_DATABASE)
        await setEnabled(true)
        token = await readToken()
        await closeDialog()
        client = await connect(token)
    })

    afterAll(async () => {
        await client?.close()
        await setEnabled(false)
        await closeDialog()
        await restartFresh()
        await withPostgres(async (pg) => {
            await pg.query('DROP TABLE IF EXISTS mcp_employees')
            await pg.query(`DROP ROLE IF EXISTS ${OTHER_USER}`)
        })
        await withMysql((client) => client.query('DROP TABLE IF EXISTS mcp_mysql_rows, mcp_created'))
    })

    it('rejects requests without the token or from a web page', async () => {
        const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
        const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }
        expect((await fetch(url(), { method: 'POST', headers, body })).status).toBe(401)
        expect((await fetch(url(), { method: 'POST', headers: { ...headers, Authorization: 'Bearer wrong' }, body })).status).toBe(401)
        expect((await fetch(url(), { method: 'POST', headers: { ...headers, Authorization: `Bearer ${token}`, Origin: 'https://example.com' }, body })).status).toBe(403)
    })

    it('lists the databases with their host, port and database but no credentials', async () => {
        const result = await callTool(client, 'list_sources')
        expect(result.isError).toBe(false)
        const sources = JSON.parse(result.text)
        expect(sources.databases).toEqual([
            { name: DATABASE, engine: 'PostgreSQL', host: CONNECTION.host, port: CONNECTION.port, database: CONNECTION.database },
            { name: OTHER_DATABASE, engine: 'PostgreSQL', host: CONNECTION.host, port: CONNECTION.port, database: CONNECTION.database },
            { name: MYSQL_DATABASE, engine: 'MySQL', host: MYSQL.host, port: MYSQL.port, database: MYSQL.database },
        ])
        expect(result.text).not.toContain(SECRET)
        expect(result.text).not.toContain('password')
        expect(result.text).not.toContain(CONNECTION.user)
        expect(result.text).not.toContain(OTHER_USER)
    })

    it('lists the tables of a database', async () => {
        const tables = JSON.parse((await callTool(client, 'list_tables', { database: DATABASE })).text)
        expect(tables).toContain({ name: 'mcp_employees', columns: [{ name: 'id', type: 'bigint' }, { name: 'name', type: 'varchar' }, { name: 'team', type: 'varchar' }] })
    })

    it('runs a database query in a new tab the user can see', async () => {
        const result = await callTool(client, 'run_query', { database: DATABASE, sql: 'SELECT name, team FROM mcp_employees ORDER BY id' })
        expect(result.isError).toBe(false)
        const parsed = JSON.parse(result.text)
        expect(parsed.rows).toEqual([['Har', 'eng'], ['Joy', 'ops']])
        expect(parsed.totalRows).toBe(2)

        await expect(activeTopTab()).toHaveText(parsed.name)
        await expect(queryTab().$('.cm-content')).toHaveText('SELECT name, team FROM mcp_employees ORDER BY id')
        await expectTable({ columns: ['name', 'team'], rows: [['Har', 'eng'], ['Joy', 'ops']] })
    })

    it('runs a Workspace query and limits the rows it returns', async () => {
        const result = await callTool(client, 'run_query', { sql: 'SELECT * FROM range(5) t(n)', max_rows: 2 })
        const parsed = JSON.parse(result.text)
        expect(parsed.rows).toEqual([[0], [1]])
        expect(parsed.totalRows).toBe(5)
        expect(parsed.hasMoreRows).toBe(true)

        const workspace = JSON.parse((await callTool(client, 'list_sources')).text).workspace
        expect(workspace.queries).toContain(parsed.name)
    })

    it('reads tables, saved queries and result tabs without opening tabs', async () => {
        await callJson(client, 'run_query', { sql: 'SELECT * FROM range(5) t(n)', name: 'mcp_range', activate: false })
        const queryTabs = await tabTitles('top')
        const resultTabs = await tabTitles('bottom')

        const table = await callJson(client, 'read_result', { database: DATABASE, name: 'mcp_employees' })
        expect(table.columns.map((column: { name: string }) => column.name)).toEqual(['id', 'name', 'team'])
        expect(table.rows).toEqual(expect.arrayContaining([[1, 'Har', 'eng'], [2, 'Joy', 'ops']]))
        expect(table.totalRows).toBe(2)
        expect(table.hasMoreRows).toBe(false)

        const page = await callJson(client, 'read_result', { name: 'mcp_range', offset: 3, max_rows: 1 })
        expect(page.rows).toEqual([[3]])
        expect(page.totalRows).toBe(5)
        expect(page.hasMoreRows).toBe(true)

        const tab = (await callJson(client, 'list_tabs')).resultTabs.find((candidate: { title: string }) => candidate.title === 'mcp_range')
        const fromTab = await callJson(client, 'read_result', { id: tab.id, offset: 4 })
        expect(fromTab.rows).toEqual([[4]])
        expect(fromTab.hasMoreRows).toBe(false)

        expect((await callTool(client, 'read_result', { id: tab.id, name: 'mcp_range' })).text).toContain('either id or name')
        expect((await callTool(client, 'read_result', { name: 'missing' })).isError).toBe(true)
        expect(await tabTitles('top')).toEqual(queryTabs)
        expect(await tabTitles('bottom')).toEqual(resultTabs)
    })

    it('filters and sorts a result tab', async () => {
        await withPostgres((pg) => pg.query(`INSERT INTO mcp_employees VALUES (3, 'Ann', 'eng')`))
        try {
            const tab = await callJson(client, 'open_result_tab', { database: DATABASE, name: 'mcp_employees' })

            const filtered = await callJson(client, 'set_result_tab_filter_and_sort', {
                id: tab.id,
                filters: [{ column: 'team', op: 'eq', value: 'eng' }],
                sorts: [{ column: 'name', direction: 'desc' }],
            })
            expect(filtered.rows).toEqual([[1, 'Har', 'eng'], [3, 'Ann', 'eng']])
            expect(filtered.totalRows).toBe(2)
            await expectTable({ columns: ['id', 'name', 'team'], rows: [['1', 'Har', 'eng'], ['3', 'Ann', 'eng']] })

            const listed = (await callJson(client, 'list_tabs')).resultTabs.find((candidate: { id: number }) => candidate.id === tab.id)
            expect(listed.filters).toEqual([{ name: 'team', op: 'eq', value: 'eng' }])
            expect(listed.sorts).toEqual([{ name: 'name', direction: 'desc' }])
            expect((await callJson(client, 'read_result', { id: tab.id })).rows).toEqual([[1, 'Har', 'eng'], [3, 'Ann', 'eng']])

            const resorted = await callJson(client, 'set_result_tab_filter_and_sort', { id: tab.id, sorts: [{ column: 'id' }] })
            expect(resorted.filters).toEqual([{ name: 'team', op: 'eq', value: 'eng' }])
            expect(resorted.rows).toEqual([[1, 'Har', 'eng'], [3, 'Ann', 'eng']])

            expect((await callTool(client, 'set_result_tab_filter_and_sort', { id: tab.id, filters: [{ column: 'nope', op: 'eq', value: 1 }] })).text)
                .toContain('id, name, team')

            const cleared = await callJson(client, 'set_result_tab_filter_and_sort', { id: tab.id, filters: [], sorts: [] })
            expect(cleared.filters).toBeUndefined()
            expect(cleared.totalRows).toBe(3)
            await callJson(client, 'close_tab', { id: tab.id })
        } finally {
            await withPostgres((pg) => pg.query('DELETE FROM mcp_employees WHERE id = 3'))
        }
    })

    it('selects rows, columns and cells in a result tab', async () => {
        const tab = await callJson(client, 'open_result_tab', { database: DATABASE, name: 'mcp_employees' })
        await callJson(client, 'set_result_tab_filter_and_sort', { id: tab.id, sorts: [{ column: 'id' }] })
        const rowNumbers = () => resultTab().$$('[data-testid="result-row-number"]')
        const selectionOf = async () => (await callJson(client, 'list_tabs')).resultTabs.find((candidate: { id: number }) => candidate.id === tab.id).selection

        const rows = await callJson(client, 'set_result_tab_selection', { id: tab.id, rows: { from: 1 } })
        expect(rows.selection).toEqual({ rows: { from: 1, to: 1 }, columns: 'all' })
        await expect(rowNumbers()[1]).toHaveAttribute('data-selected')
        await expect(rowNumbers()[0]).not.toHaveAttribute('data-selected')

        const cells = await callJson(client, 'set_result_tab_selection', { id: tab.id, rows: { from: 0, to: 1 }, columns: ['team', 'name'] })
        expect(cells.selection).toEqual({ rows: { from: 0, to: 1 }, columns: ['name', 'team'] })
        expect(await selectionOf()).toEqual({ rows: { from: 0, to: 1 }, columns: ['name', 'team'] })
        await expect(rowNumbers()[0]).not.toHaveAttribute('data-selected')

        const columns = await callJson(client, 'set_result_tab_selection', { id: tab.id, columns: ['id'] })
        expect(columns.selection).toEqual({ rows: 'all', columns: ['id'] })
        await expect(rowNumbers()[0]).not.toHaveAttribute('data-selected')

        expect((await callTool(client, 'set_result_tab_selection', { id: tab.id, columns: ['id', 'team'] })).text).toContain('next to each other')
        expect((await callTool(client, 'set_result_tab_selection', { id: tab.id, rows: { from: 5 } })).text).toContain('loaded rows 0 to 1')

        expect((await callJson(client, 'set_result_tab_selection', { id: tab.id })).selection).toBeNull()
        expect(await selectionOf()).toBeUndefined()

        await rowNumbers()[0].click()
        expect(await selectionOf()).toEqual({ rows: { from: 0, to: 0 }, columns: 'all' })
        await callJson(client, 'close_tab', { id: tab.id })
    })

    it('scrolls a result tab to the rows it selects', async () => {
        await callJson(client, 'run_query', { sql: 'SELECT * FROM range(300) t(n)', name: 'mcp_scroll' })
        const tab = (await callJson(client, 'list_tabs')).resultTabs.find((candidate: { title: string }) => candidate.title === 'mcp_scroll')
        await expect(resultTab().$('[data-testid="result-row-number"]*=251')).not.toBeExisting()

        await callJson(client, 'set_result_tab_selection', { id: tab.id, rows: { from: 250 } })
        const row = resultTab().$('[data-testid="result-row-number"][data-selected]')
        await expect(row).toBeDisplayedInViewport()
        await expect(row).toHaveText(expect.stringContaining('251'))
        await callJson(client, 'close_tab', { id: tab.id })
        await callJson(client, 'delete_query', { name: 'mcp_scroll' })
    })

    it('keeps Workspace queries from reading files or running other statements', async () => {
        const csv = path.join(CSV_DIR, 'normal.csv')
        const attempts: [string, string][] = [
            [`SELECT * FROM read_csv('${csv}')`, "can't use read_csv"],
            [`SELECT * FROM '${csv}'`, "isn't one"],
            [`SELECT * FROM range(3) WHERE range IN (SELECT 1 FROM read_text('${csv}'))`, "can't use read_text"],
            [`SUMMARIZE '${csv}'`, "can't use DESCRIBE, SHOW or SUMMARIZE"],
            [`COPY (SELECT 1) TO '${csv}.copy'`, 'can only run SELECT'],
            ['SELECT 1; SELECT 2', 'one statement'],
        ]
        for (const [sql, message] of attempts) {
            const result = await callTool(client, 'run_query', { sql })
            expect(result.isError).toBe(true)
            expect(result.text).toContain(message)
        }
    })

    it('runs database queries read-only', async () => {
        const result = await callTool(client, 'run_query', { database: DATABASE, sql: 'DELETE FROM mcp_employees RETURNING id' })
        expect(result.isError).toBe(true)
        expect(result.text).toContain('read-only')
        expect(result.text).toContain('open_query_tab')
        const remaining = await withPostgres((pg) => pg.query('SELECT count(*)::int AS count FROM mcp_employees'))
        expect(remaining.rows[0].count).toBe(2)
    })

    it('runs MySQL queries read-only, including DDL', async () => {
        for (const sql of ['DELETE FROM mcp_mysql_rows', 'CREATE TABLE mcp_created (x int)', 'DROP TABLE mcp_mysql_rows']) {
            const result = await callTool(client, 'run_query', { database: MYSQL_DATABASE, sql })
            expect(result.isError).toBe(true)
            expect(result.text).toContain('READ ONLY transaction')
        }
        const rows = await mysqlRows('SELECT count(*) AS count FROM mcp_mysql_rows')
        expect(rows).toEqual([{ count: 2 }])
        const created = await mysqlRows("SHOW TABLES LIKE 'mcp_created'")
        expect(created).toEqual([])
    })

    it('shows query errors in the tab and hides saved secrets in them', async () => {
        const result = await callTool(client, 'run_query', { sql: `SELECT ${SECRET}` })
        expect(result.isError).toBe(true)
        expect(result.text).not.toContain(SECRET)
        expect(result.text).toContain('••••')
        await expect(queryTab().$('pre.text-error')).toBeDisplayed()
    })

    it('imports, renames and deletes a Workspace table', async () => {
        const imported = await callJson(client, 'import_file', { path: path.join(CSV_DIR, 'normal.csv') })
        expect(imported.totalRows).toBe(2)
        await expect(sidebarItem(imported.name)).toBeDisplayed()
        await expect(resultTab()).toBeDisplayed()

        await callJson(client, 'rename_table', { name: imported.name, new_name: 'people' })
        await expect(sidebarItem('people')).toBeDisplayed()
        expect((await callJson(client, 'list_tables')).map((table: { name: string }) => table.name)).toContain('people')
        expect((await tabTitles('bottom'))).toContain('people')

        await callJson(client, 'delete_table', { name: 'people' })
        await expect(sidebarItem('people')).not.toBeExisting()
        expect((await tabTitles('bottom'))).not.toContain('people')
    })

    it('lets a Workspace query select from another Workspace query', async () => {
        await callJson(client, 'run_query', { name: 'base', sql: 'SELECT * FROM range(4) t(n)' })
        const derived = await callJson(client, 'run_query', { name: 'derived', sql: 'SELECT SUM(n) AS total FROM base' })
        expect(derived.rows.map((row: unknown[]) => row.map(String))).toEqual([['6']])

        const replaced = await callJson(client, 'run_query', { name: 'base', sql: 'SELECT * FROM range(2) t(n)' })
        expect(replaced.name).toBe('base')
        await expect(queryTab().$('.cm-content')).toHaveText('SELECT * FROM range(2) t(n)')

        const queries = await callJson(client, 'list_queries')
        expect(queries).toContain({ name: 'derived', sql: 'SELECT SUM(n) AS total FROM base', columns: ['total'] })
    })

    it('renames and deletes Workspace queries', async () => {
        await callJson(client, 'rename_query', { name: 'derived', new_name: 'summed' })
        await expect(sidebarItem('summed')).toBeDisplayed()
        expect(await tabTitles('top')).toContain('summed')

        await callJson(client, 'delete_query', { name: 'summed' })
        await expect(sidebarItem('summed')).not.toBeExisting()
        expect(await tabTitles('top')).not.toContain('summed')

        const taken = await callTool(client, 'rename_query', { name: 'base', new_name: 'base' })
        expect(taken.isError).toBe(true)
    })

    it('tells the agent that a database query can only use tables', async () => {
        await callJson(client, 'run_query', { database: DATABASE, name: 'engineers', sql: `SELECT * FROM mcp_employees WHERE team = 'eng'` })
        const result = await callTool(client, 'run_query', { database: DATABASE, sql: 'SELECT * FROM engineers' })
        expect(result.isError).toBe(true)
        expect(result.text).toContain('"engineers" is a saved query, not a table.')

        await callJson(client, 'rename_query', { database: DATABASE, name: 'engineers', new_name: 'eng_team' })
        expect((await callJson(client, 'list_queries', { database: DATABASE })).map((query: { name: string }) => query.name)).toContain('eng_team')
        await callJson(client, 'delete_query', { database: DATABASE, name: 'eng_team' })
        expect((await callJson(client, 'list_queries', { database: DATABASE })).map((query: { name: string }) => query.name)).not.toContain('eng_team')
    })

    it('downloads a database table and a saved query to the Workspace', async () => {
        const downloaded = await callJson(client, 'download_to_workspace', { database: DATABASE, name: 'mcp_employees' })
        expect(downloaded.name).toBe('mcp_employees')
        expect(downloaded.totalRows).toBe(2)
        await expect(sidebarItem('mcp_employees')).toBeExisting()
        expect(await callJson(client, 'list_tables')).toContain({ name: 'mcp_employees', columns: ['id', 'name', 'team'], downloadedFrom: `${DATABASE}.mcp_employees` })

        const taken = await callTool(client, 'download_to_workspace', { database: DATABASE, name: 'mcp_employees' })
        expect(taken.isError).toBe(true)
        expect(taken.text).toContain('already has a table or query table named "mcp_employees"')

        await callJson(client, 'run_query', { database: DATABASE, name: 'ops_team', sql: `SELECT name FROM mcp_employees WHERE team = 'ops'`, activate: false })
        const replaced = await callJson(client, 'download_to_workspace', { database: DATABASE, name: 'ops_team', replace_table: 'mcp_employees' })
        expect(replaced.name).toBe('mcp_employees')
        expect(replaced.totalRows).toBe(1)
        const joined = await callJson(client, 'run_query', { sql: 'SELECT name FROM mcp_employees' })
        expect(joined.rows).toEqual([['Joy']])

        for (const tab of (await callJson(client, 'list_tabs')).queryTabs) await callJson(client, 'close_tab', { id: tab.id })
        for (const tab of (await callJson(client, 'list_tabs')).resultTabs) await callJson(client, 'close_tab', { id: tab.id })
        await callJson(client, 'delete_query', { name: joined.name })
        await callJson(client, 'delete_query', { database: DATABASE, name: 'ops_team' })
        await callJson(client, 'delete_table', { name: 'mcp_employees' })
    })

    it('opens, moves and closes query tabs and result tabs', async () => {
        const opened = await callJson(client, 'open_query_tab', { sql: 'SELECT 42' })
        expect(opened.active).toBe(true)
        await expect(queryTab().$('.cm-content')).toHaveText('SELECT 42')

        await callJson(client, 'move_tab', { id: opened.id, index: 0 })
        const listed = (await callJson(client, 'list_tabs')).queryTabs[0]
        expect(listed.id).toBe(opened.id)
        expect(listed.unsaved).toBe(true)
        await callJson(client, 'close_tab', { id: opened.id })
        expect((await callJson(client, 'list_tabs')).queryTabs.map((tab: { id: number }) => tab.id)).not.toContain(opened.id)

        const shown = await callJson(client, 'open_result_tab', { database: DATABASE, name: 'mcp_employees' })
        expect(shown.title).toBe('mcp_employees')
        expect(shown.pinned).toBe(false)
        await expectTable({ columns: ['id', 'name', 'team'], rows: [['1', 'Har', 'eng'], ['2', 'Joy', 'ops']] })
        await callJson(client, 'move_tab', { id: shown.id, index: 0 })
        expect((await tabTitles('bottom'))[0]).toBe('mcp_employees')
        await callJson(client, 'close_tab', { id: shown.id })
        expect(await tabTitles('bottom')).not.toContain('mcp_employees')
    })

    it('pins a tab and refuses to close it until it is unpinned', async () => {
        const first = await callJson(client, 'open_result_tab', { database: DATABASE, name: 'mcp_employees' })
        const lucky = await callJson(client, 'run_query', { sql: 'SELECT 7 AS lucky' })
        const second = (await callJson(client, 'list_tabs')).resultTabs.find((tab: { title: string }) => tab.title === lucky.name)

        const pinned = await callJson(client, 'set_tab_pinned', { id: second.id })
        expect(pinned.pinned).toBe(true)
        expect(pinned.position).toBe(0)
        await expect(resultTabs()[0].$('[data-testid="tab-unpin"]')).toBeDisplayed()
        expect((await callJson(client, 'move_tab', { id: first.id, index: 0 })).position).toBe(1)
        expect((await callJson(client, 'list_tabs')).resultTabs.slice(0, 2).map((tab: { pinned: boolean }) => tab.pinned)).toEqual([true, false])

        const refused = await callTool(client, 'close_tab', { id: second.id })
        expect(refused.isError).toBe(true)
        expect(refused.text).toContain('is pinned')
        expect(await tabTitles('bottom')).toContain(lucky.name)

        await resultTabs()[0].click({ button: 'middle' })
        expect(await tabTitles('bottom')).toContain(lucky.name)

        expect((await callJson(client, 'set_tab_pinned', { id: second.id, pinned: false })).pinned).toBe(false)
        for (const tab of (await callJson(client, 'list_tabs')).queryTabs) await callJson(client, 'close_tab', { id: tab.id })
        for (const tab of [first, second]) await callJson(client, 'close_tab', { id: tab.id })
        await callJson(client, 'delete_query', { name: lucky.name })
    })

    it('switches back to open tabs by opening them again', async () => {
        const lucky = await callJson(client, 'run_query', { sql: 'SELECT 7 AS lucky' })
        const tabs = await callJson(client, 'list_tabs')
        const luckyQuery = tabs.queryTabs.find((tab: { title: string }) => tab.title === lucky.name)
        const luckyResult = tabs.resultTabs.find((tab: { title: string }) => tab.title === lucky.name)
        const other = await callJson(client, 'open_query_tab', { sql: 'SELECT 2' })
        await expect(queryTab().$('.cm-content')).toHaveText('SELECT 2')

        const reopened = await callJson(client, 'open_query_tab', { name: lucky.name })
        expect(reopened.id).toBe(luckyQuery.id)
        expect(reopened.active).toBe(true)
        await expect(queryTab().$('.cm-content')).toHaveText('SELECT 7 AS lucky')

        const employees = await callJson(client, 'open_result_tab', { database: DATABASE, name: 'mcp_employees' })
        await expectTable({ columns: ['id', 'name', 'team'], rows: [['1', 'Har', 'eng'], ['2', 'Joy', 'ops']] })
        const reshown = await callJson(client, 'open_result_tab', { name: lucky.name })
        expect(reshown.id).toBe(luckyResult.id)
        expect(reshown.active).toBe(true)
        await expectTable({ columns: ['lucky'], rows: [['7']] })

        for (const tab of [luckyQuery, other, luckyResult, employees]) await callJson(client, 'close_tab', { id: tab.id })
        await callJson(client, 'delete_query', { name: lucky.name })
    })

    it('runs queries and opens tabs without leaving the current tabs', async () => {
        const current = await callJson(client, 'open_query_tab', { sql: 'SELECT 1' })
        const employees = await callJson(client, 'open_result_tab', { database: DATABASE, name: 'mcp_employees' })

        const background = await callJson(client, 'run_query', { sql: 'SELECT 7 AS lucky', activate: false })
        expect(background.rows).toEqual([[7]])
        const opened = await callJson(client, 'open_query_tab', { sql: 'SELECT 2', activate: false })
        expect(opened.active).toBe(false)

        const tabs = await callJson(client, 'list_tabs')
        const luckyQuery = tabs.queryTabs.find((tab: { title: string }) => tab.title === background.name)
        const luckyResult = tabs.resultTabs.find((tab: { title: string }) => tab.title === background.name)
        expect(luckyQuery.active).toBe(false)
        expect(luckyResult.active).toBe(false)
        expect(tabs.queryTabs.find((tab: { id: number }) => tab.id === current.id).active).toBe(true)
        expect(tabs.resultTabs.find((tab: { id: number }) => tab.id === employees.id).active).toBe(true)
        await expect(queryTab().$('.cm-content')).toHaveText('SELECT 1')
        await expectTable({ columns: ['id', 'name', 'team'], rows: [['1', 'Har', 'eng'], ['2', 'Joy', 'ops']] })

        expect((await callJson(client, 'open_result_tab', { name: background.name, activate: false })).active).toBe(false)
        await expectTable({ columns: ['id', 'name', 'team'], rows: [['1', 'Har', 'eng'], ['2', 'Joy', 'ops']] })

        for (const tab of [current, employees, opened, luckyQuery, luckyResult]) await callJson(client, 'close_tab', { id: tab.id })
    })

    it('brings the window to the front', async () => {
        expect(await callJson(client, 'show_window')).toEqual({ shown: true })
        await browser.waitUntil(() => browser.execute(() => document.visibilityState === 'visible' && document.hasFocus()), {
            timeoutMsg: 'The window never came to the front',
        })
    })

    it('stops answering when it is turned off', async () => {
        await setEnabled(false)
        await closeDialog()
        expect(await fetch(url(), { method: 'POST' }).then(() => 'answered', () => 'refused')).toBe('refused')
        await setEnabled(true)
        await closeDialog()
        client = await connect(token)
    })
})
