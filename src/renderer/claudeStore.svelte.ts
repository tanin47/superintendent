import type { Agent, AgentChatEvent, AgentChatOptions, AgentModel, AgentStatus } from '../common/agent';
import {reportError} from './errorReporting';

export type { Agent };

export type ChatItem =
  | { kind: 'user'; text: string }
  | { kind: 'assistant'; text: string }
  | { kind: 'tool'; id: string; name: string; input: unknown; result: string | null; isError: boolean }
  | { kind: 'error'; text: string };

type Data = Record<string, unknown>;

type ToolItem = Extract<ChatItem, { kind: 'tool' }>;

const MCP_PREFIX = 'mcp__superintendent__';

export type AgentInfo = { value: Agent; label: string; assistant: string };

export const AGENTS: AgentInfo[] = [
  { value: 'claude-code', label: 'Claude Code', assistant: 'Claude' },
  { value: 'codex', label: 'Codex CLI', assistant: 'Codex' },
];

export function agentInfo(agent: Agent): AgentInfo {
  return AGENTS.find((info) => info.value === agent)!;
}

export const EFFORT_LABELS: Record<string, { long: string; short: string }> = {
  minimal: { long: 'Minimal', short: 'Min' },
  low: { long: 'Low', short: 'Low' },
  medium: { long: 'Medium', short: 'Med' },
  high: { long: 'High', short: 'High' },
  xhigh: { long: 'Extra high', short: 'XHigh' },
  max: { long: 'Max', short: 'Max' },
  ultra: { long: 'Ultra', short: 'Ultra' },
};

type AgentState = {
  status: AgentStatus | null;
  error: string | null;
  loginError: string | null;
  models: AgentModel[] | null;
  modelsError: string | null;
};

type AgentSettings = { model: string | null; effort: string | null; fastMode: boolean };

function emptyState(): AgentState {
  return { status: null, error: null, loginError: null, models: null, modelsError: null };
}

export const agents = $state<Record<Agent, AgentState>>({ 'claude-code': emptyState(), codex: emptyState() });

function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

export async function loadAgentModels(agent: Agent): Promise<void> {
  try {
    agents[agent].models = await window.electron.getAgentModels(agent);
    agents[agent].modelsError = null;
  } catch (error) {
    reportError('Failed to load the agent models', error);
    agents[agent].modelsError = errorMessage(error);
  }
}

export function modelName(model: AgentModel, models: AgentModel[]): string {
  if (model.value !== 'default') return model.displayName;
  const resolved = models.find((other) => other.value !== 'default' && other.resolvedModel !== null && other.resolvedModel === model.resolvedModel);
  return resolved?.displayName ?? (model.description.split(' · ')[0] || 'Default');
}

export function modelLabel(model: AgentModel, models: AgentModel[]): string {
  return model.value === 'default' ? `Default (${modelName(model, models)})` : model.displayName;
}

export function selectedModel(agent: Agent): AgentModel | null {
  const models = agents[agent].models ?? [];
  const chosen = claude.settings[agent].model;
  return models.find((model) => model.value === chosen) ?? models.find((model) => model.isDefault) ?? models[0] ?? null;
}

export function chatOptions(agent: Agent): AgentChatOptions | null {
  const model = selectedModel(agent);
  if (model === null) return null;
  const settings = claude.settings[agent];
  return {
    model: model.value,
    effort: settings.effort !== null && model.effortLevels.includes(settings.effort) ? settings.effort : null,
    fastMode: settings.fastMode && model.supportsFastMode,
  };
}

const AUTH_ERROR = /failed to authenticate|authentication_failed|oauth|invalid api key|\/login|not logged in|unauthorized|401|refresh token|(sign|log) in again/i;

export function noteAgentError(agent: Agent, text: string, isAuthError = false): void {
  if (!isAuthError && !AUTH_ERROR.test(text)) return;
  agents[agent].loginError = text;
  const status = agents[agent].status;
  if (status !== null) status.loggedIn = false;
}

export function setAgentStatus(agent: Agent, status: AgentStatus): void {
  agents[agent].status = agents[agent].loginError === null ? status : { ...status, loggedIn: false };
}

