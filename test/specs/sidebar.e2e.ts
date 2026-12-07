import { $, $$, browser, expect } from '@wdio/globals'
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

    it('opens the app menu with the version from the logo on Windows and Linux', async () => {
        if (process.platform === 'darwin') {
            await expect($('[data-testid="app-menu"]')).not.toBeExisting()
            return
        }
        const help = await browser.electron.execute((electron) => {
            const menu = electron.Menu.getApplicationMenu()!
            const calls: unknown[] = []
            Object.assign(globalThis, { appMenuPopups: calls })
            menu.popup = (options) => void calls.push(options?.x)
            return menu.items.find((item) => item.role === 'help')?.submenu?.items.map((item) => item.label)
        })
        expect(help?.[0]).toBe('About Superintendent')

        await $('[data-testid="app-menu"]').click()
        await $('[data-testid="sidebar-hide"]').click()
        await expect($$('[data-testid="app-menu"]')).toBeElementsArrayOfSize(1)
        await $('[data-testid="app-menu"]').click()
        const popups = await browser.electron.execute(() => (globalThis as unknown as { appMenuPopups: unknown[] }).appMenuPopups.length)
        expect(popups).toBe(2)
    })
})
