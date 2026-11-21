import { $, browser, expect } from '@wdio/globals'
import fs from 'node:fs'
import path from 'node:path'
import { CSV_DIR, WORKSPACE_FILE } from '../paths.ts'
import { expectTable, importCsv, saveWorkspace, workspaceDirty, workspaceItem, workspaceName } from '../pageobjects/workspace.ts'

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

async function savedWorkspaceCopy(): Promise<string> {
    fs.mkdirSync(path.dirname(WORKSPACE_FILE), { recursive: true })
    fs.rmSync(WORKSPACE_FILE, { force: true })
    await importCsv('normal.csv')
    await saveWorkspace()
    const copy = path.join(path.dirname(WORKSPACE_FILE), `dropped-${process.env.WDIO_WORKER_ID}.superdb`)
    fs.copyFileSync(WORKSPACE_FILE, copy)
    await browser.reloadSession()
    return copy
}

describe('Drop files', () => {
    afterEach(async () => {
        await browser.reloadSession()
    })

    it('imports CSV files dropped on the window', async () => {
        await dropFiles([path.join(CSV_DIR, 'normal.csv'), path.join(CSV_DIR, 'pipe.psv')])
        await importFromDialog(['normal.csv', 'pipe.psv'])

        await expect(workspaceItem('normal')).toBeDisplayed()
        await expect(workspaceItem('pipe')).toBeDisplayed()
        await workspaceItem('normal').click()
        await expectTable(NORMAL)
    })

    it('opens a workspace dropped on the window and imports the CSV files dropped with it', async () => {
        const workspaceFile = await savedWorkspaceCopy()

        await dropFiles([path.join(CSV_DIR, 'pipe.psv'), workspaceFile])
        await expect(workspaceName()).toHaveText(path.basename(workspaceFile, '.superdb').toUpperCase())
        await importFromDialog(['pipe.psv'])

        await expect(workspaceItem('normal')).toBeDisplayed()
        await expect(workspaceItem('pipe')).toBeDisplayed()
        await expect(workspaceDirty()).toBeDisplayed()
    })
})
