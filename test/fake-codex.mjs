#!/usr/bin/env node
import readline from 'node:readline'

const args = process.argv.slice(2)

if (args[0] === '--version') {
    console.log('codex-cli 9.9.9')
    process.exit(0)
}

if (args[0] === 'login' && args.length === 1) {
    console.log('Successfully logged in')
    process.exit(0)
}

if (args[0] === 'login' && args[1] === 'status') {
    console.log('Logged in using ChatGPT')
    process.exit(0)
}

const config = Object.fromEntries(
    args.flatMap((arg, index) => (args[index - 1] === '-c' ? [arg.split(/=(.*)/s).slice(0, 2)] : [])),
)
const mcpUrl = config['mcp_servers.superintendent.url'] ? JSON.parse(config['mcp_servers.superintendent.url']) : null
const mcpAuthorization = config['mcp_servers.superintendent.http_headers']?.match(/Authorization="([^"]*)"/)?.[1] ?? null

const MODELS = [
    { id: 'fake-sol', model: 'fake-sol', displayName: 'Fake Sol', description: 'Fast, go-to model', hidden: false, isDefault: true, defaultReasoningEffort: 'medium', supportedReasoningEfforts: ['low', 'medium', 'high', 'ultra'].map((reasoningEffort) => ({ reasoningEffort, description: '' })), serviceTiers: [{ id: 'priority', name: 'Fast', description: '2x speed' }] },
    { id: 'fake-luna', model: 'fake-luna', displayName: 'Fake Luna', description: 'Fast and affordable', hidden: false, isDefault: false, defaultReasoningEffort: 'low', supportedReasoningEfforts: ['low', 'medium'].map((reasoningEffort) => ({ reasoningEffort, description: '' })), serviceTiers: [] },
    { id: 'fake-hidden', model: 'fake-hidden', displayName: 'Fake Hidden', description: '', hidden: true, isDefault: false, defaultReasoningEffort: 'low', supportedReasoningEfforts: [], serviceTiers: [] },
]

const now = Math.floor(Date.now() / 1000)
const RATE_LIMITS = {
    limitId: 'codex',
    primary: { usedPercent: 40, windowDurationMins: 300, resetsAt: now + 3 * 3600 },
    secondary: { usedPercent: 85, windowDurationMins: 10080, resetsAt: now + 2 * 86400 },
    planType: 'plus',
}

const threadId = 'fake-thread'
let turns = 0
let hanging = null

function write(message) {
    process.stdout.write(`${JSON.stringify(message)}\n`)
}

function notify(method, params) {
    write({ method, params: { threadId, ...params } })
}

function streamText(turnId, text) {
    const id = `msg-${turnId}`
    notify('item/started', { turnId, item: { type: 'agentMessage', id, text: '' } })
    const middle = Math.floor(text.length / 2)
    for (const delta of [text.slice(0, middle), text.slice(middle)]) notify('item/agentMessage/delta', { turnId, itemId: id, delta })
    notify('item/completed', { turnId, item: { type: 'agentMessage', id, text } })
}

function complete(turnId, status = 'completed', error = null) {
    notify('turn/completed', { turn: { id: turnId, items: [], status, error } })
}

async function callTool(name) {
    const response = await fetch(mcpUrl, {
        method: 'POST',
        headers: { Authorization: mcpAuthorization, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} } }),
    })
    if (!response.ok) return { error: { message: `HTTP ${response.status}` } }
    const { result } = await response.json()
    return result.isError ? { error: { message: JSON.stringify(result.content) } } : { result: { content: result.content } }
}

async function runTurn(turnId, params) {
    const text = params.input[0].text
    if (text === 'hang') {
        hanging = turnId
        return
    }
    if (text === 'fail') {
        notify('error', { turnId, willRetry: false, error: { message: 'Something broke.' } })
        complete(turnId, 'failed', { message: 'Something broke.' })
        return
    }
    if (text === 'expired') {
        const error = { message: 'Your access token could not be refreshed.', codexErrorInfo: 'unauthorized' }
        notify('error', { turnId, willRetry: false, error })
        complete(turnId, 'failed', error)
        return
    }
    if (text === 'list sources') {
        const item = { type: 'mcpToolCall', id: 'tool-1', server: 'superintendent', tool: 'list_sources', arguments: {}, status: 'inProgress', result: null, error: null }
        notify('item/started', { turnId, item })
        const outcome = await callTool('list_sources')
        notify('item/completed', { turnId, item: { ...item, status: outcome.error ? 'failed' : 'completed', result: outcome.result ?? null, error: outcome.error ?? null } })
        streamText(turnId, 'Here are your sources.')
    } else if (text === 'model') {
        streamText(turnId, `Model: ${params.model}, effort: ${params.effort}, fast: ${params.serviceTierForTurn === 'priority' ? 'on' : 'off'}`)
    } else {
        streamText(turnId, `Echo (turn ${turns}): ${text}`)
    }
    complete(turnId)
}

function handle(message) {
    const { id, method, params } = message
    if (id === undefined) return
    const reply = (result) => write({ id, result })
    if (method === 'initialize') reply({ userAgent: 'fake-codex' })
    else if (method === 'model/list') reply({ data: MODELS, nextCursor: null })
    else if (method === 'account/read') reply({ account: { type: 'chatgpt', email: 'fake@example.com', planType: 'plus', workspaceName: 'Fake Workspace' }, requiresOpenaiAuth: true })
    else if (method === 'account/rateLimits/read') reply({ rateLimits: RATE_LIMITS, rateLimitsByLimitId: { codex: RATE_LIMITS } })
    else if (method === 'thread/start') reply({ thread: { id: threadId }, model: params.model })
    else if (method === 'turn/start') {
        turns += 1
        const turnId = `turn-${turns}`
        reply({ turn: { id: turnId, items: [], status: 'inProgress', error: null } })
        notify('turn/started', { turn: { id: turnId, status: 'inProgress' } })
        void runTurn(turnId, params)
    } else if (method === 'turn/interrupt') {
        reply({})
        if (hanging === params.turnId) {
            hanging = null
            complete(params.turnId, 'interrupted')
        }
    } else write({ id, error: { code: -32601, message: `Unknown method ${method}` } })
}

readline.createInterface({ input: process.stdin }).on('line', (line) => handle(JSON.parse(line)))
