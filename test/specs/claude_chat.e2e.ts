import { $, browser, expect } from '@wdio/globals'
import fs from 'node:fs'
import { FAKE_CLAUDE } from '../paths.ts'
import { restartApp } from '../pageobjects/workspace.ts'

function chat() {
    return $('[data-testid="claude-panel"]')
}

async function openChat(): Promise<void> {
    await $('[data-testid="claude-toggle"]').click()
    await expect(chat()).toBeDisplayed()
    await expect(chat().$('[data-testid="claude-model-button"]')).toHaveText('Fake Opus')
}

async function ask(text: string): Promise<void> {
    await chat().$('[data-testid="claude-input"]').setValue(text)
    await browser.keys('Enter')
}

function assistantMessages() {
    return chat().$$('[data-testid="claude-assistant-message"]')
}

describe('Claude chat', () => {
    beforeEach(async () => {
        await restartApp()
    })

    it('opens the Claude panel and streams the reply', async () => {
        await openChat()
        await expect(chat().$('[data-testid="claude-input"]')).toBeFocused()

        await ask('hello there')
        await expect($('[data-testid="claude-user-message"]')).toHaveText('hello there')
        await expect(assistantMessages()[0]).toHaveText('Echo: hello there')
        await expect($('[data-testid="claude-running"]')).not.toBeExisting()
        await expect($('[data-testid="claude-input"]')).toHaveValue('')
    })

    it('lets Claude call the app\'s tools', async () => {
        await openChat()
        await ask('list sources')

        const tool = $('[data-testid="claude-tool-call"]')
        await expect(tool).toHaveText('List sources')
        await expect(assistantMessages()[0]).toHaveText('Here are your sources.')
        await tool.$('summary').click()
        await expect(tool.$$('pre')[0]).toHaveText(expect.stringContaining('"databases"'))
        await expect(tool.$('.ph-check-circle')).toBeExisting()
    })

    it('groups consecutive tool calls', async () => {
        await openChat()
        await ask('list twice')

        const group = $('[data-testid="claude-tool-group"]')
        await expect(assistantMessages()[0]).toHaveText('Here are your sources and tables.')
        const summary = group.$(':scope > summary')
        await expect(summary).toHaveText('Superintendent\n2 calls')
        await expect(summary.$('.ph-check-circle')).toBeExisting()
        await summary.click()
        const tools = group.$$('[data-testid="claude-tool-call"]')
        await expect(tools).toBeElementsArrayOfSize(2)
        await expect(tools[0].$('summary')).toHaveText('List sources')
        await expect(tools[1].$('summary')).toHaveText('List tables')
    })

    it('stops a reply and continues the same conversation', async () => {
        await openChat()
        await ask('hang')
        await expect(assistantMessages()[0]).toHaveText('Thinking')
        await expect($('[data-testid="claude-stop"]')).toBeDisplayed()
        await $('[data-testid="claude-stop"]').click()
        await expect($('[data-testid="claude-running"]')).not.toBeExisting()
        await expect($('[data-testid="claude-error"]')).not.toBeExisting()

        await ask('again')
        await expect(assistantMessages()[1]).toHaveText('Echo (resumed fake-session): again')
    })

    it('renders markdown and escapes raw HTML', async () => {
        await openChat()
        await ask('markdown')

        const message = assistantMessages()[0]
        await expect(message.$('strong')).toHaveText('Bold')
        await expect(message.$('code')).toHaveText('code')
        await expect(message.$$('table td')).toBeElementsArrayOfSize(2)
        await expect(message).toHaveText(expect.stringContaining('<img src=x'))
        await expect(message.$('img')).not.toBeExisting()
        expect(await browser.execute(() => document.body.dataset.injected ?? null)).toBeNull()
    })

    it('shows errors from Claude Code', async () => {
        await openChat()
        await ask('fail')
        await expect($('[data-testid="claude-error"] pre')).toHaveText('Something broke.')
    })

    it('asks to log in again when the login expired', async () => {
        await openChat()
        await ask('expired')
        const setup = chat().$('[data-testid="claude-setup"]')
        await expect(setup).toHaveText(expect.stringContaining('Log in to Claude Code again'))
        await expect(setup.$('[data-testid="claude-setup-login-error"]')).toHaveText('Failed to authenticate: oauth session expired and could not be refreshed')
        await setup.$('button=Log in').click()
        await expect(chat().$('[data-testid="claude-user-message"]')).toHaveText('expired')
        await ask('hello')
        await expect(assistantMessages()[0]).toHaveText('Echo (resumed fake-session): hello')
    })

    it('asks the user to install Claude Code themselves', async () => {
        const hidden = `${FAKE_CLAUDE}.hidden`
        try {
            await restartApp(() => fs.renameSync(FAKE_CLAUDE, hidden))
            await $('[data-testid="claude-toggle"]').click()
            const setup = chat().$('[data-testid="claude-setup"]')
            await expect(setup).toHaveText(expect.stringContaining("Claude Code isn't installed"))
            await expect(setup).toHaveText(expect.stringContaining('Install Claude Code yourself, then click Check again.'))
            await expect(setup.$('button*=Install')).not.toBeExisting()

            fs.renameSync(hidden, FAKE_CLAUDE)
            await setup.$('button=Check again').click()
            await expect(chat().$('[data-testid="claude-input"]')).toBeDisplayed()
        } finally {
            if (fs.existsSync(hidden)) fs.renameSync(hidden, FAKE_CLAUDE)
        }
    })

    it('logs out and back in', async () => {
        await openChat()
        await chat().$('[data-testid="claude-usage-button"]').click()
        await chat().$('[data-testid="claude-log-out"]').click()
        const setup = chat().$('[data-testid="claude-setup"]')
        await expect(setup).toHaveText(expect.stringContaining("Claude Code isn't logged in"))
        await setup.$('button=Log in').click()
        await expect(chat().$('[data-testid="claude-input"]')).toBeDisplayed()
    })

    it('keeps the conversation when the panel is closed and reopened', async () => {
        await openChat()
        await ask('first')
        await expect(assistantMessages()[0]).toHaveText('Echo: first')

        await chat().$('[data-testid="claude-close"]').click()
        await expect(chat()).not.toBeExisting()
        await expect($('main').$$('div[role="tab"]')).toBeElementsArrayOfSize(1)

        await openChat()
        await expect(assistantMessages()[0]).toHaveText('Echo: first')
        await ask('second')
        await expect(assistantMessages()[1]).toHaveText('Echo: second')
    })

    it('lists the models from Claude Code and sends the model, effort and fast mode', async () => {
        await openChat()
        const button = chat().$('[data-testid="claude-model-button"]')
        const menu = chat().$('[data-testid="claude-model-menu"]')
        const pick = async (testId: string, value: string): Promise<void> => {
            if (!(await menu.isExisting())) await button.click()
            await menu.$(`[data-testid="${testId}"][data-value="${value}"]`).click()
        }

        await expect(button).toHaveText('Fake Opus')
        await button.click()
        await expect(menu.$$('[data-testid="claude-model-option"]')).toBeElementsArrayOfSize(4)
        await expect(menu.$$('[data-testid="claude-model-option"]')[0]).toHaveText(expect.stringContaining('Default (Fake Opus)'))
        await browser.keys('Escape')
        await expect(menu).not.toBeExisting()

        await ask('model')
        await expect(assistantMessages()[0]).toHaveText('Model: default, effort: default, fast: off')

        await pick('claude-model-option', 'opus')
        await pick('claude-effort-option', 'xhigh')
        await menu.$('[data-testid="claude-fast-mode"]').click()
        await expect(button).toHaveText(/^Fake Opus\s+· XHigh$/)
        await expect(button.$('[data-testid="claude-fast-mode-indicator"]')).toBeDisplayed()
        await ask('model')
        await expect(assistantMessages()[1]).toHaveText('Model: opus, effort: xhigh, fast: on')

        await pick('claude-model-option', 'sonnet')
        await expect(menu.$('[data-testid="claude-fast-mode"]')).not.toBeExisting()
        await expect(button).toHaveText('Fake Sonnet')
        await ask('model')
        await expect(assistantMessages()[2]).toHaveText('Model: sonnet, effort: default, fast: off')

        await pick('claude-model-option', 'fake-haiku-old')
        await expect(menu.$('[data-testid="claude-effort-option"]')).not.toBeExisting()
    })

    it('shows the usage limits from Claude Code', async () => {
        await openChat()
        const ring = chat().$('[data-testid="claude-usage-ring"]')
        await expect(ring).toHaveAttribute('data-value', '18')
        await expect(chat().$('[data-testid="claude-usage-button"]')).not.toHaveElementClass('text-warning')
        await chat().$('[data-testid="claude-usage-button"]').click()
        const usage = chat().$('[data-testid="claude-usage"]')
        await expect(usage).toHaveText(expect.stringContaining('Pro plan'))
        await expect(usage.$('[data-testid="claude-usage-account"]')).toHaveText(expect.stringContaining('fake@example.com'))
        await expect(usage.$('[data-testid="claude-usage-account"]')).toHaveText(expect.stringContaining('Fake Organization'))
        const limits = usage.$$('[data-testid="claude-usage-limit"]')
        await expect(limits).toBeElementsArrayOfSize(2)
        await expect(limits[0]).toHaveText(expect.stringContaining('Current session'))
        await expect(limits[0]).toHaveText(expect.stringContaining('18% used'))
        await expect(limits[1]).toHaveText(expect.stringContaining('Current week (all models)'))
        await expect(limits[1].$('progress.progress-warning')).toBeExisting()

        await browser.keys('Escape')
        await expect(usage).not.toBeExisting()
    })
})
