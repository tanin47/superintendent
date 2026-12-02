import type {WebContents} from 'electron';
import {spawn, type ChildProcess} from 'node:child_process';
import * as os from 'node:os';
import * as path from 'node:path';
import * as readline from 'node:readline';
import type {AgentAccount, AgentChatEvent, AgentChatOptions, AgentModel, AgentStatus, AgentUsage, AgentUsageLimit} from '../common/agent';
import {sendChatEvent, streamOutput, waitForExit, type AgentBackend} from './agentBackend';
import {chatDirectory, childEnv, loadEnvironment, runCli, spawnCli, stopCli, SYSTEM_PROMPT, type Cli, type Environment} from './cliEnvironment';
import {chatMcpServer} from './mcpServer';

type Data = Record<string, unknown>;

type Session = {server: AppServer | null, threadId: string | null, turn: Promise<string | null> | null, stopRequested: boolean, sender: WebContents};

const STDERR_LIMIT = 4000;
const REQUEST_TIMEOUT_MS = 30000;
const FORWARDED_NOTIFICATIONS = new Set(['item/started', 'item/completed', 'item/agentMessage/delta', 'turn/completed', 'error']);
const CHAT_CONFIG = [
  'features.shell_tool=false',
  'features.plugins=false',
  'features.apps=false',
  'features.browser_use=false',
  'features.computer_use=false',
  'features.image_generation=false',
  'web_search="disabled"',
];

const sessions = new Map<number, Session>();
let environment: Promise<Environment> | null = null;
let models: Promise<Data[]> | null = null;

class AppServer {
  private nextId = 1;
  private pending = new Map<number, {resolve: (result: Data) => void, reject: (error: Error) => void}>();
  private stderr = '';
  private exited = false;

  constructor(
    private readonly child: ChildProcess,
    onNotification: (method: string, params: Data) => void,
    onExit: (code: number | null, error: string | null) => void,
  ) {
    readline.createInterface({input: child.stdout!}).on('line', (line) => {
      let message: Data;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      if (typeof message.method === 'string' && message.id !== undefined) {
        this.write({id: message.id, error: {code: -32601, message: 'Superintendent doesn\'t support this request.'}});
      } else if (typeof message.method === 'string') {
        onNotification(message.method, (message.params ?? {}) as Data);
      } else if (typeof message.id === 'number') {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        const error = message.error as Data | undefined;
        if (error) pending.reject(new Error(typeof error.message === 'string' ? error.message : 'Codex returned an error.'));
        else pending.resolve((message.result ?? {}) as Data);
      }
    });
    child.stderr!.on('data', (chunk: Buffer) => {
      this.stderr = (this.stderr + chunk.toString()).slice(-STDERR_LIMIT);
    });
    const finish = (code: number | null, error: string | null): void => {
      if (this.exited) return;
      this.exited = true;
      for (const pending of this.pending.values()) pending.reject(new Error(error ?? `Codex exited with code ${code}.`));
      this.pending.clear();
      onExit(code, error);
    };
    child.on('error', (error) => finish(null, error.message));
    child.on('exit', (code) => finish(code, this.stderr.trim() || null));
  }

  static async start(args: string[], env: NodeJS.ProcessEnv, onNotification: (method: string, params: Data) => void = () => {}, onExit: (code: number | null, error: string | null) => void = () => {}): Promise<AppServer> {
    const {codex, env: baseEnv} = await codexPath();
    const child = spawnCli(codex, ['app-server', ...args], {cwd: await chatDirectory(), env: {...baseEnv, ...env, NO_COLOR: '1'}, stdio: ['pipe', 'pipe', 'pipe']});
    const server = new AppServer(child, onNotification, onExit);
    try {
      await server.request('initialize', {clientInfo: {name: 'superintendent', title: 'Superintendent', version: '1'}, capabilities: null});
    } catch (error) {
      server.stop();
      throw error;
    }
    server.write({method: 'initialized'});
    return server;
  }

