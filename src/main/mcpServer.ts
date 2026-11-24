import {app, BrowserWindow, ipcMain, safeStorage, type WebContents} from 'electron';
import {randomBytes, timingSafeEqual} from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as path from 'node:path';
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {CallToolRequestSchema, ListToolsRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {MCP_DEFAULT_PORT, MCP_TOOLS, type McpStatus} from '../common/mcp';
import {redactSecrets} from '../common/redact';
import {isSqliteConnection} from '../common/types';
import {loadDatabases} from './savedDatabases';

type Settings = {enabled: boolean, token: string};

type PendingCall = {resolve: (value: unknown) => void, reject: (reason: Error) => void};

let settings: Settings | null = null;
let chatToken: string | null = null;
let httpServer: http.Server | null = null;
let lastError: string | null = null;
let receiver: WebContents | null = null;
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
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error('Failed to read the MCP settings', error);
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
async function requireEncryption(): Promise<void> {
  const available = await safeStorage.isAsyncEncryptionAvailable();
  const weak = process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text';
  if (!available || weak) throw new Error('The MCP server needs the system keychain to keep database passwords encrypted, and it isn\'t available.');
}

function rejectRequest(res: http.ServerResponse, status: number, message: string): void {
  res.writeHead(status, {'Content-Type': 'text/plain'}).end(message);
}

function matchesToken(header: string | undefined, token: string): boolean {
  const expected = Buffer.from(`Bearer ${token}`);
  const actual = Buffer.from(header ?? '');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function isAuthorized(header: string | undefined): boolean {
  const external = settings?.enabled ? settings.token : null;
  return [external, chatToken].some((token) => token !== null && matchesToken(header, token));
}

async function secretValues(): Promise<string[]> {
  const databases = await loadDatabases();
  return databases.flatMap(({connection}) => {
    if (isSqliteConnection(connection)) return [];
    const values = 'kind' in connection && connection.kind === 'snowflake'
      ? [connection.token, connection.privateKey, connection.passphrase]
      : [connection.password];
    return values.filter((value) => value !== '');
  });
}

async function scrub(message: string): Promise<string> {
  let scrubbed = message;
  for (const secret of await secretValues()) scrubbed = scrubbed.replaceAll(secret, '••••');
  return scrubbed;
}

function callRenderer(tool: string, args: Record<string, unknown>): Promise<unknown> {
  if (receiver === null || receiver.isDestroyed()) return Promise.reject(new Error('Superintendent has no open window.'));
  const id = nextCallId++;
  const target = receiver;
  return new Promise((resolve, reject) => {
    pendingCalls.set(id, {resolve, reject});
    target.send('mcp-call', id, tool, args);
  });
}

function showWindow(): unknown {
  const window = receiver && !receiver.isDestroyed() ? BrowserWindow.fromWebContents(receiver) : null;
  if (!window) throw new Error('Superintendent has no open window.');
  if (window.isMinimized()) window.restore();
  window.show();
  if (process.platform === 'darwin') app.focus({steal: true});
  window.focus();
  return {shown: true};
}

function rejectPendingCalls(reason: string): void {
  for (const pending of pendingCalls.values()) pending.reject(new Error(reason));
  pendingCalls.clear();
}

function createMcpServer(): Server {
  const server = new Server({name: 'superintendent', version: app.getVersion()}, {capabilities: {tools: {}}});
  server.setRequestHandler(ListToolsRequestSchema, () => ({tools: MCP_TOOLS}));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const args = request.params.arguments ?? {};
    console.log(`MCP tool:${request.params.name}`, redactSecrets(args));
    try {
      const result = request.params.name === 'show_window' ? showWindow() : await callRenderer(request.params.name, args);
      return {content: [{type: 'text', text: JSON.stringify(redactSecrets(result), null, 2)}]};
    } catch (error) {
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
  if (!isAuthorized(req.headers.authorization)) return rejectRequest(res, 401, 'Unauthorized');
  if (new URL(req.url ?? '/', 'http://localhost').pathname !== '/mcp') return rejectRequest(res, 404, 'Not found');

  const server = createMcpServer();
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
      console.error('Failed to handle an MCP request', error);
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
    if (!current.enabled && chatToken === null) return await stop();
    await requireEncryption();
    await start();
  } catch (error) {
    console.error('Failed to start the MCP server', error);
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

// The in-app Claude Code chat gets its own token, so it works without letting outside agents in.
export async function chatMcpServer(): Promise<{url: string, token: string}> {
  await loadSettings();
  await requireEncryption();
  chatToken ??= randomBytes(32).toString('base64url');
  await start();
  return {url: url(), token: chatToken};
}

export function initializeMcpServer(): void {
  ipcMain.on('listen-mcp-calls', (event) => {
    if (receiver !== event.sender) rejectPendingCalls('The window reloaded.');
    receiver = event.sender;
  });
  ipcMain.on('mcp-result', (_event, id: number, result: unknown, error: string | null) => {
    const pending = pendingCalls.get(id);
    if (!pending) return;
    pendingCalls.delete(id);
    if (error === null) pending.resolve(result);
    else pending.reject(new Error(error));
  });
  ipcMain.handle('get-mcp-status', () => status());
  ipcMain.handle('set-mcp-enabled', (_event, enabled: boolean) => setEnabled(enabled));
  void apply();
}
