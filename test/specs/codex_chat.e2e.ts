import { $, $$, browser, expect } from '@wdio/globals'
import { restartApp } from '../pageobjects/workspace.ts'

function chat() {
    return $('[data-testid="claude-panel"]')
}

async function openCodex(): Promise<void> {
    await $('[data-testid="claude-toggle"]').click()
    await expect(chat()).toBeDisplayed()
    await chat().$('[data-testid="claude-agent-select"]').selectByVisibleText('Codex CLI')
    await expect(chat().$('[data-testid="claude-model-button"]')).toHaveText('Fake Sol')
}

async function ask(text: string): Promise<void> {
    await chat().$('[data-testid="claude-input"]').setValue(text)
    await browser.keys('Enter')
}

function assistantMessages() {
    return chat().$$('[data-testid="claude-assistant-message"]')
}

describe('Codex chat', () => {
    beforeEach(async () => {
        await restartApp()
    })

    it('streams the reply and keeps the conversation going', async () => {
        await openCodex()
        await expect(chat().$('[data-testid="claude-input"]')).toHaveAttribute('placeholder', 'Ask Codex…')

        await ask('hello there')
        await expect($('[data-testid="claude-user-message"]')).toHaveText('hello there')
        await expect(assistantMessages()[0]).toHaveText('Echo (turn 1): hello there')
        await expect($('[data-testid="claude-running"]')).not.toBeExisting()

        await ask('again')
        await expect(assistantMessages()[1]).toHaveText('Echo (turn 2): again')
    })

    it('lets Codex call the app\'s tools', async () => {
        await openCodex()
        await ask('list sources')

        const tool = $('[data-testid="claude-tool-call"]')
        await expect(tool).toHaveText('List sources')
        await expect(assistantMessages()[0]).toHaveText('Here are your sources.')
        await tool.$('summary').click()
        await expect(tool.$('pre')).toHaveText(expect.stringContaining('"databases"'))
        await expect(tool.$('.ph-check-circle')).toBeExisting()
    })

    it('stops a reply and continues the same conversation', async () => {
        await openCodex()
        await ask('hang')
        await expect($('[data-testid="claude-stop"]')).toBeDisplayed()
        await $('[data-testid="claude-stop"]').click()
        await expect($('[data-testid="claude-running"]')).not.toBeExisting()
        await expect($('[data-testid="claude-error"]')).not.toBeExisting()

        await ask('again')
        await expect(assistantMessages()[0]).toHaveText('Echo (turn 2): again')
    })

    it('shows errors from Codex', async () => {
        await openCodex()
        await ask('fail')
        await expect($('[data-testid="claude-error"] pre')).toHaveText('Something broke.')
        await expect($$('[data-testid="claude-error"]')).toBeElementsArrayOfSize(1)
    })

    it('asks to log in again when Codex is unauthorized', async () => {
        await openCodex()
        await ask('expired')
        const setup = chat().$('[data-testid="claude-setup"]')
        await expect(setup).toHaveText(expect.stringContaining('Log in to Codex CLI again'))
        await expect(setup.$('[data-testid="claude-setup-login-error"]')).toHaveText('Your access token could not be refreshed.')
        await setup.$('button=Log in').click()
        await ask('hello')
        await expect(assistantMessages()[0]).toHaveText(expect.stringContaining('hello'))
    })

    it('lists the models from Codex and sends the model, effort and fast mode', async () => {
        await openCodex()
        const button = chat().$('[data-testid="claude-model-button"]')
        const menu = chat().$('[data-testid="claude-model-menu"]')
        const pick = async (testId: string, value: string): Promise<void> => {
            if (!(await menu.isExisting())) await button.click()
            await menu.$(`[data-testid="${testId}"][data-value="${value}"]`).click()
        }

        await button.click()
        await expect(menu.$$('[data-testid="claude-model-option"]')).toBeElementsArrayOfSize(2)
        await browser.keys('Escape')

        await ask('model')
        await expect(assistantMessages()[0]).toHaveText('Model: fake-sol, effort: medium, fast: off')

        await pick('claude-effort-option', 'ultra')
        await menu.$('[data-testid="claude-fast-mode"]').click()
        await expect(button).toHaveText(/^Fake Sol\s+· Ultra$/)
        await ask('model')
        await expect(assistantMessages()[1]).toHaveText('Model: fake-sol, effort: ultra, fast: on')

        await pick('claude-model-option', 'fake-luna')
        await expect(menu.$('[data-testid="claude-fast-mode"]')).not.toBeExisting()
        await expect(button).toHaveText('Fake Luna')
        await ask('model')
        await expect(assistantMessages()[2]).toHaveText('Model: fake-luna, effort: low, fast: off')
    })

    it('shows the usage limits from Codex', async () => {
        await openCodex()
        await expect(chat().$('[data-testid="claude-usage-ring"]')).toHaveAttribute('data-value', '40')
        await chat().$('[data-testid="claude-usage-button"]').click()
        const usage = chat().$('[data-testid="claude-usage"]')
        await expect(usage).toHaveText(expect.stringContaining('Plus plan'))
        await expect(usage.$('[data-testid="claude-usage-account"]')).toHaveText(expect.stringContaining('fake@example.com'))
        await expect(usage.$('[data-testid="claude-usage-account"]')).toHaveText(expect.stringContaining('Fake Workspace'))
        const limits = usage.$$('[data-testid="claude-usage-limit"]')
        await expect(limits).toBeElementsArrayOfSize(2)
        await expect(limits[0]).toHaveText(expect.stringContaining('5-hour limit'))
        await expect(limits[0]).toHaveText(expect.stringContaining('40% used'))
        await expect(limits[1]).toHaveText(expect.stringContaining('Weekly limit'))
        await expect(limits[1].$('progress.progress-warning')).toBeExisting()
    })

    it('keeps a separate conversation for each agent', async () => {
        await openCodex()
        await ask('to codex')
        await expect(assistantMessages()[0]).toHaveText('Echo (turn 1): to codex')

        await chat().$('[data-testid="claude-agent-select"]').selectByVisibleText('Claude Code')
        await expect(chat().$('[data-testid="claude-model-button"]')).toHaveText('Fake Opus')
        await expect(assistantMessages()).toBeElementsArrayOfSize(0)
        await ask('to claude')
        await expect(assistantMessages()[0]).toHaveText('Echo: to claude')

        await chat().$('[data-testid="claude-agent-select"]').selectByVisibleText('Codex CLI')
        await expect(assistantMessages()[0]).toHaveText('Echo (turn 1): to codex')
    })
})
