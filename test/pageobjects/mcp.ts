import { $, expect } from '@wdio/globals'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { mcpPort } from '../paths.ts'

export type ToolResult = { isError?: boolean; text: string }

export function url(): string {
    return `http://127.0.0.1:${mcpPort()}/mcp`
}

export async function openAgentsDialog(): Promise<void> {
    if (!(await $('[data-testid="claude-panel"]').isExisting())) await $('[data-testid="claude-toggle"]').click()
    await $('[data-testid="mcp-server"]').click()
    await expect($('dialog[open]').$('h3')).toHaveText('MCP server')
}

export async function closeDialog(): Promise<void> {
    await $('dialog[open]').$('button=Close').click()
    await expect($('dialog[open]')).not.toBeExisting()
}

export async function setEnabled(enabled: boolean): Promise<void> {
    await openAgentsDialog()
    const toggle = $('[data-testid="mcp-toggle"]')
    await expect(toggle).toBeEnabled()
    if ((await toggle.isSelected()) !== enabled) await toggle.click()
    if (enabled) await expect($('[data-testid="mcp-status"]')).toHaveText(`Listening on ${url()}`)
    else await expect($('[data-testid="mcp-status"]')).not.toBeExisting()
}

export async function readToken(): Promise<string> {
    const snippet = await $('[data-testid="mcp-snippet-Claude Code"]').getValue()
    return snippet.match(/Bearer ([\w-]+)/)![1]
}

export async function connect(token: string): Promise<Client> {
    const client = new Client({ name: 'e2e', version: '1.0.0' })
    await client.connect(new StreamableHTTPClientTransport(new URL(url()), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }))
    return client
}

export async function callTool(client: Client, name: string, args: Record<string, unknown> = {}): Promise<ToolResult> {
    const result = await client.callTool({ name, arguments: args })
    const [content] = result.content as { type: string; text: string }[]
    return { isError: result.isError === true, text: content.text }
}
