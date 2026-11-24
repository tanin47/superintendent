import type { ClaudeChatEvent, ClaudeCodeStatus } from '../common/claudeCode';

export type ChatItem =
  | { kind: 'user'; text: string }
  | { kind: 'assistant'; text: string }
  | { kind: 'tool'; id: string; name: string; input: unknown; result: string | null; isError: boolean }
  | { kind: 'error'; text: string };

type Data = Record<string, unknown>;

const MCP_PREFIX = 'mcp__superintendent__';

export const claudeCode = $state<{ status: ClaudeCodeStatus | null }>({ status: null });

export async function refreshClaudeCodeStatus(fresh = false): Promise<ClaudeCodeStatus> {
  claudeCode.status = await window.electron.getClaudeCodeStatus(fresh);
  return claudeCode.status;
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

  async send(text: string): Promise<void> {
    this.items.push({ kind: 'user', text });
    this.running = true;
    this.interrupted = false;
    try {
      await window.electron.sendClaudeChat(this.id, text);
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

let nextChatId = 1;

export const claude = $state<{ open: boolean; chat: ClaudeChat }>({ open: false, chat: new ClaudeChat(nextChatId++) });

export function startNewClaudeChat(): void {
  void window.electron.closeClaudeChat(claude.chat.id);
  claude.chat = new ClaudeChat(nextChatId++);
}

export function listenForClaudeChatEvents(): () => void {
  return window.electron.onClaudeChatEvent((chatId, event) => {
    if (claude.chat.id === chatId) claude.chat.handle(event);
  });
}
