import { $, browser, expect } from '@wdio/globals'
import fs from 'node:fs'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { machineFile, mcpPort, projectFile } from '../paths.ts'
import { clickOpenProject, dropFiles, importCsv, projectDirty, projectName, restartFresh, saveProject, switchToNewWindow, workspaceItem } from '../pageobjects/workspace.ts'

const OTHER_PROJECT = path.join(path.dirname(projectFile()), 'other.super')

async function saveTestProject(): Promise<void> {
    fs.mkdirSync(path.dirname(projectFile()), { recursive: true })
    fs.rmSync(projectFile(), { force: true })
    await importCsv('normal.csv')
    await saveProject()
    await expect(projectName()).toHaveText('TEST')
}

function recentProjects(): string[] {
    if (!fs.existsSync(machineFile())) return []
    return JSON.parse(fs.readFileSync(machineFile(), 'utf8')).recentProjects ?? []
}

async function windowTitles(): Promise<string[]> {
    const current = await browser.getWindowHandle()
    const titles: string[] = []
    for (const handle of await browser.getWindowHandles()) {
        await browser.switchToWindow(handle)
        titles.push(await projectName().getText())
    }
    await browser.switchToWindow(current)
    return titles.sort()
}

describe('Multiple windows', () => {
    beforeEach(async () => {
        await saveTestProject()
        fs.rmSync(machineFile(), { force: true })
        await browser.reloadSession()
        await expect(projectName()).toHaveText('UNTITLED')
    })

    afterEach(async () => {
        fs.rmSync(OTHER_PROJECT, { force: true })
        await restartFresh()
    })

    it('opens a project in a new window when this window has changes, and keeps each Workspace separate', async () => {
        await importCsv('unicode.csv')
        await expect(projectDirty()).toBeDisplayed()
        const first = await browser.getWindowHandle()

        await clickOpenProject()
        await switchToNewWindow([first])
        await expect(projectName()).toHaveText('TEST')
        await expect(projectDirty()).not.toBeExisting()
        await expect(workspaceItem('normal')).toBeDisplayed()
        await expect(workspaceItem('unicode')).not.toBeExisting()

        await browser.switchToWindow(first)
        await expect(projectName()).toHaveText('UNTITLED')
        await expect(projectDirty()).toBeDisplayed()
        await expect(workspaceItem('unicode')).toBeDisplayed()
        await expect(workspaceItem('normal')).not.toBeExisting()
    })

    it('brings forward the window that already has the project instead of opening it again', async () => {
        await importCsv('unicode.csv')
        const first = await browser.getWindowHandle()
        await clickOpenProject()
        await switchToNewWindow([first])
        const second = await browser.getWindowHandle()

        await browser.switchToWindow(first)
        await clickOpenProject()
        await browser.switchToWindow(second)
        await browser.waitUntil(() => browser.execute(() => document.hasFocus()), { timeoutMsg: 'The project window never came to the front' })
        expect((await browser.getWindowHandles()).length).toBe(2)
    })

    it('reopens every open project when the app opens', async () => {
        await clickOpenProject()
        await expect(projectName()).toHaveText('TEST')
        fs.copyFileSync(projectFile(), OTHER_PROJECT)
        const first = await browser.getWindowHandle()

        await dropFiles([OTHER_PROJECT])
        await switchToNewWindow([first])
        await expect(projectName()).toHaveText('OTHER')

        await browser.reloadSession()
        await browser.waitUntil(async () => (await browser.getWindowHandles()).length === 2, { timeoutMsg: 'The projects never reopened' })
        await browser.waitUntil(async () => (await windowTitles()).join() === 'OTHER,TEST', { timeoutMsg: 'The windows never loaded their projects' })
    })

    it('remembers the recently opened projects, newest first', async () => {
        await clickOpenProject()
        await expect(projectName()).toHaveText('TEST')
        fs.copyFileSync(projectFile(), OTHER_PROJECT)
        const first = await browser.getWindowHandle()

        await dropFiles([OTHER_PROJECT])
        await switchToNewWindow([first])
        await expect(projectName()).toHaveText('OTHER')
        await browser.waitUntil(() => recentProjects().join() === [OTHER_PROJECT, projectFile()].join(), { timeoutMsg: 'The projects were never remembered' })

        await browser.switchToWindow(first)
        await clickOpenProject()
        await browser.waitUntil(() => recentProjects().join() === [projectFile(), OTHER_PROJECT].join(), { timeoutMsg: 'The reopened project never moved to the top' })
    })
})

describe('MCP server with multiple windows', () => {
    let client: Client

    async function setMcpEnabled(enabled: boolean): Promise<string> {
        if (!(await $('[data-testid="claude-panel"]').isExisting())) await $('[data-testid="claude-toggle"]').click()
        await $('[data-testid="mcp-server"]').click()
        const toggle = $('[data-testid="mcp-toggle"]')
        await expect(toggle).toBeEnabled()
        if ((await toggle.isSelected()) !== enabled) await toggle.click()
        const token = enabled ? (await $('[data-testid="mcp-snippet-Claude Code"]').getValue()).match(/Bearer ([\w-]+)/)![1] : ''
        await $('dialog[open]').$('button=Close').click()
        await expect($('dialog[open]')).not.toBeExisting()
        return token
    }

    async function call(name: string, args: Record<string, unknown> = {}): Promise<any> {
        const result = await client.callTool({ name, arguments: args })
        const [content] = result.content as { type: string; text: string }[]
        if (result.isError) throw new Error(`${name} failed: ${content.text}`)
        return JSON.parse(content.text)
    }

    beforeAll(async () => {
        await saveTestProject()
        fs.rmSync(machineFile(), { force: true })
        await browser.reloadSession()
        await importCsv('unicode.csv')
        const token = await setMcpEnabled(true)
        client = new Client({ name: 'e2e', version: '1.0.0' })
        await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${mcpPort()}/mcp`), {
            requestInit: { headers: { Authorization: `Bearer ${token}` } },
        }))
    })

    afterAll(async () => {
        await client?.close()
        await setMcpEnabled(false)
        await restartFresh()
    })

    it('lists the windows and runs tools in the window it is given', async () => {
        const first = await browser.getWindowHandle()
        await clickOpenProject()
        await switchToNewWindow([first])
        await expect(projectName()).toHaveText('TEST')

        const windows = await call('list_windows')
        expect(windows.length).toBe(2)
        const untitled = windows.find((window: { project: string }) => window.project === 'Untitled')
        const test = windows.find((window: { project: string }) => window.project === 'test.super')
        expect(test).toEqual(expect.objectContaining({ path: projectFile(), unsaved: false, last_used: true }))
        expect(untitled).toEqual(expect.objectContaining({ path: null, unsaved: true, last_used: false }))

        const tableNames = (tables: { name: string }[]) => tables.map((table) => table.name)
        expect(tableNames(await call('list_tables'))).toEqual(['normal'])
        expect(tableNames(await call('list_tables', { window: test.id }))).toEqual(['normal'])
        expect(tableNames(await call('list_tables', { window: untitled.id }))).toEqual(['unicode'])

        const result = await client.callTool({ name: 'list_tables', arguments: { window: 9999 } })
        expect(result.isError).toBe(true)
    })
})
