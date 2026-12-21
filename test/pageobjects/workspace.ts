import { $, $$, browser, expect } from '@wdio/globals'
import { Key } from 'webdriverio'
import path from 'node:path'
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import { CSV_DIR, exportDir, historyFile, machineFile, projectFile, userDataDir } from '../paths.ts'

export type ImportOptions = { delimiter?: string; withHeader?: boolean }
export type Table = { columns: string[]; rows: (string | null)[][] }

export function resultTab() {
    return $('div:not(.hidden) > [data-testid="result-tab"]')
}

export async function importCsv(file: string, { delimiter, withHeader = true }: ImportOptions = {}): Promise<void> {
    await $('input[type="file"][accept=".csv,text/csv,.parquet"]').addValue(path.join(CSV_DIR, file))

    const dialog = $('dialog[open]')
    await expect(dialog.$('h3')).toHaveText('Import files')
    if (!file.endsWith('.parquet')) {
        if (!withHeader) await dialog.$('label=Without header').click()
        await dialog.$('select.select-sm').selectByVisibleText(delimiter ?? 'Comma (,)')
    }
    await dialog.$('button=Import').click()
    await expect(dialog).not.toBeDisplayed()
}

export function queryTab() {
    return $('div:not(.hidden) > [data-testid="query-tab"]')
}

export async function newQuery(): Promise<void> {
    await $('[data-testid="new-query"]').click()
    await expect(activeTopTab()).toHaveText('New query')
}

export function activeTopTab() {
    return $$('div[role="tab"].tab-active')[0]
}

export async function openTopTab(title: string): Promise<void> {
    const [tab] = await $$('div[role="tab"]').filter(async (tab) => (await tab.getText()) === title)
    await tab.click()
    await expect(activeTopTab()).toHaveText(title)
}

// The autocomplete popup can cover the middle of the editor, so focus it directly instead of clicking it.
export async function focusEditor(): Promise<void> {
    const editor = await queryTab().$('.cm-content')
    await browser.execute((element) => (element as unknown as HTMLElement).focus(), editor)
}

export async function runQuery(sql: string, name?: string): Promise<void> {
    const unnamed = (await activeTopTab().getText()) === 'New query'
    await focusEditor()
    await browser.keys([Key.Ctrl, 'a'])
    await browser.keys(Key.Backspace)
    await browser.keys(sql)
    await queryTab().$('button=Run').click()
    if (unnamed) await nameQuery(name)
}

export async function nameQuery(name?: string): Promise<void> {
    const dialog = $('dialog[open]')
    await expect(dialog.$('h3')).toHaveText('Name this query', { containing: true })
    if (name !== undefined) await dialog.$('input').setValue(name)
    await dialog.$('button=Run').click()
    await expect(dialog).not.toBeExisting()
}

export async function readTable(): Promise<Table> {
    const tab = resultTab()
    const columns = await tab.$$('[data-testid="result-column"]').map((column) => column.getText())
    const rows = await tab.$$('[data-testid="result-row"]').map((row) =>
        row.$$('[data-testid="result-cell"]').map(async (cell) =>
            (await cell.$$('span=NULL').length) > 0 ? null : String(await cell.getProperty('textContent'))
        )
    )
    return { columns, rows }
}

export async function expectTable(expected: Table): Promise<void> {
    const matches = async () => JSON.stringify(await readTable()) === JSON.stringify(expected)
    await browser.waitUntil(matches, { timeoutMsg: 'The table never showed the expected rows' }).catch(() => {})
    expect(await readTable()).toEqual(expected)
}

async function columnIndex(name: string): Promise<number> {
    const columns = await resultTab().$$('[data-testid="result-column"]').map((column) => column.getText())
    const index = columns.indexOf(name)
    if (index === -1) throw new Error(`No column named "${name}" in ${JSON.stringify(columns)}`)
    return index
}

const NEXT_SORT_ICON: Record<string, string> = {
    'ph-arrows-down-up': 'ph-sort-ascending',
    'ph-sort-ascending': 'ph-sort-descending',
    'ph-sort-descending': 'ph-arrows-down-up',
}

