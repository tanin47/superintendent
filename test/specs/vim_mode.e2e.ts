import { browser, expect } from '@wdio/globals'
import { Key } from 'webdriverio'
import { queryTab } from '../pageobjects/workspace.ts'

function vimButton() {
    return queryTab().$('button=Vim')
}

function editor() {
    return queryTab().$('.cm-content')
}

describe('Vim mode', () => {
    it('edits with Vim keys and remembers the preference', async () => {
        await editor().click()
        await browser.keys('i')
        await expect(editor()).toHaveText('i')
        await browser.keys([Key.Backspace])

        await vimButton().click()
        await expect(vimButton()).toHaveElementClass('btn-active')
        await editor().click()
        await expect(queryTab().$('.cm-vim-panel')).not.toBeExisting()
        await browser.keys(['i', ...'SELECT 1'.split(''), Key.Escape])
        await expect(editor()).toHaveText('SELECT 1')
        await browser.keys(['d', 'd'])
        await expect(editor()).toHaveText('')

        await browser.reloadSession()
        await expect(vimButton()).toHaveElementClass('btn-active')
        await editor().click()
        await browser.keys(['i', 'x', Key.Escape])
        await expect(editor()).toHaveText('x')

        await vimButton().click()
        await expect(vimButton()).not.toHaveElementClass('btn-active')
        await editor().click()
        await browser.keys([Key.End, 'i'])
        await expect(editor()).toHaveText('xi')
    })
})
