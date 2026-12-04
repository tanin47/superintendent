import { $, browser, expect } from '@wdio/globals'
import { Key } from 'webdriverio'
import { expectTable, importCsv, nameQuery, queryTab, restartApp } from '../pageobjects/workspace.ts'

const MOD = process.platform === 'darwin' ? Key.Command : Key.Ctrl

function editor() {
    return queryTab().$('.cm-content')
}

describe('Shortcuts', () => {
    afterEach(async () => {
        await restartApp()
    })

    it('runs and formats the query from the keyboard', async () => {
        await importCsv('normal.csv')
        await editor().click()
        await browser.keys('select firstname from normal order by firstname')

        await browser.keys([Key.Alt, Key.Enter])
        await expect(editor()).toHaveText('select\n  firstname\nfrom\n  normal\norder by\n  firstname')

        await browser.keys([MOD, Key.Enter])
        await nameQuery()
        await expectTable({ columns: ['firstname'], rows: [['Har'], ['Joy']] })
    })

    it('shows the shortcuts on the buttons', async () => {
        const [mod, alt, enter, join] = process.platform === 'darwin' ? ['⌘', '⌥', '↵', ''] : ['Ctrl', 'Alt', 'Enter', '+']
        await expect(queryTab().$('button=Run').parentElement()).toHaveAttribute('data-tip', `Run (${mod}${join}${enter})`)
        await expect(queryTab().$('button=Format').parentElement()).toHaveAttribute('data-tip', `Format (${alt}${join}${enter})`)
        await expect($('button=Import file').parentElement()).toHaveAttribute('data-tip', `Import CSV or Parquet (${mod}${join}P)`)
        await expect($('[data-testid="new-query"]').parentElement()).toHaveAttribute('data-tip', `New query (${mod}${join}T)`)
    })
})
