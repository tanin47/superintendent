import { $, $$, browser, expect } from '@wdio/globals'
import { Key } from 'webdriverio'
import { restartApp } from '../pageobjects/workspace.ts'

describe('Sidebar', () => {
    beforeEach(async () => {
        await restartApp()
    })

    it('hides and shows the sidebar at the same width', async () => {
        const sidebar = $('[data-testid="sidebar"]')
        await expect(sidebar).toBeDisplayed()
        await expect($('[data-testid="sidebar-show"]')).not.toBeExisting()
        const width = (await sidebar.getSize()).width

        await $('[data-testid="sidebar-hide"]').click()
        await expect(sidebar).not.toBeDisplayed()

        await $('[data-testid="sidebar-show"]').click()
        await expect(sidebar).toBeDisplayed()
        await expect($('[data-testid="sidebar-show"]')).not.toBeExisting()
        expect((await sidebar.getSize()).width).toBe(width)
    })

    it('shows the logo that opens the app menu on Windows and Linux', async () => {
        if (process.platform === 'darwin') {
            await expect($('[data-testid="app-menu"]')).not.toBeExisting()
            return
        }
        await expect($('[data-testid="sidebar"]').$('[data-testid="app-menu"]')).toBeDisplayed()
        await $('[data-testid="sidebar-hide"]').click()
        const shown = await $$('[data-testid="app-menu"]').filter((button) => button.isDisplayed())
        expect(shown.length).toBe(1)
    })

    it('sends feedback with an email and a message', async () => {
        await $('[data-testid="send-feedback"]').click()
        const dialog = $('[data-testid="report-dialog"]')
        await expect(dialog).toBeDisplayed()
        await expect(dialog.$('h3')).toHaveText('Send feedback')
        await expect(dialog.$('textarea.text-error')).not.toBeExisting()
        await dialog.$('[data-testid="report-email"]').setValue('someone@example.com')
        await dialog.$('button=Send').click()
        await expect(dialog.$('[data-testid="report-sent"]')).not.toBeExisting()
        await dialog.$('[data-testid="report-message"]').setValue('I love it')
        await dialog.$('button=Send').click()
        await expect(dialog.$('[data-testid="report-sent"]')).toHaveText(expect.stringContaining('Your feedback was sent.'))
        await dialog.$('button=Close').click()
        await expect(dialog).not.toBeExisting()
    })

    it('sends feedback without an email', async () => {
        await $('[data-testid="send-feedback"]').click()
        const dialog = $('[data-testid="report-dialog"]')
        await dialog.$('[data-testid="report-email"]').click()
        await browser.keys([process.platform === 'darwin' ? Key.Command : Key.Ctrl, 'a'])
        await browser.keys(Key.Backspace)
        await expect(dialog.$('[data-testid="report-email"]')).toHaveValue('')
        await dialog.$('[data-testid="report-message"]').setValue('Anonymous idea')
        await dialog.$('button=Send').click()
        await expect(dialog.$('[data-testid="report-sent"]')).toHaveText('Thanks! Your feedback was sent.')
        await dialog.$('button=Close').click()
        await expect(dialog).not.toBeExisting()
    })
})