export async function refreshAgentStatus(agent: Agent, fresh = false): Promise<AgentStatus> {
  try {
    const status = await window.electron.getAgentStatus(agent, fresh);
    setAgentStatus(agent, status);
    agents[agent].error = null;
    return status;
  } catch (error) {
    agents[agent].error = errorMessage(error);
    throw error;
  }
}

export function isAgentReady(status: AgentStatus | null): boolean {
  return status !== null && status.installed && status.loggedIn;
}

function toolName(name: string): string {
  return name.startsWith(MCP_PREFIX) ? name.slice(MCP_PREFIX.length) : name;
}

function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((block: Data) => (block.type === 'text' && typeof block.text === 'string' ? block.text : ''))
    .join('\n');
}

export abstract class AgentChat {
  items = $state<ChatItem[]>([]);
  running = $state(false);
  protected interrupted = false;

  constructor(
    readonly agent: Agent,
    readonly id: number,
  ) {}

  async send(text: string, options: AgentChatOptions): Promise<void> {
    this.items.push({ kind: 'user', text });
    this.running = true;
    this.interrupted = false;
    window.electron.track('agent_chat', { agent: this.agent, model: options.model, effort: options.effort ?? 'default', fastMode: options.fastMode });
    try {
      await window.electron.sendAgentChat(this.agent, this.id, text, options);
    } catch (error) {
      reportError('Failed to send the agent chat', error);
      this.running = false;
      this.pushError(errorMessage(error));
    }
  }

  stop(): void {
    this.interrupted = true;
    void window.electron.interruptAgentChat(this.agent, this.id);
  }

  handle(event: AgentChatEvent): void {
    if (event.type === 'exit') {
      if (this.running && !this.interrupted && event.code !== 0) {
        this.pushError(event.error ?? `${agentInfo(this.agent).label} stopped unexpectedly (exit code ${event.code}).`, false, `EXIT_${event.code}`);
      }
      this.running = false;
      return;
    }
    this.handleEvent(event);
  }

  protected abstract handleEvent(event: Exclude<AgentChatEvent, { type: 'exit' }>): void;

  protected pushError(text: string, isAuthError = false, code = isAuthError ? 'UNAUTHORIZED' : 'AGENT_ERROR'): void {
    this.items.push({ kind: 'error', text });
    window.electron.track('error', { where: 'agent_chat', source: this.agent, error: 'AgentError', code });
    noteAgentError(this.agent, text, isAuthError);
  }

  protected push<T extends ChatItem>(item: T): T {
    this.items.push(item);
    return this.items[this.items.length - 1] as T;
  }

  protected findTool(id: string): ToolItem | undefined {
    return this.items.find((item): item is ToolItem => item.kind === 'tool' && item.id === id);
  }
}

export class ClaudeChat extends AgentChat {
  private blocks = new Map<number, ChatItem>();

  constructor(id: number) {
    super('claude-code', id);
  }

  protected handleEvent(event: Exclude<AgentChatEvent, { type: 'exit' }>): void {
    if (event.type !== 'message') return;
    const data = event.data;
    if (data.parent_tool_use_id) return;
    if (data.type === 'stream_event') this.handleStream(data.event as Data);
    else if (data.type === 'assistant') this.handleAssistant(data.message as Data);
    else if (data.type === 'user') this.handleUser(data.message as Data);
    else if (data.type === 'result') this.handleResult(data);
  }

  private handleStream(event: Data): void {
    if (event.type === 'message_start') {
      this.blocks.clear();
    } else if (event.type === 'content_block_start') {
      const block = event.content_block as Data;
      let item: ChatItem | null = null;
      if (block.type === 'text') item = { kind: 'assistant', text: '' };
      else if (block.type === 'tool_use') item = { kind: 'tool', id: String(block.id), name: toolName(String(block.name)), input: null, result: null, isError: false };
      if (item === null) return;
      this.blocks.set(event.index as number, this.push(item));
    } else if (event.type === 'content_block_delta') {
      const delta = event.delta as Data;
      const item = this.blocks.get(event.index as number);
      if (item?.kind === 'assistant' && delta.type === 'text_delta') item.text += String(delta.text);
    }
  }

