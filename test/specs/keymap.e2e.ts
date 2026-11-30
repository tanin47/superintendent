import { browser, expect } from '@wdio/globals'
import { Key } from 'webdriverio'
import { queryTab } from '../pageobjects/workspace.ts'

function keymapButton(label: string) {
    return queryTab().$(`button=${label}`)
}

function editor() {
    return queryTab().$('.cm-content')
}

describe('Editor keymap', () => {
    it('cycles through Normal, Vim and Emacs and remembers the choice', async () => {
        await expect(keymapButton('Normal')).not.toHaveElementClass('btn-active')
        await editor().click()
        await browser.keys('i')
        await expect(editor()).toHaveText('i')
        await browser.keys([Key.Backspace])

        await keymapButton('Normal').click()
        await expect(keymapButton('Vim')).toHaveElementClass('btn-active')
        await editor().click()
        await expect(queryTab().$('.cm-vim-panel')).not.toBeExisting()
        await browser.keys(['i', ...'SELECT 1'.split(''), Key.Escape])
        await expect(editor()).toHaveText('SELECT 1')
        await browser.keys(['d', 'd'])
        await expect(editor()).toHaveText('')

        await browser.reloadSession()
        await expect(keymapButton('Vim')).toHaveElementClass('btn-active')
        await editor().click()
        await browser.keys(['i', 'x', Key.Escape])
        await expect(editor()).toHaveText('x')
        await browser.keys(['d', 'd'])

        await keymapButton('Vim').click()
        await expect(keymapButton('Emacs')).toHaveElementClass('btn-active')
        await editor().click()
        await browser.keys('SELECT 1'.split(''))
        await browser.keys([Key.Control, 'a'])
        await browser.keys([Key.Control, 'k'])
        await expect(editor()).toHaveText('')
        await browser.keys([Key.Control, 'y'])
        await browser.keys([Key.Control, 'y'])
        await expect(editor()).toHaveText('SELECT 1SELECT 1')

        await browser.reloadSession()
        await expect(keymapButton('Emacs')).toHaveElementClass('btn-active')
        await expect(queryTab().$('.cm-emacsMode')).toBeExisting()

        await keymapButton('Emacs').click()
        await expect(keymapButton('Normal')).not.toHaveElementClass('btn-active')
        await expect(queryTab().$('.cm-emacsMode')).not.toBeExisting()
        await editor().click()
        await browser.keys('i')
        await expect(editor()).toHaveText('i')
    })
})