export async function clickSort(column: string): Promise<void> {
    await expect(resultTab().$('.loading-bars')).not.toBeExisting()
    const button = resultTab().$$('[data-testid="result-column-sort"]')[await columnIndex(column)]
    const icon = button.$('i')
    const current = (await icon.getAttribute('class') ?? '').split(' ').find((name) => name in NEXT_SORT_ICON)!
    await button.click()
    await expect(icon).toHaveElementClass(NEXT_SORT_ICON[current])
}

export async function openFilter(column: string): Promise<void> {
    await resultTab().$$('[data-testid="result-column-filter"]')[await columnIndex(column)].click()
    await expect($('dialog[open] h3')).toHaveText(`Filter ${column}`)
}

export async function applyFilter(column: string, value: string): Promise<void> {
    await openFilter(column)
    await $('dialog[open] input.input').setValue(value)
    await $('dialog[open]').$('button=Apply').click()
    await expect(resultTab().$(`span=Filtered by ${column}`)).toBeDisplayed()
}

export async function clearFilter(column: string): Promise<void> {
    await openFilter(column)
    await $('dialog[open]').$('label=No filter').click()
    await $('dialog[open]').$('button=Apply').click()
    await expect(resultTab().$(`span=Filtered by ${column}`)).not.toBeExisting()
}

export async function clickCell(row: number, column: string): Promise<void> {
    const index = await columnIndex(column)
    await resultTab().$$('[data-testid="result-row"]')[row].$$('[data-testid="result-cell"]')[index].click()
}

export function rowDeleteButton(row: number) {
    return resultTab().$$('[data-testid="result-row"]')[row].$('[data-testid="result-row-delete"]')
}

export async function clickDeleteRow(row: number): Promise<void> {
    await resultTab().$$('[data-testid="result-row-number"]')[row].moveTo()
    await rowDeleteButton(row).click()
    await expect($('dialog[open] h3')).toHaveText(`Delete row ${row + 1}`)
}

export async function deleteRow(row: number): Promise<void> {
    await clickDeleteRow(row)
    await $('dialog[open]').$('button=Delete').click()
}

export async function openInsertRow(table: string): Promise<void> {
    await resultTab().$('[data-testid="result-add-row"]').click()
    await expect($('dialog[open] h3')).toHaveText(`Add row to ${table}`)
    await expect($$('dialog[open] [data-testid="insert-field"]')[0]).toBeDisplayed()
}

async function insertField(name: string) {
    const [field] = await $$('dialog[open] [data-testid="insert-field"]').filter(async (field) =>
        (await field.$('[data-testid="insert-field-name"]').getText()) === name
    )
    if (!field) throw new Error(`No insert field named "${name}"`)
    return field
}

export async function insertModes(name: string): Promise<string[]> {
    return (await insertField(name)).$$('select option').map((option) => option.getText())
}

export async function setInsertMode(name: string, mode: string): Promise<void> {
    await (await insertField(name)).$('select').selectByVisibleText(mode)
}

export async function setInsertValue(name: string, value: string): Promise<void> {
    const field = await insertField(name)
    await field.$('select').selectByVisibleText('Value')
    await field.$('textarea, input').setValue(value)
}

export async function submitInsertRow(): Promise<void> {
    await $('dialog[open]').$('button=Insert').click()
}

export function pinnedWarning() {
    return resultTab().$('[data-testid="result-pinned-warning"]')
}

export async function openImportDialog(file: string): Promise<void> {
    await $('input[type="file"][accept=".csv,text/csv,.parquet"]').addValue(path.join(CSV_DIR, file))
    await expect($('dialog[open] h3')).toHaveText('Import files')
}

export async function openExportDialog(): Promise<void> {
    await resultTab().$('[data-testid="result-export-csv"]').click()
    await expect($('dialog[open] h3')).toHaveText('Export CSV')
}

export function dialogDelimiter(): Promise<string> {
    return $('dialog[open] select.select-sm').getValue()
}

export async function cancelDialog(): Promise<void> {
    await $('dialog[open]').$('button=Cancel').click()
    await expect($('dialog[open]')).not.toBeExisting()
}

