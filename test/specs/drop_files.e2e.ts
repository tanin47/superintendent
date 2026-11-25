import { $, browser, expect } from '@wdio/globals'
import fs from 'node:fs'
import path from 'node:path'
import { CSV_DIR, machineFile, projectFile } from '../paths.ts'
import { dropFiles, expectTable, importCsv, projectDirty, projectName, restartFresh, saveProject, workspaceItem } from '../pageobjects/workspace.ts'

const NORMAL = { columns: ['firstname', 'last_quote_name', 'email'], rows: [['Har', 'Wat', 'Har"quote"someone@yopmail.com'], ['Joy', 'something,another', 'another@yopmail.com']] }

async function importFromDialog(files: string[]): Promise<void> {
    const dialog = $('dialog[open]')
    await expect(dialog.$('h3')).toHaveText('Import CSV files')
    expect(await dialog.$$('ul input[readonly]').map((input) => input.getValue())).toEqual(files)
    await dialog.$('button=Import').click()
    await expect(dialog).not.toBeDisplayed()
}

async function savedProjectCopy(): Promise<string> {
    fs.mkdirSync(path.dirname(projectFile()), { recursive: true })
    fs.rmSync(projectFile(), { force: true })
    await importCsv('normal.csv')
    await saveProject()
    const copy = path.join(path.dirname(projectFile()), 'dropped.super')
    fs.copyFileSync(projectFile(), copy)
    fs.rmSync(machineFile(), { force: true })
    await browser.reloadSession()
    return copy
}

describe('Drop files', () => {
    afterEach(async () => {
        await restartFresh()
    })

    it('imports CSV files dropped on the window', async () => {
        await dropFiles([path.join(CSV_DIR, 'normal.csv'), path.join(CSV_DIR, 'pipe.psv')])
        await importFromDialog(['normal.csv', 'pipe.psv'])

        await expect(workspaceItem('normal')).toBeDisplayed()
        await expect(workspaceItem('pipe')).toBeDisplayed()
        await workspaceItem('normal').click()
        await expectTable(NORMAL)
    })

    it('opens a project dropped on the window and imports the CSV files dropped with it', async () => {
        const droppedFile = await savedProjectCopy()

        await dropFiles([path.join(CSV_DIR, 'pipe.psv'), droppedFile])
        await expect(projectName()).toHaveText(path.basename(droppedFile, '.super').toUpperCase())
        await importFromDialog(['pipe.psv'])

        await expect(workspaceItem('normal')).toBeDisplayed()
        await expect(workspaceItem('pipe')).toBeDisplayed()
        await expect(projectDirty()).toBeDisplayed()
    })
})
