import { $, $$, browser, expect } from '@wdio/globals'
import { Key } from 'webdriverio'
import { activeTopTab, expectTable, focusEditor, nameQuery, newQuery, queryTab, restartApp, restartFresh, runQuery } from '../pageobjects/workspace.ts'

type ChainablePromiseElement = ReturnType<typeof $>

function dirtyDot() {
    return activeTopTab().$('[data-testid="tab-dirty"]')
}

function dirtyLabel() {
    return queryTab().$('[data-testid="query-dirty"]')
}

// A short top pane can leave the editor too small for WebDriver to call it visible, so read the text directly.
async function expectContent(element: ChainablePromiseElement, text: string): Promise<void> {
    await browser.waitUntil(async () => String(await element.getProperty('textContent')).trim() === text, { timeoutMsg: `Never showed "${text}"` }).catch(() => {})
    expect(String(await element.getProperty('textContent')).trim()).toBe(text)
}

async function typeInEditor(text: string): Promise<void> {
    await focusEditor()
    await browser.keys(text)
}

async function openTabHistory() {
    await queryTab().$('[data-testid="tab-history"]').click()
    const panel = queryTab().$('[data-testid="tab-history-panel"]')
    await expect(panel).toBeDisplayed()
    return panel
}

async function openGlobalHistory() {
    await $('[data-testid="history"]').click()
    const dialog = $('[data-testid="history-dialog"]')
    await expect(dialog).toBeDisplayed()
    return dialog
}

async function historySql(container: ChainablePromiseElement): Promise<string[]> {
    return container.$$('[data-testid="history-sql"]').map((sql) => sql.getText())
}

async function search(container: ChainablePromiseElement, text: string): Promise<void> {
    const input = await container.$('[data-testid="history-search"]').getElement()
    await browser.execute((element, value) => {
        const field = element as unknown as HTMLInputElement
        field.value = value
        field.dispatchEvent(new Event('input', { bubbles: true }))
    }, input, text)
}

async function confirm(label: string): Promise<void> {
    await $(`button=${label}`).click()
    await expect($(`button=${label}`)).not.toBeExisting()
}

