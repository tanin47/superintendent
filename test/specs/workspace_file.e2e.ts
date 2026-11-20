import { $, browser, expect } from '@wdio/globals'
import fs from 'node:fs'
import path from 'node:path'
import { WORKSPACE_FILE } from '../paths.ts'
import { activeTopTab, cancelDialog, clickOpenWorkspace, closeWindow, dialogDelimiter, expectTable, exportCsv, openExportDialog, openImportDialog, importCsv, queryTab, resultTab, runQuery, saveWorkspace, workspaceDirty, workspaceItem, workspaceName } from '../pageobjects/workspace.ts'

const TABLE_COLUMNS = ['firstname', 'last_quote_name', 'email']
const HAR = ['Har', 'Wat', 'Har"quote"someone@yopmail.com']
const JOY = ['Joy', 'something,another', 'another@yopmail.com']
const SQL = 'SELECT firstname, length(email) AS email_length FROM normal ORDER BY firstname'
const QUERY_COLUMNS = ['firstname', 'email_length']
const QUERY_ROWS = [['Har', '29'], ['Joy', '19']]

describe('Workspace file', () => {
    let queryName: string

    beforeEach(async () => {
        fs.mkdirSync(path.dirname(WORKSPACE_FILE), { recursive: true })
        fs.rmSync(WORKSPACE_FILE, { force: true })

        await expect(workspaceName()).toHaveText('WORKSPACE')
        await expect(workspaceDirty()).not.toBeExisting()

        await importCsv('normal.csv')
        await expectTable({ columns: TABLE_COLUMNS, rows: [HAR, JOY] })
        await runQuery(SQL)
        await expectTable({ columns: QUERY_COLUMNS, rows: QUERY_ROWS })
        queryName = await activeTopTab().getText()
        await expect(workspaceDirty()).toBeDisplayed()

        await saveWorkspace()
        await expect(workspaceName()).toHaveText('TEST')
        expect(fs.existsSync(WORKSPACE_FILE)).toBe(true)
    })

    afterEach(async () => {
        await browser.reloadSession()
    })

    it('opens the saved tables and queries in a new session', async () => {
        await browser.reloadSession()
        await clickOpenWorkspace()
        await expect(workspaceName()).toHaveText('TEST')
        await expect(workspaceDirty()).not.toBeExisting()

        await workspaceItem('normal').click()
        await expectTable({ columns: TABLE_COLUMNS, rows: [HAR, JOY] })

        await workspaceItem(queryName).click()
        await expect(activeTopTab()).toHaveText(queryName)
        await expect(queryTab().$('.cm-content')).toHaveText(SQL)
        await expectTable({ columns: QUERY_COLUMNS, rows: QUERY_ROWS })
    })

    it('prefers the Workspace import delimiter over the global one', async () => {
        await importCsv('pipe.psv', { delimiter: 'Pipe (|)' })

        await browser.reloadSession()
        await openImportDialog('normal.csv')
        expect(await dialogDelimiter()).toBe('|')
        await cancelDialog()

        await clickOpenWorkspace()
        await expect(workspaceName()).toHaveText('TEST')
        await openImportDialog('normal.csv')
        expect(await dialogDelimiter()).toBe(',')
    })

    it('prefers the Workspace export delimiter over the global one', async () => {
        expect(await exportCsv(queryName, 'No filters or sorts', 2, 'Tab')).toBe('firstname\temail_length\nHar\t29\nJoy\t19\n')
        await saveWorkspace()
        await exportCsv(queryName, 'No filters or sorts', 2, 'Pipe (|)')

        await browser.reloadSession()
        await importCsv('normal.csv')
        await openExportDialog()
        expect(await dialogDelimiter()).toBe('|')
        await cancelDialog()

        await clickOpenWorkspace()
        await $('dialog[open]').$("button=Don't save").click()
        await expect(workspaceName()).toHaveText('TEST')
        await workspaceItem('normal').click()
        await openExportDialog()
        expect(await dialogDelimiter()).toBe('\t')
    })

    it('asks before replacing unsaved changes', async () => {
        await importCsv('unicode.csv')
        await expect(workspaceDirty()).toBeDisplayed()

        await clickOpenWorkspace()
        const dialog = $('dialog[open]')
        await expect(dialog.$('h3')).toHaveText('Save changes to test?')
        await dialog.$('button=Cancel').click()
        await expect(dialog).not.toBeExisting()
        await expect(workspaceItem('unicode')).toBeDisplayed()

        await clickOpenWorkspace()
        await $('dialog[open]').$("button=Don't save").click()
        await expect(workspaceItem('unicode')).not.toBeExisting()
        await expect(workspaceItem('normal')).toBeDisplayed()
        await expect(workspaceDirty()).not.toBeExisting()
        await expect(resultTab()).not.toBeExisting()
    })
})

describe('Closing the window', () => {
    beforeEach(async () => {
        fs.mkdirSync(path.dirname(WORKSPACE_FILE), { recursive: true })
        fs.rmSync(WORKSPACE_FILE, { force: true })
    })

    afterEach(async () => {
        await browser.reloadSession()
    })

    it('asks before discarding unsaved changes and stays open on cancel', async () => {
        await importCsv('normal.csv')
        await closeWindow()

        const dialog = $('dialog[open]')
        await expect(dialog.$('h3')).toHaveText('Save changes to Workspace?')
        await expect(dialog).toHaveText(expect.stringContaining('Closing the window discards the workspace.'))
        await dialog.$('button=Cancel').click()
        await expect(dialog).not.toBeExisting()
        await expect(workspaceItem('normal')).toBeDisplayed()
        await expect(workspaceDirty()).toBeDisplayed()
    })

    it('saves the workspace before closing', async () => {
        await importCsv('normal.csv')
        await closeWindow()

        await $('dialog[open]').$('button=Save').click()
        await browser.waitUntil(() => fs.existsSync(WORKSPACE_FILE), { timeoutMsg: 'The workspace was never saved' })
        await browser.waitUntil(
            async () => (await browser.getWindowHandles().then((handles) => handles.length, () => 0)) === 0,
            { timeoutMsg: 'The window never closed' },
        )
    })
})
