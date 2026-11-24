import {app, ipcMain, type WebContents} from 'electron';
import {execFile, spawn, type ChildProcess} from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as readline from 'node:readline';
import type {ClaudeChatEvent, ClaudeCodeStatus} from '../common/claudeCode';
import {chatMcpServer} from './mcpServer';

type Session = {process: ChildProcess | null, sessionId: string | null, sender: WebContents, stderr: string};

type Environment = {claude: string | null, path: string};

const SYSTEM_PROMPT = [
  'You are running inside Superintendent, a desktop app for working with CSVs and databases.',
  'Use the superintendent MCP tools to look at and query the user\'s Workspace and saved databases, and to open query and result tabs for them.',
  'You have no shell or file access here. Prefer running a query and opening its result tab over pasting many rows into the chat.',
].join(' ');

const STDERR_LIMIT = 4000;

const sessions = new Map<number, Session>();
let environment: Promise<Environment> | null = null;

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
  if (fresh) environment = null;
  const env = await currentEnvironment();
  if (env.claude === null) return {supported: true, installed: false, version: null, loggedIn: false};

  const version = await run(env.claude, ['--version'], childEnv(env)).then((output) => output.trim().split(' ')[0] || null, () => null);
  const loggedIn = await run(env.claude, ['auth', 'status', '--json'], childEnv(env)).then(
    (output) => JSON.parse(output).loggedIn === true,
    () => false,
  );
  return {supported: true, installed: version !== null, version, loggedIn};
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
  const cwd = path.join(app.getPath('userData'), 'claude-chat');
  await fs.mkdir(cwd, {recursive: true});

  const args = [
    '-p',
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--tools', '',
    '--strict-mcp-config',
    '--mcp-config', JSON.stringify(mcpConfig),
    '--allowedTools', 'mcp__superintendent',
    '--append-system-prompt', SYSTEM_PROMPT,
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

async function send(sender: WebContents, chatId: number, text: string): Promise<void> {
  let session = sessions.get(chatId);
  if (session && session.sender !== sender) {
    stopProcess(session);
    session = undefined;
  }
  if (!session) {
    session = {process: null, sessionId: null, sender, stderr: ''};
    sessions.set(chatId, session);
    sender.once('destroyed', () => closeSession(chatId));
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
  ipcMain.handle('claude-code-install', (event) => install(event.sender));
  ipcMain.handle('claude-code-log-in', (event) => logIn(event.sender));
  ipcMain.handle('claude-chat-send', (event, chatId: number, text: string) => send(event.sender, chatId, text));
  ipcMain.handle('claude-chat-interrupt', (_event, chatId: number) => interrupt(chatId));
  ipcMain.handle('claude-chat-close', (_event, chatId: number) => closeSession(chatId));
  app.on('will-quit', () => {
    for (const chatId of [...sessions.keys()]) closeSession(chatId);
  });
}
