import { $, browser, expect } from '@wdio/globals'

function chat() {
    return $('[data-testid="claude-panel"]')
}

async function openChat(): Promise<void> {
    await $('[data-testid="claude-toggle"]').click()
    await expect(chat()).toBeDisplayed()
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
        await browser.reloadSession()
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
        await expect(tool).toHaveText(expect.stringContaining('list_sources'))
        await expect(assistantMessages()[0]).toHaveText('Here are your sources.')
        await tool.$('summary').click()
        await expect(tool.$$('pre')[0]).toHaveText(expect.stringContaining('"databases"'))
        await expect(tool.$('.ph-check-circle')).toBeExisting()
    })

    it('stops a reply and continues the same conversation', async () => {
        await openChat()
        await ask('hang')
        await expect($('[data-testid="claude-stop"]')).toBeDisplayed()
        await $('[data-testid="claude-stop"]').click()
        await expect($('[data-testid="claude-running"]')).not.toBeExisting()
        await expect($('[data-testid="claude-error"]')).not.toBeExisting()

        await ask('again')
        await expect(assistantMessages()[0]).toHaveText('Echo (resumed fake-session): again')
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
        await expect($('[data-testid="claude-error"]')).toHaveText('Something broke.')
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

    it('starts a new chat', async () => {
        await openChat()
        await ask('first')
        await expect(assistantMessages()[0]).toHaveText('Echo: first')

        await chat().$('[data-testid="claude-new-chat"]').click()
        await expect(assistantMessages()).toBeElementsArrayOfSize(0)
        await ask('second')
        await expect(assistantMessages()[0]).toHaveText('Echo: second')
    })
})
