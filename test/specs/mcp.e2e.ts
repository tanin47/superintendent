import fs from 'node:fs'
import path from 'node:path'
import { $, browser, expect } from '@wdio/globals'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { databasesFile, mcpPort } from '../paths.ts'
import { CONNECTION, withPostgres } from '../pageobjects/postgres.ts'
import { activeTopTab, expectTable, queryTab } from '../pageobjects/workspace.ts'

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
    await $('[data-testid="ai-agents"]').click()
    await expect($('dialog[open]').$('h3')).toHaveText('AI agents')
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

async function callTool(client: Client, name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
    const result = await client.callTool({ name, arguments: args })
    const [content] = result.content as { type: string; text: string }[]
    return { isError: result.isError === true, text: content.text }
}

describe('AI agents over MCP', () => {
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

        const tables = JSON.parse((await callTool(client, 'list_sources')).text).workspace.tables
        expect(tables).toContain(parsed.name)
    })

    it('shows query errors in the tab and hides saved secrets in them', async () => {
        const result = await callTool(client, 'run_query', { sql: `SELECT ${SECRET}` })
        expect(result.isError).toBe(true)
        expect(result.text).not.toContain(SECRET)
        expect(result.text).toContain('••••')
        await expect(queryTab().$('pre.text-error')).toBeDisplayed()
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
