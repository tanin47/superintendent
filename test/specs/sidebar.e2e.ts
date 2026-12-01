import { $, expect } from '@wdio/globals'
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
})
