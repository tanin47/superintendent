import {app, ipcMain, type WebContents} from 'electron';
import {execFile, spawn, type ChildProcess} from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as readline from 'node:readline';
import type {ClaudeAccount, ClaudeChatEvent, ClaudeChatOptions, ClaudeCodeStatus, ClaudeModel, ClaudeUsage, ClaudeUsageLimit} from '../common/claudeCode';
import {chatMcpServer} from './mcpServer';

type Session = {process: ChildProcess | null, sessionId: string | null, options: ClaudeChatOptions, sender: WebContents, stderr: string};

type Environment = {claude: string | null, path: string};

const SYSTEM_PROMPT = [
  'You are running inside Superintendent, a desktop app for working with CSVs and databases.',
  'Use the superintendent MCP tools to look at and query the user\'s Workspace and saved databases, and to open query and result tabs for them.',
  'You have no shell or file access here. Prefer running a query and opening its result tab over pasting many rows into the chat.',
].join(' ');

const STDERR_LIMIT = 4000;
const CONTROL_TIMEOUT_MS = 30000;
const STREAM_ARGS = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'];

const sessions = new Map<number, Session>();
let environment: Promise<Environment> | null = null;
let models: Promise<ClaudeModel[]> | null = null;

function run(file: string, args: string[], env: NodeJS.ProcessEnv = process.env): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, {timeout: 15000, env}, (error, stdout) => (error ? reject(error) : resolve(stdout)));
  });
}

async function isFile(candidate: string): Promise<boolean> {
  return fs.stat(candidate).then((stat) => stat.isFile(), () => false);
}

// Apps opened from Finder don't get the PATH from the user's shell profile, so it's read from a login shell.
async function loginShellPath(): Promise<string> {
  if (process.platform === 'win32') return process.env.PATH ?? '';
  const marker = '__SUPERINTENDENT_PATH__';
  try {
    const output = await run(process.env.SHELL || '/bin/zsh', ['-ilc', `printf '${marker}%s${marker}' "$PATH"`]);
    return output.split(marker)[1] ?? process.env.PATH ?? '';
  } catch {
    return process.env.PATH ?? '';
  }
}

