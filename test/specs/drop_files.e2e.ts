import { $, browser, expect } from '@wdio/globals'
import fs from 'node:fs'
import path from 'node:path'
import { CSV_DIR, machineFile, projectFile } from '../paths.ts'
import { expectTable, importCsv, projectDirty, projectName, restartFresh, saveProject, workspaceItem } from '../pageobjects/workspace.ts'

const NORMAL = { columns: ['firstname', 'last_quote_name', 'email'], rows: [['Har', 'Wat', 'Har"quote"someone@yopmail.com'], ['Joy', 'something,another', 'another@yopmail.com']] }

// Dropped files must be backed by real files, so a file input provides them before the drop is dispatched.
async function dropFiles(paths: string[]): Promise<void> {
    await browser.execute(() => {
        const input = document.createElement('input')
        input.type = 'file'
        input.multiple = true
        input.id = 'drop-source'
        input.style.display = 'none'
        document.body.append(input)
    })
    for (const filePath of paths) await $('#drop-source').addValue(filePath)
    await browser.execute(() => {
        const input = document.getElementById('drop-source') as HTMLInputElement
        const dataTransfer = new DataTransfer()
        for (const file of Array.from(input.files ?? [])) dataTransfer.items.add(file)
        input.remove()
        const target = document.querySelector('main')!
        for (const type of ['dragenter', 'dragover', 'drop']) {
            target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }))
        }
    })
}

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
