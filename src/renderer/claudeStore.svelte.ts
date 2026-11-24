import type { ClaudeChatEvent, ClaudeChatOptions, ClaudeCodeStatus, ClaudeModel } from '../common/claudeCode';

export type ChatItem =
  | { kind: 'user'; text: string }
  | { kind: 'assistant'; text: string }
  | { kind: 'tool'; id: string; name: string; input: unknown; result: string | null; isError: boolean }
  | { kind: 'error'; text: string };

type Data = Record<string, unknown>;

const MCP_PREFIX = 'mcp__superintendent__';

export type Agent = 'claude-code' | 'codex';

export const AGENTS: { value: Agent; label: string }[] = [
  { value: 'claude-code', label: 'Claude Code' },
  { value: 'codex', label: 'Codex CLI' },
];

export const EFFORT_LABELS: Record<string, { long: string; short: string }> = {
  low: { long: 'Low', short: 'Low' },
  medium: { long: 'Medium', short: 'Med' },
  high: { long: 'High', short: 'High' },
  xhigh: { long: 'Extra high', short: 'XHigh' },
  max: { long: 'Max', short: 'Max' },
};

export const claudeCode = $state<{
  status: ClaudeCodeStatus | null;
  error: string | null;
  models: ClaudeModel[] | null;
  modelsError: string | null;
}>({ status: null, error: null, models: null, modelsError: null });

function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

export async function loadClaudeModels(): Promise<void> {
  try {
    claudeCode.models = await window.electron.getClaudeCodeModels();
    claudeCode.modelsError = null;
  } catch (error) {
    claudeCode.modelsError = errorMessage(error);
  }
}

export function modelName(model: ClaudeModel, models: ClaudeModel[]): string {
  if (model.value !== 'default') return model.displayName;
  const resolved = models.find((other) => other.value !== 'default' && other.resolvedModel !== null && other.resolvedModel === model.resolvedModel);
  return resolved?.displayName ?? (model.description.split(' · ')[0] || 'Default');
}

export function modelLabel(model: ClaudeModel, models: ClaudeModel[]): string {
  return model.value === 'default' ? `Default (${modelName(model, models)})` : model.displayName;
}

export function selectedClaudeModel(): ClaudeModel | null {
  return claudeCode.models?.find((model) => model.value === claude.model) ?? null;
}

export function claudeChatOptions(): ClaudeChatOptions {
  const model = selectedClaudeModel();
  return {
    model: claude.model,
    effort: claude.effort !== null && (model?.effortLevels ?? []).includes(claude.effort) ? claude.effort : null,
    fastMode: claude.fastMode && (model?.supportsFastMode ?? false),
  };
}

export async function refreshClaudeCodeStatus(fresh = false): Promise<ClaudeCodeStatus> {
  try {
    claudeCode.status = await window.electron.getClaudeCodeStatus(fresh);
    claudeCode.error = null;
    return claudeCode.status;
  } catch (error) {
    claudeCode.error = errorMessage(error);
    throw error;
  }
}

export function isClaudeCodeReady(status: ClaudeCodeStatus | null): boolean {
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

export class ClaudeChat {
  items = $state<ChatItem[]>([]);
  running = $state(false);
  private blocks = new Map<number, ChatItem>();
  private interrupted = false;

  constructor(readonly id: number) {}

  async send(text: string, options: ClaudeChatOptions): Promise<void> {
    this.items.push({ kind: 'user', text });
    this.running = true;
    this.interrupted = false;
    try {
      await window.electron.sendClaudeChat(this.id, text, options);
    } catch (error) {
      this.running = false;
      this.items.push({ kind: 'error', text: error instanceof Error ? error.message : String(error) });
    }
  }

  stop(): void {
    this.interrupted = true;
    void window.electron.interruptClaudeChat(this.id);
  }

  handle(event: ClaudeChatEvent): void {
    if (event.type === 'exit') {
      if (this.running && !this.interrupted && event.code !== 0) {
        this.items.push({ kind: 'error', text: event.error ?? `Claude Code stopped unexpectedly (exit code ${event.code}).` });
      }
      this.running = false;
      return;
    }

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
      this.items.push(item);
      this.blocks.set(event.index as number, this.items[this.items.length - 1]);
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
    this.items.push({ kind: 'error', text: (typeof data.result === 'string' && data.result) || errors || 'Claude Code ran into an error.' });
  }

  private findTool(id: string): Extract<ChatItem, { kind: 'tool' }> | undefined {
    return this.items.find((item): item is Extract<ChatItem, { kind: 'tool' }> => item.kind === 'tool' && item.id === id);
  }
}

export const claude = $state<{ open: boolean; agent: Agent; model: string; effort: string | null; fastMode: boolean; chat: ClaudeChat }>({
  open: false,
  agent: 'claude-code',
  model: 'default',
  effort: null,
  fastMode: false,
  chat: new ClaudeChat(1),
});

export function listenForClaudeChatEvents(): () => void {
  return window.electron.onClaudeChatEvent((chatId, event) => {
    if (claude.chat.id === chatId) claude.chat.handle(event);
  });
}