export async function exportCsv(name: string, view: string, rows: number, delimiter?: string): Promise<string> {
    const exportPath = path.join(exportDir(), `${name}.csv`)
    fs.rmSync(exportPath, { force: true })
    fs.mkdirSync(exportDir(), { recursive: true })

    await resultTab().$('[data-testid="result-export-csv"]').click()
    const dialog = $('dialog[open]')
    await expect(dialog.$('h3')).toHaveText('Export CSV')
    await expect(dialog).toHaveText(expect.stringContaining(view))
    await dialog.$('select').selectByVisibleText(delimiter ?? 'Comma (,)')
    await dialog.$('button=Export…').click()
    await expect(dialog).toHaveText(expect.stringContaining(`Saved ${rows} ${rows === 1 ? 'row' : 'rows'} to ${exportPath}`))
    await dialog.$('button=Close').click()
    await expect(dialog).not.toBeExisting()

    return fs.readFileSync(exportPath, 'utf8')
}

export function projectName() {
    return $('[data-testid="project-name"]')
}

export function projectDirty() {
    return $('[data-testid="project-dirty"]')
}

export async function saveProject(): Promise<void> {
    await $('aside [data-tip^="Save project"] button').click()
    await expect(projectDirty()).not.toBeExisting()
}

export async function clickOpenProject(): Promise<void> {
    await $('aside [data-tip^="Open project"] button').click()
}

// Starts the app as if on a new computer: no last project and no saved passwords.
// The app writes its machine file in the background, so a file changed while it runs can be overwritten. Stop the
// app first, then change the files and start it again. With a fixed profile, chromedriver on macOS closes the app
// gracefully instead of killing it, and a window with unsaved changes blocks that, so kill it by its profile.
export async function restartApp(change: () => void = () => {}): Promise<void> {
    const pattern = `--user-data-dir=${userDataDir()}`
    if (process.platform === 'win32') {
        // The app holds a single-instance lock on Windows, so a new instance started before the old one exits quits right away.
        const script = `$apps = Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains('${pattern.replaceAll("'", "''")}') }
$apps | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
$apps | ForEach-Object { Wait-Process -Id $_.ProcessId -Timeout 10 -ErrorAction SilentlyContinue }`
        spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script])
    } else {
        spawnSync('pkill', ['-KILL', '-f', '--', pattern])
        await browser.waitUntil(() => spawnSync('pgrep', ['-f', '--', pattern]).status !== 0, { timeout: 10000, timeoutMsg: 'The app never exited' })
    }
    await browser.deleteSession({ shutdownDriver: false }).catch(() => {})
    change()
    await browser.reloadSession()
}

export async function restartFresh(): Promise<void> {
    // Closing a window with unsaved changes would flash the save prompt before the app is killed. Ignoring the
    // page's attempt to cancel the close lets the window close right away.
    await browser.execute(() => {
        BeforeUnloadEvent.prototype.preventDefault = () => {}
        Object.defineProperty(BeforeUnloadEvent.prototype, 'returnValue', { get: () => '', set: () => {}, configurable: true })
    }).catch(() => {})
    await restartApp(() => {
        for (const file of [machineFile(), projectFile(), historyFile()]) fs.rmSync(file, { force: true })
    })
}

export function workspaceItem(name: string) {
    return $('aside').$(`span=${name}`)
}

export async function closeWindow(): Promise<void> {
    // The page cancels the close in beforeunload, which chromedriver reports as an error.
    await browser.execute(() => window.close()).catch(() => {})
}

const MOD = process.platform === 'darwin' ? Key.Command : Key.Ctrl

export async function copySelection(message: string): Promise<void> {
    await browser.keys([MOD, 'c'])
    await expect(resultTab()).toHaveText(expect.stringContaining(message))
}

export async function readClipboard(): Promise<{ text: string, html: string }> {
    return await browser.execute(async () => {
        const [item] = await navigator.clipboard.read()
        return {
            text: await (await item.getType('text/plain')).text(),
            html: await (await item.getType('text/html')).text(),
        }
    })
}

export async function readClipboardText(): Promise<string> {
    return await browser.execute(() => navigator.clipboard.readText())
}

// Dropped files must be backed by real files, so a file input provides them before the drop is dispatched.
export async function dropFiles(paths: string[]): Promise<void> {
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

export async function switchToNewWindow(previous: string[]): Promise<void> {
    await browser.waitUntil(async () => (await browser.getWindowHandles()).length > previous.length, { timeoutMsg: 'No new window opened' })
    const handle = (await browser.getWindowHandles()).find((candidate) => !previous.includes(candidate))!
    await browser.switchToWindow(handle)
}
