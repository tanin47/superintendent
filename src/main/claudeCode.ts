import type {WebContents} from 'electron';
import {spawn, type ChildProcess} from 'node:child_process';
import * as os from 'node:os';
import * as path from 'node:path';
import * as readline from 'node:readline';
import type {AgentAccount, AgentChatEvent, AgentChatOptions, AgentModel, AgentStatus, AgentUsage, AgentUsageLimit} from '../common/agent';
import {sendChatEvent, streamOutput, waitForExit, type AgentBackend} from './agentBackend';
import {chatDirectory, childEnv, loadEnvironment, runCli, spawnCli, stopCli, SYSTEM_PROMPT, type Cli, type Environment} from './cliEnvironment';
import {chatMcpServer} from './mcpServer';

type Session = {process: ChildProcess | null, sessionId: string | null, options: AgentChatOptions, sender: WebContents, stderr: string};

const STDERR_LIMIT = 4000;
const CONTROL_TIMEOUT_MS = 30000;
const STREAM_ARGS = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'];

const sessions = new Map<number, Session>();
let environment: Promise<Environment> | null = null;
let models: Promise<AgentModel[]> | null = null;

function currentEnvironment(fresh = false): Promise<Environment> {
  if (fresh) environment = null;
  environment ??= loadEnvironment({
    e2eSwitch: 'e2e-claude-path',
    names: ['claude'],
    extraFolders: [path.join(os.homedir(), '.local', 'bin'), path.join(os.homedir(), '.claude', 'local'), '/opt/homebrew/bin', '/usr/local/bin'],
    fresh,
  });
  return environment;
}

async function claudePath(): Promise<{claude: Cli, env: NodeJS.ProcessEnv}> {
  const env = await currentEnvironment();
  if (env.executable === null) throw new Error('Claude Code isn\'t installed.');
  return {claude: env.executable, env: childEnv(env)};
}

async function status(fresh = false): Promise<AgentStatus> {
  if (process.mas) return {supported: false, installed: false, version: null, loggedIn: false};
  if (fresh) models = null;
  const env = await currentEnvironment(fresh);
  if (env.executable === null) return {supported: true, installed: false, version: null, loggedIn: false};

  const version = await runCli(env.executable, ['--version'], childEnv(env)).then((output) => output.trim().split(' ')[0] || null, () => null);
  const loggedIn = await runCli(env.executable, ['auth', 'status', '--json'], childEnv(env)).then(
    (output) => JSON.parse(output).loggedIn === true,
    () => false,
  );
  return {supported: true, installed: version !== null, version, loggedIn};
}

function toModel(data: Record<string, unknown>): AgentModel {
  return {
    value: String(data.value),
    displayName: String(data.displayName ?? data.value),
    description: typeof data.description === 'string' ? data.description : '',
    resolvedModel: typeof data.resolvedModel === 'string' ? data.resolvedModel : null,
    effortLevels: data.supportsEffort === true && Array.isArray(data.supportedEffortLevels) ? data.supportedEffortLevels.map(String) : [],
    supportsFastMode: data.supportsFastMode === true,
    isDefault: data.value === 'default',
  };
}

async function controlRequest(request: Record<string, unknown>, what: string): Promise<Record<string, unknown>> {
  const {claude, env} = await claudePath();
  const child = spawnCli(claude, [...STREAM_ARGS, '--tools', '', '--strict-mcp-config'], {cwd: await chatDirectory(), env, stdio: ['pipe', 'pipe', 'ignore']});
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      stopCli(child);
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
      stopCli(child);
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

async function loadModels(): Promise<AgentModel[]> {
  const response = await controlRequest({subtype: 'initialize'}, 'list its models');
  if (!Array.isArray(response.models)) throw new Error('Claude Code didn\'t list its models.');
  return response.models.map(toModel);
}

function toUsageLimit(data: Record<string, unknown>): AgentUsageLimit {
  return {
    kind: String(data.kind),
    label: null,
    scope: typeof data.scope === 'string' ? data.scope : null,
    percent: typeof data.percent === 'number' ? data.percent : 0,
    severity: typeof data.severity === 'string' ? data.severity : 'normal',
    resetsAt: typeof data.resets_at === 'string' ? data.resets_at : null,
  };
}

async function account(): Promise<AgentAccount | null> {
  const env = await currentEnvironment();
  if (env.executable === null) return null;
  try {
    const data = JSON.parse(await runCli(env.executable, ['auth', 'status', '--json'], childEnv(env)));
    const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);
    return {email: text(data.email), organization: text(data.orgName), authMethod: text(data.authMethod)};
  } catch {
    return null;
  }
}

async function usage(): Promise<AgentUsage> {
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

function listModels(): Promise<AgentModel[]> {
  models ??= loadModels().catch((error) => {
    models = null;
    throw error;
  });
  return models;
}

async function install(sender: WebContents): Promise<AgentStatus> {
  const child = process.platform === 'win32'
    ? spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', 'irm https://claude.ai/install.ps1 | iex'])
    : spawn('/bin/bash', ['-c', 'curl -fsSL https://claude.ai/install.sh | bash']);
  streamOutput(child, sender);
  await waitForExit(child);
  return status(true);
}

async function logIn(sender: WebContents): Promise<AgentStatus> {
  const {claude, env} = await claudePath();
  const child = spawnCli(claude, ['auth', 'login'], {env, stdio: ['ignore', 'pipe', 'pipe']});
  streamOutput(child, sender);
  await waitForExit(child);
  stopAllProcesses();
  return status(true);
}

async function logOut(): Promise<AgentStatus> {
  const {claude, env} = await claudePath();
  stopAllProcesses();
  await runCli(claude, ['auth', 'logout'], env);
  return status(true);
}

function stopAllProcesses(): void {
  for (const session of sessions.values()) stopProcess(session);
}

function sendEvent(session: Session, chatId: number, event: AgentChatEvent): void {
  sendChatEvent(session.sender, 'claude-code', chatId, event);
}

async function startProcess(chatId: number, session: Session): Promise<ChildProcess> {
  const {claude, env} = await claudePath();
  const mcp = await chatMcpServer(session.sender);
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
  const child = spawnCli(claude, args, {cwd, env, stdio: ['pipe', 'pipe', 'pipe']});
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
  if (child) stopCli(child);
}

async function send(sender: WebContents, chatId: number, text: string, options: AgentChatOptions): Promise<void> {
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

export const claudeCodeBackend: AgentBackend = {
  status,
  models: listModels,
  usage,
  install,
  logIn,
  logOut,
  send,
  interrupt,
  close: closeSession,
  closeAll: () => {
    for (const chatId of [...sessions.keys()]) closeSession(chatId);
  },
};
