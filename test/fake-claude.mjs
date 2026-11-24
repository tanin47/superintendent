#!/usr/bin/env node
import readline from 'node:readline'

const args = process.argv.slice(2)

if (args[0] === '--version') {
    console.log('9.9.9 (Claude Code)')
    process.exit(0)
}

if (args[0] === 'auth' && args[1] === 'status') {
    console.log(JSON.stringify({ loggedIn: true }))
    process.exit(0)
}

function option(name) {
    const index = args.indexOf(name)
    return index === -1 ? null : args[index + 1]
}

const resumed = option('--resume')
const sessionId = resumed ?? 'fake-session'
const mcp = JSON.parse(option('--mcp-config')).mcpServers.superintendent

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
    if (text === 'hang') return
    if (text === 'fail') {
        emit({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'Something broke.' })
        return
    }
    if (text === 'list sources') {
        emit({ type: 'stream_event', event: { type: 'message_start' } })
        emit({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'tool-1', name: 'mcp__superintendent__list_sources', input: {} } } })
        emit({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tool-1', name: 'mcp__superintendent__list_sources', input: {} }] } })
        const result = await callTool('list_sources')
        emit({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool-1', ...result }] } })
        streamText('Here are your sources.')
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
    void reply(message.message.content)
})
