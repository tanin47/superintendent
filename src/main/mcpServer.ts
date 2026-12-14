import {app, ipcMain, safeStorage, type WebContents} from 'electron';
import {handle, reportError} from './errorReporting';
import {markReported} from '../common/reportedErrors';
import {randomBytes, timingSafeEqual} from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as path from 'node:path';
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {CallToolRequestSchema, ListToolsRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {MCP_DEFAULT_PORT, MCP_TOOLS, MCP_WINDOW_TOOLS, type McpStatus} from '../common/mcp';
import {redactSecrets} from '../common/redact';
import {allSecretValues} from './machineStore';
import {allWindows, bringToFront, lastFocusedWindow, windowById, windowFor} from './windows';

type Settings = {enabled: boolean, token: string};

type PendingCall = {resolve: (value: unknown) => void, reject: (reason: Error) => void, target: WebContents};

let settings: Settings | null = null;
const chatTokens = new Map<string, WebContents>();
let httpServer: http.Server | null = null;
let lastError: string | null = null;
const receivers = new Set<WebContents>();
let nextCallId = 0;
const pendingCalls = new Map<number, PendingCall>();

function settingsFile(): string {
  // End-to-end tests run in parallel, so each worker passes its own file.
  const e2eFile = app.commandLine.getSwitchValue('e2e-mcp-file');
  return e2eFile || path.join(app.getPath('userData'), 'mcp.json');
}

function port(): number {
  const e2ePort = app.commandLine.getSwitchValue('e2e-mcp-port');
  return e2ePort ? Number(e2ePort) : MCP_DEFAULT_PORT;
}

function url(): string {
  return `http://127.0.0.1:${port()}/mcp`;
}

async function loadSettings(): Promise<Settings> {
  if (settings) return settings;
  try {
    const content = JSON.parse(await fs.readFile(settingsFile(), 'utf8'));
    if (typeof content.token === 'string' && content.token !== '') {
      settings = {enabled: content.enabled === true, token: content.token};
      return settings;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') reportError('Failed to read the MCP settings', error);
  }
  settings = {enabled: false, token: randomBytes(32).toString('base64url')};
  await saveSettings(settings);
  return settings;
}

async function saveSettings(next: Settings): Promise<void> {
  const target = settingsFile();
  const temp = `${target}.tmp`;
  await fs.mkdir(path.dirname(target), {recursive: true});
  await fs.writeFile(temp, JSON.stringify({version: 1, ...next}, null, 2), {mode: 0o600});
  await fs.rename(temp, target);
}

// Agents can read files on this computer, so saved credentials must not sit on disk in plaintext while MCP is on.
// Linux without a keyring falls back to basic_text, which is allowed because the user chose not to run one.
async function requireEncryption(): Promise<void> {
  const available = await safeStorage.isAsyncEncryptionAvailable();
  if (!available) throw new Error('The MCP server needs the system keychain to keep database passwords encrypted, and it isn\'t available.');
}

function rejectRequest(res: http.ServerResponse, status: number, message: string): void {
  res.writeHead(status, {'Content-Type': 'text/plain'}).end(message);
}

function matchesToken(header: string | undefined, token: string): boolean {
  const expected = Buffer.from(`Bearer ${token}`);
  const actual = Buffer.from(header ?? '');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

// A chat token only reaches the window its chat belongs to. The external token reaches every window.
function authorize(header: string | undefined): {window: WebContents | null} | null {
  if (settings?.enabled && matchesToken(header, settings.token)) return {window: null};
  for (const [token, window] of chatTokens) {
    if (matchesToken(header, token)) return {window};
  }
  return null;
}

async function scrub(message: string): Promise<string> {
  let scrubbed = message;
  for (const secret of await allSecretValues()) scrubbed = scrubbed.replaceAll(secret, '••••');
  return scrubbed;
}

function targetWindow(id: unknown): WebContents {
  if (id !== undefined && id !== null) {
    if (typeof id !== 'number') throw new Error('window must be an integer.');
    const entry = windowById(id);
    if (!entry) throw new Error(`There's no open window with id ${id}. Call list_windows to see the windows.`);
    return entry.webContents;
  }
  const entry = lastFocusedWindow();
  if (!entry) throw new Error('Superintendent has no open window.');
  return entry.webContents;
}

function callRenderer(target: WebContents, tool: string, args: Record<string, unknown>): Promise<unknown> {
  if (target.isDestroyed()) return Promise.reject(new Error('The window was closed.'));
  if (!receivers.has(target)) return Promise.reject(new Error('The window is still loading. Try again in a moment.'));
  const id = nextCallId++;
  return new Promise((resolve, reject) => {
    pendingCalls.set(id, {resolve, reject, target});
    target.send('mcp-call', id, tool, args);
  });
}

function showWindow(target: WebContents): unknown {
  const entry = windowFor(target);
  if (!entry) throw new Error('The window was closed.');
  bringToFront(entry);
  if (process.platform === 'darwin') app.focus({steal: true});
  return {shown: true};
}

function listWindows(): unknown {
  const focused = lastFocusedWindow();
  return allWindows().map((entry) => ({
    id: entry.window.id,
    project: entry.projectPath === null ? 'Untitled' : path.basename(entry.projectPath),
    path: entry.projectPath,
    unsaved: entry.dirty,
    last_used: entry === focused,
  }));
}

function rejectPendingCalls(reason: string, target: WebContents | null = null): void {
  for (const [id, pending] of pendingCalls) {
    if (target !== null && pending.target !== target) continue;
    pending.reject(new Error(reason));
    pendingCalls.delete(id);
  }
}

async function callTool(chatWindow: WebContents | null, tool: string, args: Record<string, unknown>): Promise<unknown> {
  if (chatWindow === null && tool === 'list_windows') return listWindows();
  const {window: windowId, ...toolArgs} = args;
  const target = chatWindow ?? targetWindow(windowId);
  return tool === 'show_window' ? showWindow(target) : callRenderer(target, tool, toolArgs);
}

function createMcpServer(chatWindow: WebContents | null): Server {
  const server = new Server({name: 'superintendent', version: app.getVersion()}, {capabilities: {tools: {}}});
  server.setRequestHandler(ListToolsRequestSchema, () => ({tools: chatWindow === null ? MCP_WINDOW_TOOLS : MCP_TOOLS}));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const args = request.params.arguments ?? {};
    console.log(`MCP tool:${request.params.name}`, redactSecrets(args));
    try {
      const result = await callTool(chatWindow, request.params.name, args);
      return {content: [{type: 'text', text: JSON.stringify(redactSecrets(result), null, 2)}]};
    } catch (error) {
      reportError('Failed to run an MCP tool', error);
      const message = await scrub(error instanceof Error ? error.message : String(error));
      return {isError: true, content: [{type: 'text', text: message}]};
    }
  });
  return server;
}

async function handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  // A web page can't set the Authorization header, but a strict Host check and no Origin also stop DNS rebinding.
  const allowedHosts = [`127.0.0.1:${port()}`, `localhost:${port()}`];
  if (!allowedHosts.includes(req.headers.host ?? '') || req.headers.origin !== undefined) return rejectRequest(res, 403, 'Forbidden');
  const authorized = authorize(req.headers.authorization);
  if (authorized === null) return rejectRequest(res, 401, 'Unauthorized');
  if (new URL(req.url ?? '/', 'http://localhost').pathname !== '/mcp') return rejectRequest(res, 404, 'Not found');

  const server = createMcpServer(authorized.window);
  const transport = new StreamableHTTPServerTransport({sessionIdGenerator: undefined, enableJsonResponse: true});
  res.on('close', () => {
    void transport.close();
    void server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res);
}

async function start(): Promise<void> {
  if (httpServer) return;
  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch((error) => {
      reportError('Failed to handle an MCP request', error);
      if (!res.headersSent) rejectRequest(res, 500, 'Internal error');
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port(), '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  }).catch((error: NodeJS.ErrnoException) => {
    throw new Error(error.code === 'EADDRINUSE' ? `Port ${port()} is already in use by another app.` : error.message);
  });
  httpServer = server;
}

async function stop(): Promise<void> {
  const server = httpServer;
  if (!server) return;
  httpServer = null;
  rejectPendingCalls('The MCP server was turned off.');
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
}

async function status(): Promise<McpStatus> {
  const current = await loadSettings();
  return {enabled: current.enabled, running: current.enabled && httpServer !== null, url: url(), token: current.token, error: lastError};
}

async function apply(): Promise<void> {
  const current = await loadSettings();
  lastError = null;
  try {
    if (!current.enabled && chatTokens.size === 0) return await stop();
    await requireEncryption();
    await start();
  } catch (error) {
    reportError('Failed to start the MCP server', error);
    lastError = error instanceof Error ? error.message : String(error);
  }
}

async function setEnabled(enabled: boolean): Promise<McpStatus> {
  const current = await loadSettings();
  if (enabled) await requireEncryption();
  settings = {...current, enabled};
  await saveSettings(settings);
  await apply();
  return status();
}

// Each window's in-app chat gets its own token, so it works without letting outside agents in and stays in its window.
export async function chatMcpServer(window: WebContents): Promise<{url: string, token: string}> {
  await loadSettings();
  await requireEncryption();
  let token = [...chatTokens].find(([, owner]) => owner === window)?.[0];
  if (token === undefined) {
    const created = randomBytes(32).toString('base64url');
    chatTokens.set(created, window);
    window.once('destroyed', () => chatTokens.delete(created));
    token = created;
  }
  await start();
  return {url: url(), token};
}

export function initializeMcpServer(): void {
  ipcMain.on('listen-mcp-calls', (event) => {
    const sender = event.sender;
    if (receivers.has(sender)) {
      rejectPendingCalls('The window reloaded.', sender);
      return;
    }
    receivers.add(sender);
    sender.once('destroyed', () => {
      receivers.delete(sender);
      rejectPendingCalls('The window was closed.', sender);
    });
  });
  ipcMain.on('mcp-result', (_event, id: number, result: unknown, error: string | null) => {
    const pending = pendingCalls.get(id);
    if (!pending) return;
    pendingCalls.delete(id);
    if (error === null) pending.resolve(result);
    else pending.reject(markReported(new Error(error)));
  });
  handle('get-mcp-status', () => status());
  handle('set-mcp-enabled', (_event, enabled: boolean) => setEnabled(enabled));
  void apply();
}
