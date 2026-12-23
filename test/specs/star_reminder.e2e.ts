import { $, browser, expect } from '@wdio/globals'
import fs from 'node:fs'
import path from 'node:path'
import { machineFile } from '../paths.ts'
import { restartApp, restartFresh } from '../pageobjects/workspace.ts'

async function restartAfterDays(days: number): Promise<void> {
    await restartApp(() => {
        fs.mkdirSync(path.dirname(machineFile()), { recursive: true })
        fs.writeFileSync(machineFile(), JSON.stringify({ version: 1, usage: { days, lastDay: '2000-01-01' } }))
    })
    await expect($('[data-testid="sidebar"]')).toBeDisplayed()
}

function machineSettings(): { usage?: { days: number }, starReminderDismissed?: boolean } {
    return JSON.parse(fs.readFileSync(machineFile(), 'utf8'))
}

describe('Star reminder', () => {
    afterEach(async () => {
        await restartFresh()
    })

    it('waits until the app has been used on a few days', async () => {
        await restartAfterDays(1)
        await browser.waitUntil(() => machineSettings().usage?.days === 2, { timeoutMsg: 'The usage day was never counted' })
        await expect($('[data-testid="star-reminder"]')).not.toBeDisplayed()
    })

    it('asks for a GitHub star and stays dismissed', async () => {
        await restartAfterDays(2)
        const reminder = $('[data-testid="star-reminder"]')
        await expect(reminder).toBeDisplayed()
        await expect(reminder).toHaveText(expect.stringContaining('Support us by starring our GitHub repo'))
        await expect(reminder.$('[data-testid="star-reminder-star"]')).toHaveAttribute('href', 'https://github.com/tanin47/superintendent')

        await reminder.$('[data-testid="star-reminder-dismiss"]').click()
        await expect(reminder).not.toBeDisplayed()
        await browser.waitUntil(() => machineSettings().starReminderDismissed === true, { timeoutMsg: 'The dismissal was never saved' })

        await restartApp()
        await expect($('[data-testid="sidebar"]')).toBeDisplayed()
        await browser.pause(1000)
        await expect($('[data-testid="star-reminder"]')).not.toBeDisplayed()
    })
})