describe('Query history', () => {
    afterEach(async () => {
        await restartFresh()
    })

    it('marks a query tab as edited until it runs', async () => {
        await expect(dirtyDot()).not.toBeExisting()
        await typeInEditor('SELECT 1 AS n')
        await expect(dirtyDot()).toBeExisting()
        await expectContent(dirtyLabel(), 'Not run')

        await queryTab().$('button=Run').click()
        await nameQuery('one')
        await expectTable({ columns: ['n'], rows: [['1']] })
        await expect(dirtyDot()).not.toBeExisting()
        await expect(dirtyLabel()).not.toBeExisting()

        await typeInEditor(' + 1')
        await expect(dirtyDot()).toBeExisting()
        await expectContent(dirtyLabel(), 'Edited')

        await browser.keys([Key.Backspace, Key.Backspace, Key.Backspace, Key.Backspace])
        await expect(dirtyDot()).not.toBeExisting()
    })

    it('asks before closing a tab whose SQL has not run', async () => {
        await newQuery()
        const tabs = () => $$('div[role="tab"]').length
        const before = await tabs()

        await typeInEditor('SELECT 2')
        await activeTopTab().$('[data-testid="tab-close"]').click()
        await expect($('dialog[open] h3')).toHaveText('Close "New query"?')
        await confirm('Cancel')
        expect(await tabs()).toBe(before)

        await activeTopTab().$('[data-testid="tab-close"]').click()
        await confirm('Discard and close')
        await browser.waitUntil(async () => (await tabs()) === before - 1, { timeoutMsg: 'The tab never closed' })

        await newQuery()
        await activeTopTab().$('[data-testid="tab-close"]').click()
        await expect($('dialog[open]')).not.toBeExisting()
        await browser.waitUntil(async () => (await tabs()) === before - 1, { timeoutMsg: 'The clean tab never closed' })
    })

    it('keeps the runs of each query tab, including failed ones', async () => {
        await runQuery('SELECT 1 AS n', 'numbers')
        await expectTable({ columns: ['n'], rows: [['1']] })
        await runQuery('SELECT * FROM missing_table')
        await expect(queryTab().$('pre.text-error')).toBeDisplayed()
        // The last run succeeds so the error goes away.
        await runQuery('SELECT 2 AS n')
        await expectTable({ columns: ['n'], rows: [['2']] })
        await expect(queryTab().$('pre.text-error')).not.toBeExisting()

        let panel = await openTabHistory()
        await expect(panel.$$('[data-testid="history-entry"]')).toBeElementsArrayOfSize(3)
        expect(await historySql(panel)).toEqual(['SELECT 2 AS n', 'SELECT * FROM missing_table', 'SELECT 1 AS n'])
        await expect(panel.$$('[data-testid="history-entry"]')[1]).toHaveText(expect.stringContaining('Failed'))

        await search(panel, 'missing')
        await expect(panel.$$('[data-testid="history-entry"]')).toBeElementsArrayOfSize(1)
        await search(panel, '')
        await expect(panel.$$('[data-testid="history-entry"]')).toBeElementsArrayOfSize(3)

        await panel.$$('[data-testid="history-entry"]')[2].$('[data-testid="history-sql"]').click()
        await expectContent(queryTab().$('.cm-content'), 'SELECT 1 AS n')
        await expectContent(dirtyLabel(), 'Edited')

        await newQuery()
        await runQuery('SELECT 3 AS n', 'three')
        await expectTable({ columns: ['n'], rows: [['3']] })
        panel = await openTabHistory()
        await expect(panel.$$('[data-testid="history-entry"]')).toBeElementsArrayOfSize(1)
        expect(await historySql(panel)).toEqual(['SELECT 3 AS n'])

        await panel.$('[data-testid="tab-history-clear"]').click()
        await confirm('Clear history')
        panel = await openTabHistory()
        await expect(panel).toHaveText(expect.stringContaining('No queries have run yet.'))

        const dialog = await openGlobalHistory()
        expect(await historySql(dialog)).toEqual(['SELECT 2 AS n', 'SELECT * FROM missing_table', 'SELECT 1 AS n'])
    })

    it('runs a new query after its first run fails', async () => {
        await runQuery('SELECT * FROM missing_table', 'numbers')
        await expect(queryTab().$('pre.text-error')).toBeDisplayed()
        await expect(activeTopTab()).toHaveText('New query')

        await runQuery('SELECT 1 AS n', 'numbers')
        await expectTable({ columns: ['n'], rows: [['1']] })
        await expect(queryTab().$('pre.text-error')).not.toBeExisting()
        await expect(activeTopTab()).toHaveText('numbers')

        const panel = await openTabHistory()
        expect(await historySql(panel)).toEqual(['SELECT 1 AS n', 'SELECT * FROM missing_table'])
    })

    it('searches, reopens and clears the global history across restarts', async () => {
        await runQuery('SELECT 1 AS apples', 'apples')
        await newQuery()
        await runQuery('SELECT 2 AS pears', 'pears')
        await restartApp()

        let dialog = await openGlobalHistory()
        expect(await historySql(dialog)).toEqual(['SELECT 2 AS pears', 'SELECT 1 AS apples'])

        await search(dialog, 'apple')
        expect(await historySql(dialog)).toEqual(['SELECT 1 AS apples'])
        await search(dialog, 'nothing matches')
        await expect(dialog).toHaveText(expect.stringContaining('No queries match "nothing matches".'))
        await search(dialog, '')

        await dialog.$$('[data-testid="history-entry"]')[1].$('[data-testid="history-sql"]').click()
        await expect($('[data-testid="history-dialog"]')).not.toBeExisting()
        await expect(activeTopTab()).toHaveText('New query')
        await expectContent(queryTab().$('.cm-content'), 'SELECT 1 AS apples')
        await expectContent(dirtyLabel(), 'Not run')

        dialog = await openGlobalHistory()
        const first = dialog.$$('[data-testid="history-entry"]')[0]
        await first.moveTo()
        await first.$('[data-testid="history-remove"]').click()
        await browser.waitUntil(async () => JSON.stringify(await historySql(dialog)) === JSON.stringify(['SELECT 1 AS apples']), { timeoutMsg: 'The entry was never removed' })

        await dialog.$('[data-testid="history-all-projects"]').click()
        await dialog.$('[data-testid="history-clear"]').click()
        await confirm('Clear history')
        await expect(dialog).toHaveText(expect.stringContaining('No queries have run yet.'))
    })
})
