import { $, browser, expect } from '@wdio/globals'

function chat() {
    return $('main').$('div:not(.hidden) > [data-testid="claude-tab"]')
}

async function openChat(): Promise<void> {
    await $('[data-testid="new-tab"]').click()
    await $('[data-testid="new-claude-chat"]').click()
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

    it('opens a Claude chat from the + menu and streams the reply', async () => {
        await openChat()
        await expect($('main').$('div[role="tab"].tab-active')).toHaveText('Claude')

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

    it('shows errors from Claude Code', async () => {
        await openChat()
        await ask('fail')
        await expect($('[data-testid="claude-error"]')).toHaveText('Something broke.')
    })

    it('keeps separate conversations in separate tabs', async () => {
        await openChat()
        await ask('first')
        await expect(assistantMessages()[0]).toHaveText('Echo: first')

        await openChat()
        await expect($('main').$$('div[role="tab"]')).toBeElementsArrayOfSize(3)
        await ask('second')
        await expect(assistantMessages()).toBeElementsArrayOfSize(1)
        await expect(assistantMessages()[0]).toHaveText('Echo: second')

        await $('main').$$('div[role="tab"]')[1].click()
        await expect(assistantMessages()[0]).toHaveText('Echo: first')
    })
})
