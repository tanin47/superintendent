#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'

const args = process.argv.slice(2)
const loggedOutFile = path.resolve(import.meta.dirname, '../.wdio/user-data', process.env.WDIO_WORKER_ID ?? 'default', 'profile', 'fake-claude-logged-out')

if (args[0] === '--version') {
    console.log('9.9.9 (Claude Code)')
    process.exit(0)
}

if (args[0] === 'auth' && args[1] === 'status') {
    const loggedIn = !fs.existsSync(loggedOutFile)
    console.log(JSON.stringify(loggedIn ? { loggedIn, authMethod: 'claude.ai', email: 'fake@example.com', orgName: 'Fake Organization' } : { loggedIn }))
    process.exit(loggedIn ? 0 : 1)
}

if (args[0] === 'auth' && args[1] === 'login') {
    fs.rmSync(loggedOutFile, { force: true })
    console.log('Login successful.')
    process.exit(0)
}

if (args[0] === 'auth' && args[1] === 'logout') {
    fs.mkdirSync(path.dirname(loggedOutFile), { recursive: true })
    fs.writeFileSync(loggedOutFile, '')
    console.log('Successfully logged out from your Anthropic account.')
    process.exit(0)
}

function option(name) {
    const index = args.indexOf(name)
    return index === -1 ? null : args[index + 1]
}

const MODELS = [
    { value: 'default', resolvedModel: 'fake-opus', displayName: 'Default (recommended)', description: 'Fake Opus · Best for everyday tasks', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'], supportsFastMode: true },
    { value: 'opus', resolvedModel: 'fake-opus', displayName: 'Fake Opus', description: 'Best for everyday tasks', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'], supportsFastMode: true },
    { value: 'sonnet', resolvedModel: 'fake-sonnet', displayName: 'Fake Sonnet', description: 'Efficient', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high'] },
    { value: 'fake-haiku-old', resolvedModel: 'fake-haiku-old', displayName: 'Fake Haiku Old with a very long display name that will not fit', description: 'Fastest for quick answers, with a long description that should be truncated in the menu' },
]

const USAGE = {
    subscription_type: 'pro',
    rate_limits_available: true,
    rate_limits: {
        limits: [
            { kind: 'session', group: 'session', percent: 18, severity: 'normal', resets_at: new Date(Date.now() + 3 * 3600 * 1000).toISOString(), scope: null },
            { kind: 'weekly_all', group: 'weekly', percent: 92, severity: 'warning', resets_at: new Date(Date.now() + 2 * 86400 * 1000).toISOString(), scope: null },
        ],
        extra_usage: { is_enabled: false },
        spend: { used: { amount_minor: 0, currency: 'USD', exponent: 2 }, percent: 0 },
    },
}

const resumed = option('--resume')
const sessionId = resumed ?? 'fake-session'
const mcp = option('--mcp-config') ? JSON.parse(option('--mcp-config')).mcpServers.superintendent : null

function emit(data) {
    process.stdout.write(`${JSON.stringify({ ...data, session_id: sessionId, parent_tool_use_id: null })}\n`)
}

function streamText(text) {
    emit({ type: 'stream_event', event: { type: 'message_start' } })
    emit({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } })
    const middle = Math.floor(text.length / 2)
    for (const part of [text.slice(0, middle), text.slice(middle)]) {
        emit({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: part } } })
    }
    emit({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text }] } })
}

async function callTool(name) {
    const response = await fetch(mcp.url, {
        method: 'POST',
        headers: { ...mcp.headers, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} } }),
    })
    if (!response.ok) return { is_error: true, content: `HTTP ${response.status}` }
    const { result } = await response.json()
    return { is_error: result.isError === true, content: result.content }
}

async function reply(text) {
    if (text === 'hang') {
        emit({ type: 'stream_event', event: { type: 'message_start' } })
        emit({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } })
        emit({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Thinking' } } })
        return
    }
    if (text === 'fail') {
        emit({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'Something broke.' })
        return
    }
    if (text === 'expired') {
        emit({ type: 'result', subtype: 'success', is_error: true, result: 'Failed to authenticate: oauth session expired and could not be refreshed' })
        return
    }
    if (text === 'list sources') {
        emit({ type: 'stream_event', event: { type: 'message_start' } })
        emit({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tool-1', name: 'mcp__superintendent__list_sources', input: {} } } })
        emit({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tool-1', name: 'mcp__superintendent__list_sources', input: {} }] } })
        const result = await callTool('list_sources')
        emit({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool-1', ...result }] } })
        streamText('Here are your sources.')
    } else if (text === 'list twice') {
        emit({ type: 'stream_event', event: { type: 'message_start' } })
        const tools = [['tool-1', 'list_sources'], ['tool-2', 'list_tables']]
        emit({ type: 'assistant', message: { role: 'assistant', content: tools.map(([id, name]) => ({ type: 'tool_use', id, name: `mcp__superintendent__${name}`, input: {} })) } })
        for (const [id, name] of tools) {
            const result = await callTool(name)
            emit({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, ...result }] } })
        }
        streamText('Here are your sources and tables.')
    } else if (text === 'model') {
        const fast = JSON.parse(option('--settings') ?? '{}').fastMode === true
        streamText(`Model: ${option('--model') ?? 'default'}, effort: ${option('--effort') ?? 'default'}, fast: ${fast ? 'on' : 'off'}`)
    } else if (text === 'markdown') {
        streamText('**Bold** and `code`\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n<img src=x onerror="document.body.dataset.injected=1">')
    } else {
        streamText(resumed ? `Echo (resumed ${resumed}): ${text}` : `Echo: ${text}`)
    }
    emit({ type: 'result', subtype: 'success', is_error: false, result: '' })
}

emit({ type: 'system', subtype: 'init' })

readline.createInterface({ input: process.stdin }).on('line', (line) => {
    const message = JSON.parse(line)
    if (message.type === 'control_request') {
        const response = message.request.subtype === 'get_usage' ? USAGE : { models: MODELS }
        process.stdout.write(`${JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response } })}\n`)
        return
    }
    void reply(message.message.content)
})