  private handleAssistant(message: Data): void {
    for (const block of (message.content as Data[]) ?? []) {
      if (block.type !== 'tool_use') continue;
      const item = this.findTool(String(block.id));
      if (item) item.input = block.input;
      else this.items.push({ kind: 'tool', id: String(block.id), name: toolName(String(block.name)), input: block.input, result: null, isError: false });
    }
  }

  private handleUser(message: Data): void {
    if (!Array.isArray(message.content)) return;
    for (const block of message.content as Data[]) {
      if (block.type !== 'tool_result') continue;
      const item = this.findTool(String(block.tool_use_id));
      if (!item) continue;
      item.result = resultText(block.content);
      item.isError = block.is_error === true;
    }
  }

  private handleResult(data: Data): void {
    this.running = false;
    if (data.is_error !== true) return;
    const errors = Array.isArray(data.errors) ? data.errors.join('\n') : '';
    this.pushError((typeof data.result === 'string' && data.result) || errors || 'Claude Code ran into an error.');
  }
}

function isUnauthorized(error: Data | null | undefined): boolean {
  return error?.codexErrorInfo === 'unauthorized';
}

export class CodexChat extends AgentChat {
  private messages = new Map<string, Extract<ChatItem, { kind: 'assistant' }>>();
  private lastError: string | null = null;

  constructor(id: number) {
    super('codex', id);
  }

  protected handleEvent(event: Exclude<AgentChatEvent, { type: 'exit' }>): void {
    if (event.type !== 'notification') return;
    const params = event.params;
    if (event.method === 'item/started') this.handleItem(params.item as Data, false);
    else if (event.method === 'item/completed') this.handleItem(params.item as Data, true);
    else if (event.method === 'item/agentMessage/delta') this.handleDelta(params);
    else if (event.method === 'error') this.handleError(params);
    else if (event.method === 'turn/completed') this.handleTurnCompleted(params.turn as Data);
  }

  private handleItem(item: Data, completed: boolean): void {
    const id = String(item.id);
    if (item.type === 'agentMessage') {
      const message = this.messages.get(id) ?? this.push({ kind: 'assistant', text: '' });
      this.messages.set(id, message);
      if (completed || message.text === '') message.text = typeof item.text === 'string' ? item.text : message.text;
    } else if (item.type === 'mcpToolCall') {
      const tool = this.findTool(id) ?? this.push({ kind: 'tool', id, name: String(item.tool), input: item.arguments, result: null, isError: false });
      if (!completed) return;
      const error = item.error as Data | null;
      const result = item.result as Data | null;
      tool.isError = item.status === 'failed' || (error !== null && error !== undefined);
      tool.result = error ? String(error.message) : resultText(result?.content);
    }
  }

  private handleDelta(params: Data): void {
    const message = this.messages.get(String(params.itemId));
    if (message) message.text += String(params.delta);
  }

  private handleError(params: Data): void {
    if (params.willRetry === true) return;
    const error = params.error as Data | undefined;
    const message = String(error?.message ?? 'Codex ran into an error.');
    this.lastError = message;
    this.pushError(message, isUnauthorized(error));
  }

  private handleTurnCompleted(turn: Data): void {
    this.running = false;
    const error = turn.error as Data | null;
    if (turn.status === 'failed' && !this.interrupted) {
      const message = String(error?.message ?? 'Codex ran into an error.');
      if (message !== this.lastError) this.pushError(message, isUnauthorized(error));
    }
    this.lastError = null;
  }
}

export const claude = $state<{
  open: boolean;
  agent: Agent;
  settings: Record<Agent, AgentSettings>;
  chats: Record<Agent, AgentChat>;
}>({
  open: false,
  agent: 'claude-code',
  settings: {
    'claude-code': { model: 'default', effort: null, fastMode: false },
    codex: { model: null, effort: null, fastMode: false },
  },
  chats: { 'claude-code': new ClaudeChat(1), codex: new CodexChat(2) },
});

export function listenForAgentChatEvents(): () => void {
  return window.electron.onAgentChatEvent((agent, chatId, event) => {
    const chat = claude.chats[agent];
    if (chat.id === chatId) chat.handle(event);
  });
}
