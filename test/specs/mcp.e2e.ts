import fs from 'node:fs'
import path from 'node:path'
import { $, browser, expect } from '@wdio/globals'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { CSV_DIR, databasesFile, mcpPort } from '../paths.ts'
import { CONNECTION, withPostgres } from '../pageobjects/postgres.ts'
import { activeTopTab, expectTable, queryTab, resultTab } from '../pageobjects/workspace.ts'

const DATABASE = 'test_pg'
const OTHER_DATABASE = 'other_pg'
const SECRET = 'Sekret_Value_42'

type ToolResult = { isError?: boolean; text: string }

function url(): string {
    return `http://127.0.0.1:${mcpPort()}/mcp`
}

function writeDatabases(): void {
    const connection = { ...CONNECTION, ssl: 'disable' }
    fs.mkdirSync(path.dirname(databasesFile()), { recursive: true })
    fs.writeFileSync(databasesFile(), JSON.stringify({
        version: 1,
        databases: [
            { name: DATABASE, engine: 'postgresql', hue: 250, connection },
            { name: OTHER_DATABASE, engine: 'postgresql', hue: 25, connection: { ...connection, user: 'nobody', password: SECRET } },
        ],
    }))
}

async function openAgentsDialog(): Promise<void> {
    if (!(await $('[data-testid="claude-panel"]').isExisting())) await $('[data-testid="claude-toggle"]').click()
    await $('[data-testid="mcp-server"]').click()
    await expect($('dialog[open]').$('h3')).toHaveText('MCP server')
}

async function closeDialog(): Promise<void> {
    await $('dialog[open]').$('button=Close').click()
    await expect($('dialog[open]')).not.toBeExisting()
}

async function setEnabled(enabled: boolean): Promise<void> {
    await openAgentsDialog()
    const toggle = $('[data-testid="mcp-toggle"]')
    await expect(toggle).toBeEnabled()
    if ((await toggle.isSelected()) !== enabled) await toggle.click()
    if (enabled) await expect($('[data-testid="mcp-status"]')).toHaveText(`Listening on ${url()}`)
    else await expect($('[data-testid="mcp-status"]')).not.toBeExisting()
}

async function readToken(): Promise<string> {
    const snippet = await $('[data-testid="mcp-snippet-Claude Code"]').getValue()
    return snippet.match(/Bearer ([\w-]+)/)![1]
}

async function connect(token: string): Promise<Client> {
    const client = new Client({ name: 'e2e', version: '1.0.0' })
    await client.connect(new StreamableHTTPClientTransport(new URL(url()), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }))
    return client
}

function sidebarItem(name: string) {
    return $('[data-testid="sidebar"]').$(`div[title="${name}"]`)
}

async function tabTitles(pane: 'top' | 'bottom'): Promise<string[]> {
    const tabs = pane === 'top' ? $('main').$$('div[role="tab"]') : $('section.pane-bottom').$$('div[role="tab"]')
    return tabs.map((tab) => tab.getText())
}

async function callJson(client: Client, name: string, args: Record<string, unknown> = {}): Promise<any> {
    const result = await callTool(client, name, args)
    if (result.isError) throw new Error(`${name} failed: ${result.text}`)
    return JSON.parse(result.text)
}

async function callTool(client: Client, name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
    const result = await client.callTool({ name, arguments: args })
    const [content] = result.content as { type: string; text: string }[]
    return { isError: result.isError === true, text: content.text }
}

describe('MCP server', () => {
    let token: string
    let client: Client

    beforeAll(async () => {
        await withPostgres(async (pg) => {
            await pg.query('DROP TABLE IF EXISTS mcp_employees')
            await pg.query('CREATE TABLE mcp_employees (id integer PRIMARY KEY, name text NOT NULL, team text)')
            await pg.query(`INSERT INTO mcp_employees VALUES (1, 'Har', 'eng'), (2, 'Joy', 'ops')`)
        })
        writeDatabases()
        await browser.reloadSession()
        await setEnabled(true)
        token = await readToken()
        await closeDialog()
        client = await connect(token)
    })

    afterAll(async () => {
        await client?.close()
        await setEnabled(false)
        await closeDialog()
        fs.rmSync(databasesFile(), { force: true })
        await withPostgres((pg) => pg.query('DROP TABLE IF EXISTS mcp_employees'))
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
        ])
        expect(result.text).not.toContain(SECRET)
        expect(result.text).not.toContain('password')
        expect(result.text).not.toContain(CONNECTION.user)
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

    it('shows query errors in the tab and hides saved secrets in them', async () => {
        const result = await callTool(client, 'run_query', { sql: `SELECT ${SECRET}` })
        expect(result.isError).toBe(true)
        expect(result.text).not.toContain(SECRET)
        expect(result.text).toContain('••••')
        await expect(queryTab().$('pre.text-error')).toBeDisplayed()
    })

    it('imports, renames and deletes a Workspace table', async () => {
        const imported = await callJson(client, 'import_csv', { path: path.join(CSV_DIR, 'normal.csv') })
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
        expect(taken.text).toContain('already has a table or query named "mcp_employees"')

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
        expect((await callJson(client, 'list_tabs')).queryTabs[0].id).toBe(opened.id)
        await callJson(client, 'close_tab', { id: opened.id })
        expect((await callJson(client, 'list_tabs')).queryTabs.map((tab: { id: number }) => tab.id)).not.toContain(opened.id)

        const shown = await callJson(client, 'open_result_tab', { database: DATABASE, name: 'mcp_employees' })
        expect(shown.title).toBe('mcp_employees')
        await expectTable({ columns: ['id', 'name', 'team'], rows: [['1', 'Har', 'eng'], ['2', 'Joy', 'ops']] })
        await callJson(client, 'move_tab', { id: shown.id, index: 0 })
        expect((await tabTitles('bottom'))[0]).toBe('mcp_employees')
        await callJson(client, 'close_tab', { id: shown.id })
        expect(await tabTitles('bottom')).not.toContain('mcp_employees')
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