async function findClaude(searchPath: string): Promise<string | null> {
  const e2ePath = app.commandLine.getSwitchValue('e2e-claude-path');
  if (e2ePath) return (await isFile(e2ePath)) ? e2ePath : null;

  const home = os.homedir();
  const names = process.platform === 'win32' ? ['claude.exe', 'claude.cmd'] : ['claude'];
  const folders = [
    ...searchPath.split(path.delimiter).filter((folder) => folder !== ''),
    path.join(home, '.local', 'bin'),
    path.join(home, '.claude', 'local'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ];
  for (const folder of folders) {
    for (const name of names) {
      const candidate = path.join(folder, name);
      if (await isFile(candidate)) return candidate;
    }
  }
  return null;
}

async function loadEnvironment(): Promise<Environment> {
  const searchPath = await loginShellPath();
  const claude = await findClaude(searchPath);
  const folders = [claude ? path.dirname(claude) : null, ...searchPath.split(path.delimiter)].filter((folder) => folder);
  return {claude, path: [...new Set(folders)].join(path.delimiter)};
}

function currentEnvironment(): Promise<Environment> {
  environment ??= loadEnvironment();
  return environment;
}

function childEnv(env: Environment): NodeJS.ProcessEnv {
  return {...process.env, PATH: env.path};
}

async function status(fresh = false): Promise<ClaudeCodeStatus> {
  if (process.mas) return {supported: false, installed: false, version: null, loggedIn: false};
  if (fresh) {
    environment = null;
    models = null;
  }
  const env = await currentEnvironment();
  if (env.claude === null) return {supported: true, installed: false, version: null, loggedIn: false};

  const version = await run(env.claude, ['--version'], childEnv(env)).then((output) => output.trim().split(' ')[0] || null, () => null);
  const loggedIn = await run(env.claude, ['auth', 'status', '--json'], childEnv(env)).then(
    (output) => JSON.parse(output).loggedIn === true,
    () => false,
  );
  return {supported: true, installed: version !== null, version, loggedIn};
}

async function chatDirectory(): Promise<string> {
  const cwd = path.join(app.getPath('userData'), 'claude-chat');
  await fs.mkdir(cwd, {recursive: true});
  return cwd;
}

function toModel(data: Record<string, unknown>): ClaudeModel {
  return {
    value: String(data.value),
    displayName: String(data.displayName ?? data.value),
    description: typeof data.description === 'string' ? data.description : '',
    resolvedModel: typeof data.resolvedModel === 'string' ? data.resolvedModel : null,
    effortLevels: data.supportsEffort === true && Array.isArray(data.supportedEffortLevels) ? data.supportedEffortLevels.map(String) : [],
    supportsFastMode: data.supportsFastMode === true,
  };
}

async function controlRequest(request: Record<string, unknown>, what: string): Promise<Record<string, unknown>> {
  const env = await currentEnvironment();
  if (env.claude === null) throw new Error('Claude Code isn\'t installed.');
  const child = spawn(env.claude, [...STREAM_ARGS, '--tools', '', '--strict-mcp-config'], {cwd: await chatDirectory(), env: childEnv(env), stdio: ['pipe', 'pipe', 'ignore']});
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`Claude Code took too long to ${what}.`));
    }, CONTROL_TIMEOUT_MS);
    readline.createInterface({input: child.stdout!}).on('line', (line) => {
      let data: Record<string, unknown>;
      try {
        data = JSON.parse(line);
      } catch {
        return;
      }
      if (data.type !== 'control_response') return;
      const response = data.response as Record<string, unknown> | undefined;
      clearTimeout(timer);
      child.kill();
      if (response?.subtype === 'success' && response.response) resolve(response.response as Record<string, unknown>);
      else reject(new Error(typeof response?.error === 'string' ? response.error : `Claude Code couldn't ${what}.`));
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Claude Code exited with code ${code} before it could ${what}.`));
    });
    child.stdin!.write(`${JSON.stringify({type: 'control_request', request_id: 'request', request})}\n`);
  });
}

async function loadModels(): Promise<ClaudeModel[]> {
  const response = await controlRequest({subtype: 'initialize'}, 'list its models');
  if (!Array.isArray(response.models)) throw new Error('Claude Code didn\'t list its models.');
  return response.models.map(toModel);
}

function toUsageLimit(data: Record<string, unknown>): ClaudeUsageLimit {
  return {
    kind: String(data.kind),
    scope: typeof data.scope === 'string' ? data.scope : null,
    percent: typeof data.percent === 'number' ? data.percent : 0,
    severity: typeof data.severity === 'string' ? data.severity : 'normal',
    resetsAt: typeof data.resets_at === 'string' ? data.resets_at : null,
  };
}

async function account(): Promise<ClaudeAccount | null> {
  const env = await currentEnvironment();
  if (env.claude === null) return null;
  try {
    const data = JSON.parse(await run(env.claude, ['auth', 'status', '--json'], childEnv(env)));
    const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);
    return {email: text(data.email), organization: text(data.orgName), authMethod: text(data.authMethod)};
  } catch {
    return null;
  }
}

async function usage(): Promise<ClaudeUsage> {
  const [response, connected] = await Promise.all([controlRequest({subtype: 'get_usage', skip_behaviors: true}, 'read its usage'), account()]);
  const rateLimits = (response.rate_limits ?? null) as Record<string, unknown> | null;
  const extra = (rateLimits?.extra_usage ?? null) as Record<string, unknown> | null;
  const spend = (rateLimits?.spend ?? null) as Record<string, unknown> | null;
  const used = (spend?.used ?? null) as Record<string, unknown> | null;
  return {
    account: connected,
    plan: typeof response.subscription_type === 'string' ? response.subscription_type : null,
    available: response.rate_limits_available === true,
    limits: Array.isArray(rateLimits?.limits) ? rateLimits.limits.map(toUsageLimit) : [],
    extraUsage: extra === null ? null : {
      enabled: extra.is_enabled === true,
      used: typeof used?.amount_minor === 'number' ? used.amount_minor / 10 ** (typeof used.exponent === 'number' ? used.exponent : 2) : null,
      currency: typeof used?.currency === 'string' ? used.currency : null,
    },
  };
}

function listModels(): Promise<ClaudeModel[]> {
  models ??= loadModels().catch((error) => {
    models = null;
    throw error;
  });
  return models;
}

function streamOutput(child: ChildProcess, sender: WebContents): void {
  const send = (chunk: Buffer): void => {
    if (!sender.isDestroyed()) sender.send('claude-code-output', chunk.toString());
  };
  child.stdout?.on('data', send);
  child.stderr?.on('data', send);
}

function waitForExit(child: ChildProcess): Promise<void> {
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code) => (code === 0 ? resolve() : reject(new Error(`It exited with code ${code}.`))));
  });
}

async function install(sender: WebContents): Promise<ClaudeCodeStatus> {
  const child = process.platform === 'win32'
    ? spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', 'irm https://claude.ai/install.ps1 | iex'])
    : spawn('/bin/bash', ['-c', 'curl -fsSL https://claude.ai/install.sh | bash']);
  streamOutput(child, sender);
  await waitForExit(child);
  return status(true);
}

async function logIn(sender: WebContents): Promise<ClaudeCodeStatus> {
  const env = await currentEnvironment();
  if (env.claude === null) throw new Error('Claude Code isn\'t installed.');
  const child = spawn(env.claude, ['auth', 'login'], {env: childEnv(env), stdio: ['ignore', 'pipe', 'pipe']});
  streamOutput(child, sender);
  await waitForExit(child);
  return status();
}

function sendEvent(session: Session, chatId: number, event: ClaudeChatEvent): void {
  if (!session.sender.isDestroyed()) session.sender.send('claude-chat-event', chatId, event);
}

async function startProcess(chatId: number, session: Session): Promise<ChildProcess> {
  const env = await currentEnvironment();
  if (env.claude === null) throw new Error('Claude Code isn\'t installed.');
  const mcp = await chatMcpServer();
  const mcpConfig = {mcpServers: {superintendent: {type: 'http', url: mcp.url, headers: {Authorization: `Bearer ${mcp.token}`}}}};
  const cwd = await chatDirectory();
  const {model, effort, fastMode} = session.options;

  const args = [
    ...STREAM_ARGS,
    '--include-partial-messages',
    '--tools', '',
    '--strict-mcp-config',
    '--mcp-config', JSON.stringify(mcpConfig),
    '--allowedTools', 'mcp__superintendent',
    '--append-system-prompt', SYSTEM_PROMPT,
    ...(model !== 'default' ? ['--model', model] : []),
    ...(effort ? ['--effort', effort] : []),
    ...(fastMode ? ['--settings', JSON.stringify({fastMode: true})] : []),
    ...(session.sessionId ? ['--resume', session.sessionId] : []),
  ];
  const child = spawn(env.claude, args, {cwd, env: childEnv(env), stdio: ['pipe', 'pipe', 'pipe']});
  session.stderr = '';

  readline.createInterface({input: child.stdout!}).on('line', (line) => {
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(line);
    } catch {
      return;
    }
    if (typeof data.session_id === 'string') session.sessionId = data.session_id;
    sendEvent(session, chatId, {type: 'message', data});
  });
  child.stderr!.on('data', (chunk: Buffer) => {
    session.stderr = (session.stderr + chunk.toString()).slice(-STDERR_LIMIT);
  });
  child.on('error', (error) => {
    if (session.process !== child) return;
    session.process = null;
    sendEvent(session, chatId, {type: 'exit', code: null, error: error.message});
  });
  child.on('exit', (code) => {
    if (session.process !== child) return;
    session.process = null;
    sendEvent(session, chatId, {type: 'exit', code, error: session.stderr.trim() || null});
  });
  return child;
}

function stopProcess(session: Session): void {
  const child = session.process;
  session.process = null;
  child?.kill();
}

async function send(sender: WebContents, chatId: number, text: string, options: ClaudeChatOptions): Promise<void> {
  let session = sessions.get(chatId);
  if (session && session.sender !== sender) {
    stopProcess(session);
    session = undefined;
  }
  if (!session) {
    session = {process: null, sessionId: null, options, sender, stderr: ''};
    sessions.set(chatId, session);
    sender.once('destroyed', () => closeSession(chatId));
  }
  if (JSON.stringify(session.options) !== JSON.stringify(options)) {
    stopProcess(session);
    session.options = options;
  }
  session.process ??= await startProcess(chatId, session);
  session.process.stdin!.write(`${JSON.stringify({type: 'user', message: {role: 'user', content: text}})}\n`);
}

function interrupt(chatId: number): void {
  const session = sessions.get(chatId);
  if (!session?.process) return;
  stopProcess(session);
  sendEvent(session, chatId, {type: 'exit', code: null, error: null});
}

function closeSession(chatId: number): void {
  const session = sessions.get(chatId);
  if (!session) return;
  sessions.delete(chatId);
  stopProcess(session);
}

export function initializeClaudeCode(): void {
  ipcMain.handle('claude-code-status', (_event, fresh: boolean) => status(fresh));
  ipcMain.handle('claude-code-models', () => listModels());
  ipcMain.handle('claude-code-usage', () => usage());
  ipcMain.handle('claude-code-install', (event) => install(event.sender));
  ipcMain.handle('claude-code-log-in', (event) => logIn(event.sender));
  ipcMain.handle('claude-chat-send', (event, chatId: number, text: string, options: ClaudeChatOptions) => send(event.sender, chatId, text, options));
  ipcMain.handle('claude-chat-interrupt', (_event, chatId: number) => interrupt(chatId));
  ipcMain.handle('claude-chat-close', (_event, chatId: number) => closeSession(chatId));
  app.on('will-quit', () => {
    for (const chatId of [...sessions.keys()]) closeSession(chatId);
  });
}
