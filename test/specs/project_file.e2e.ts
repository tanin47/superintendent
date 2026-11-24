import { $, browser, expect } from '@wdio/globals'
import fs from 'node:fs'
import path from 'node:path'
import { machineFile, projectFile } from '../paths.ts'
import { activeTopTab, cancelDialog, clickOpenProject, closeWindow, dialogDelimiter, expectTable, exportCsv, openExportDialog, openImportDialog, importCsv, projectDirty, projectName, queryTab, restartFresh, resultTab, runQuery, saveProject, workspaceItem } from '../pageobjects/workspace.ts'

const TABLE_COLUMNS = ['firstname', 'last_quote_name', 'email']
const HAR = ['Har', 'Wat', 'Har"quote"someone@yopmail.com']
const JOY = ['Joy', 'something,another', 'another@yopmail.com']
const SQL = 'SELECT firstname, length(email) AS email_length FROM normal ORDER BY firstname'
const QUERY_COLUMNS = ['firstname', 'email_length']
const QUERY_ROWS = [['Har', '29'], ['Joy', '19']]

// Starts the app without reopening the last project, which stays on disk to be opened again.
async function restartWithoutLastProject(): Promise<void> {
    fs.rmSync(machineFile(), { force: true })
    await browser.reloadSession()
}

describe('Project file', () => {
    let queryName: string

    beforeEach(async () => {
        fs.mkdirSync(path.dirname(projectFile()), { recursive: true })
        fs.rmSync(projectFile(), { force: true })

        await expect(projectName()).toHaveText('UNTITLED')
        await expect(projectDirty()).not.toBeExisting()

        await importCsv('normal.csv')
        await expectTable({ columns: TABLE_COLUMNS, rows: [HAR, JOY] })
        await runQuery(SQL)
        await expectTable({ columns: QUERY_COLUMNS, rows: QUERY_ROWS })
        queryName = await activeTopTab().getText()
        await expect(projectDirty()).toBeDisplayed()

        await saveProject()
        await expect(projectName()).toHaveText('TEST')
        expect(fs.existsSync(projectFile())).toBe(true)
    })

    afterEach(async () => {
        await restartFresh()
    })

    it('reopens the last project with its tables and queries when the app opens', async () => {
        await browser.reloadSession()
        await expect(projectName()).toHaveText('TEST')
        await expect(projectDirty()).not.toBeExisting()

        await workspaceItem('normal').click()
        await expectTable({ columns: TABLE_COLUMNS, rows: [HAR, JOY] })

        await workspaceItem(queryName).click()
        await expect(activeTopTab()).toHaveText(queryName)
        await expect(queryTab().$('.cm-content')).toHaveText(SQL)
        await expectTable({ columns: QUERY_COLUMNS, rows: QUERY_ROWS })
    })

    it('opens a saved project', async () => {
        await restartWithoutLastProject()
        await expect(projectName()).toHaveText('UNTITLED')
        await expect(workspaceItem('normal')).not.toBeExisting()

        await clickOpenProject()
        await expect(projectName()).toHaveText('TEST')
        await expect(projectDirty()).not.toBeExisting()
        await workspaceItem('normal').click()
        await expectTable({ columns: TABLE_COLUMNS, rows: [HAR, JOY] })
    })

    it('prefers the project import delimiter over the global one', async () => {
        await importCsv('pipe.psv', { delimiter: 'Pipe (|)' })

        await restartWithoutLastProject()
        await openImportDialog('normal.csv')
        expect(await dialogDelimiter()).toBe('|')
        await cancelDialog()

        await clickOpenProject()
        await expect(projectName()).toHaveText('TEST')
        await openImportDialog('normal.csv')
        expect(await dialogDelimiter()).toBe(',')
    })

    it('prefers the project export delimiter over the global one', async () => {
        expect(await exportCsv(queryName, 'No filters or sorts', 2, 'Tab')).toBe('firstname\temail_length\nHar\t29\nJoy\t19\n')
        await saveProject()
        await exportCsv(queryName, 'No filters or sorts', 2, 'Pipe (|)')

        await restartWithoutLastProject()
        await importCsv('normal.csv')
        await openExportDialog()
        expect(await dialogDelimiter()).toBe('|')
        await cancelDialog()

        await clickOpenProject()
        await $('dialog[open]').$("button=Don't save").click()
        await expect(projectName()).toHaveText('TEST')
        await workspaceItem('normal').click()
        await openExportDialog()
        expect(await dialogDelimiter()).toBe('\t')
    })

    it('asks before replacing unsaved changes', async () => {
        await importCsv('unicode.csv')
        await expect(projectDirty()).toBeDisplayed()

        await clickOpenProject()
        const dialog = $('dialog[open]')
        await expect(dialog.$('h3')).toHaveText('Save changes to test?')
        await dialog.$('button=Cancel').click()
        await expect(dialog).not.toBeExisting()
        await expect(workspaceItem('unicode')).toBeDisplayed()

        await clickOpenProject()
        await $('dialog[open]').$("button=Don't save").click()
        await expect(workspaceItem('unicode')).not.toBeExisting()
        await expect(workspaceItem('normal')).toBeDisplayed()
        await expect(projectDirty()).not.toBeExisting()
        await expect(resultTab()).not.toBeExisting()
    })
})

describe('Closing the window', () => {
    beforeEach(async () => {
        fs.mkdirSync(path.dirname(projectFile()), { recursive: true })
        fs.rmSync(projectFile(), { force: true })
    })

    afterEach(async () => {
        await restartFresh()
    })

    it('asks before discarding unsaved changes and stays open on cancel', async () => {
        await importCsv('normal.csv')
        await closeWindow()

        const dialog = $('dialog[open]')
        await expect(dialog.$('h3')).toHaveText('Save changes to Untitled?')
        await expect(dialog).toHaveText(expect.stringContaining('Closing the window discards the project.'))
        await dialog.$('button=Cancel').click()
        await expect(dialog).not.toBeExisting()
        await expect(workspaceItem('normal')).toBeDisplayed()
        await expect(projectDirty()).toBeDisplayed()
    })

    it('saves the project before closing', async () => {
        await importCsv('normal.csv')
        await closeWindow()

        await $('dialog[open]').$('button=Save').click()
        await browser.waitUntil(() => fs.existsSync(projectFile()), { timeoutMsg: 'The project was never saved' })
        await browser.waitUntil(
            async () => (await browser.getWindowHandles().then((handles) => handles.length, () => 0)) === 0,
            { timeoutMsg: 'The window never closed' },
        )
    })
})