  request(method: string, params: Data, timeoutMs: number | null = REQUEST_TIMEOUT_MS): Promise<Data> {
    if (this.exited) return Promise.reject(new Error('Codex isn\'t running.'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = timeoutMs === null ? null : setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Codex took too long to answer ${method}.`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (result) => {
          if (timer) clearTimeout(timer);
          resolve(result);
        },
        reject: (error) => {
          if (timer) clearTimeout(timer);
          reject(error);
        },
      });
      this.write({id, method, params});
    });
  }

  stop(): void {
    this.exited = true;
    for (const pending of this.pending.values()) pending.reject(new Error('Codex was stopped.'));
    this.pending.clear();
    stopCli(this.child);
  }

  private write(message: Data): void {
    this.child.stdin?.write(`${JSON.stringify(message)}\n`);
  }
}

function currentEnvironment(fresh = false): Promise<Environment> {
  if (fresh) environment = null;
  environment ??= loadEnvironment({
    e2eSwitch: 'e2e-codex-path',
    names: ['codex'],
    extraFolders: [path.join(os.homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'],
    fresh,
  });
  return environment;
}

async function codexPath(): Promise<{codex: Cli, env: NodeJS.ProcessEnv}> {
  const env = await currentEnvironment();
  if (env.executable === null) throw new Error('Codex CLI isn\'t installed.');
  return {codex: env.executable, env: childEnv(env)};
}

async function status(fresh = false): Promise<AgentStatus> {
  if (process.mas) return {supported: false, installed: false, version: null, loggedIn: false};
  if (fresh) models = null;
  const env = await currentEnvironment(fresh);
  if (env.executable === null) return {supported: true, installed: false, version: null, loggedIn: false};

  const version = await runCli(env.executable, ['--version'], childEnv(env)).then((output) => output.trim().split(' ').pop() || null, () => null);
  const loggedIn = await runCli(env.executable, ['login', 'status'], childEnv(env)).then(() => true, () => false);
  return {supported: true, installed: version !== null, version, loggedIn};
}

async function withServer<T>(action: (server: AppServer) => Promise<T>): Promise<T> {
  const server = await AppServer.start([], {});
  try {
    return await action(server);
  } finally {
    server.stop();
  }
}

async function loadModels(): Promise<Data[]> {
  return withServer(async (server) => {
    const all: Data[] = [];
    let cursor: string | null = null;
    do {
      const page: Data = await server.request('model/list', {cursor});
      if (!Array.isArray(page.data)) throw new Error('Codex didn\'t list its models.');
      all.push(...(page.data as Data[]));
      cursor = typeof page.nextCursor === 'string' ? page.nextCursor : null;
    } while (cursor !== null);
    return all.filter((model) => model.hidden !== true);
  });
}

function rawModels(): Promise<Data[]> {
  models ??= loadModels().catch((error) => {
    models = null;
    throw error;
  });
  return models;
}

function toModel(data: Data): AgentModel {
  const efforts = Array.isArray(data.supportedReasoningEfforts) ? (data.supportedReasoningEfforts as Data[]) : [];
  const tiers = Array.isArray(data.serviceTiers) ? (data.serviceTiers as Data[]) : [];
  return {
    value: String(data.model ?? data.id),
    displayName: String(data.displayName ?? data.model),
    description: typeof data.description === 'string' ? data.description : '',
    resolvedModel: String(data.model ?? data.id),
    effortLevels: efforts.map((effort) => String(effort.reasoningEffort)),
    supportsFastMode: tiers.some((tier) => tier.id === 'priority'),
    isDefault: data.isDefault === true,
  };
}

async function listModels(): Promise<AgentModel[]> {
  return (await rawModels()).map(toModel);
}

function windowLabel(minutes: number | null): string | null {
  if (minutes === null) return null;
  if (minutes % (7 * 24 * 60) === 0) return minutes === 7 * 24 * 60 ? 'Weekly limit' : `${minutes / (7 * 24 * 60)}-week limit`;
  if (minutes % (24 * 60) === 0) return `${minutes / (24 * 60)}-day limit`;
  if (minutes % 60 === 0) return `${minutes / 60}-hour limit`;
  return `${minutes}-minute limit`;
}

function toUsageLimit(kind: string, window: Data): AgentUsageLimit {
  const percent = typeof window.usedPercent === 'number' ? Math.round(window.usedPercent) : 0;
  return {
    kind,
    label: windowLabel(typeof window.windowDurationMins === 'number' ? window.windowDurationMins : null),
    scope: null,
    percent,
    severity: percent >= 100 ? 'error' : percent >= 80 ? 'warning' : 'normal',
    resetsAt: typeof window.resetsAt === 'number' ? new Date(window.resetsAt * 1000).toISOString() : null,
  };
}

function toAccount(data: Data | null): AgentAccount | null {
  if (data === null) return null;
  const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);
  const authMethods: Record<string, string> = {apiKey: 'api_key', chatgpt: 'chatgpt'};
  return {email: text(data.email), organization: text(data.workspaceName), authMethod: authMethods[String(data.type)] ?? text(data.type)};
}

async function usage(): Promise<AgentUsage> {
  return withServer(async (server) => {
    const accountResponse = await server.request('account/read', {});
    const account = (accountResponse.account ?? null) as Data | null;
    const limitsResponse = account?.type === 'chatgpt' ? await server.request('account/rateLimits/read', {}) : null;
    const snapshot = (limitsResponse?.rateLimits ?? null) as Data | null;
    const limits = [
      snapshot?.primary ? toUsageLimit('session', snapshot.primary as Data) : null,
      snapshot?.secondary ? toUsageLimit('weekly_all', snapshot.secondary as Data) : null,
    ].filter((limit) => limit !== null);
    const plan = typeof snapshot?.planType === 'string' ? snapshot.planType : typeof account?.planType === 'string' ? account.planType : null;
    return {account: toAccount(account), plan, available: limits.length > 0, limits, extraUsage: null};
  });
}

async function install(sender: WebContents): Promise<AgentStatus> {
  const env = await currentEnvironment();
  const child = spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install', '--global', '@openai/codex'], {env: childEnv(env), shell: process.platform === 'win32'});
  streamOutput(child, sender);
  await waitForExit(child).catch((error: Error) => {
    throw (error as NodeJS.ErrnoException).code === 'ENOENT' ? new Error('Installing Codex CLI needs npm. Install Node.js first, or install Codex CLI another way.') : error;
  });
  return status(true);
}

async function logIn(sender: WebContents): Promise<AgentStatus> {
  const {codex, env} = await codexPath();
  const child = spawnCli(codex, ['login'], {env, stdio: ['ignore', 'pipe', 'pipe']});
  streamOutput(child, sender);
  await waitForExit(child);
  closeAllSessions();
  return status(true);
}

async function logOut(): Promise<AgentStatus> {
  const {codex, env} = await codexPath();
  closeAllSessions();
  await runCli(codex, ['logout'], env);
  return status(true);
}

function sendEvent(session: Session, chatId: number, event: AgentChatEvent): void {
  sendChatEvent(session.sender, 'codex', chatId, event);
}

async function startServer(chatId: number, session: Session): Promise<AppServer> {
  const mcp = await chatMcpServer(session.sender);
  const args = [
    ...CHAT_CONFIG,
    `mcp_servers.superintendent.url=${JSON.stringify(mcp.url)}`,
    `mcp_servers.superintendent.http_headers={Authorization=${JSON.stringify(`Bearer ${mcp.token}`)}}`,
    'mcp_servers.superintendent.default_tools_approval_mode="approve"',
  ].flatMap((config) => ['-c', config]);
  let server: AppServer | null = null;
  server = await AppServer.start(
    args,
    {},
    (method, params) => {
      if (!FORWARDED_NOTIFICATIONS.has(method)) return;
      if (params.threadId !== undefined && params.threadId !== session.threadId) return;
      sendEvent(session, chatId, {type: 'notification', method, params});
    },
    (code, error) => {
      if (server === null || session.server !== server) return;
      session.server = null;
      session.threadId = null;
      sendEvent(session, chatId, {type: 'exit', code, error});
    },
  );
  return server;
}

async function defaultEffort(model: string): Promise<string | null> {
  const found = (await rawModels().catch(() => [])).find((data) => data.model === model || data.id === model);
  return typeof found?.defaultReasoningEffort === 'string' ? found.defaultReasoningEffort : null;
}

async function send(sender: WebContents, chatId: number, text: string, options: AgentChatOptions): Promise<void> {
  let session = sessions.get(chatId);
  if (session && session.sender !== sender) {
    closeSession(chatId);
    session = undefined;
  }
  if (!session) {
    session = {server: null, threadId: null, turn: null, stopRequested: false, sender};
    sessions.set(chatId, session);
    sender.once('destroyed', () => closeSession(chatId));
  }
  const current = session;
  current.turn = null;
  current.stopRequested = false;
  current.server ??= await startServer(chatId, current);
  const server = current.server;
  if (current.threadId === null) {
    const response = await server.request('thread/start', {
      cwd: await chatDirectory(),
      sandbox: 'read-only',
      approvalPolicy: 'never',
      ephemeral: true,
      developerInstructions: SYSTEM_PROMPT,
      model: options.model,
    });
    current.threadId = String((response.thread as Data).id);
  }
  const turn = server.request('turn/start', {
    threadId: current.threadId,
    input: [{type: 'text', text, text_elements: []}],
    model: options.model,
    effort: options.effort ?? (await defaultEffort(options.model)),
    serviceTierForTurn: options.fastMode ? 'priority' : 'default',
  }).then((response) => String((response.turn as Data).id));
  current.turn = turn.catch(() => null);
  await turn;
  if (current.stopRequested) await interrupt(chatId);
}

async function interrupt(chatId: number): Promise<void> {
  const session = sessions.get(chatId);
  if (!session) return;
  if (session.turn === null) {
    session.stopRequested = true;
    return;
  }
  if (!session.server || session.threadId === null) return;
  const turnId = await session.turn;
  if (turnId === null || !session.server) return;
  await session.server.request('turn/interrupt', {threadId: session.threadId, turnId}).catch(() => {
    session.server?.stop();
    session.server = null;
    session.threadId = null;
    sendEvent(session, chatId, {type: 'exit', code: null, error: null});
  });
}

function closeSession(chatId: number): void {
  const session = sessions.get(chatId);
  if (!session) return;
  sessions.delete(chatId);
  session.server?.stop();
  session.server = null;
}

function closeAllSessions(): void {
  for (const chatId of [...sessions.keys()]) closeSession(chatId);
}

export const codexBackend: AgentBackend = {
  status,
  models: listModels,
  usage,
  install,
  logIn,
  logOut,
  send,
  interrupt,
  close: closeSession,
  closeAll: closeAllSessions,
};
