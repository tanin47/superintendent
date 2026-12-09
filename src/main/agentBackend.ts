import {app, BrowserWindow, ipcMain, type WebContents} from 'electron';
import type {ChildProcess} from 'node:child_process';
import type {Agent, AgentChatEvent, AgentChatOptions, AgentModel, AgentStatus, AgentUsage} from '../common/agent';
import {installAgentScript} from './agentScript';

export interface AgentBackend {
  status(fresh: boolean): Promise<AgentStatus>
  models(): Promise<AgentModel[]>
  usage(): Promise<AgentUsage>
  logIn(sender: WebContents): Promise<AgentStatus>
  logOut(): Promise<AgentStatus>
  send(sender: WebContents, chatId: number, text: string, options: AgentChatOptions): Promise<void>
  interrupt(chatId: number): void | Promise<void>
  close(chatId: number): void
  closeAll(): void
}

export function streamOutput(child: ChildProcess, sender: WebContents): void {
  const send = (chunk: Buffer): void => {
    if (!sender.isDestroyed()) sender.send('agent-setup-output', chunk.toString());
  };
  child.stdout?.on('data', send);
  child.stderr?.on('data', send);
}

export function waitForExit(child: ChildProcess): Promise<void> {
  return new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code) => (code === 0 ? resolve() : reject(new Error(`It exited with code ${code}.`))));
  });
}

type ChatOwner = {sender: WebContents, chatId: number};

// Each window numbers its chats from zero, so the backends get ids that are unique across windows.
const chatIds = new Map<string, number>();
const chatOwners = new Map<number, ChatOwner>();
let nextChatId = 0;

function chatKey(sender: WebContents, chatId: number): string {
  return `${sender.id}:${chatId}`;
}

function globalChatId(sender: WebContents, chatId: number): number {
  const key = chatKey(sender, chatId);
  let id = chatIds.get(key);
  if (id === undefined) {
    id = nextChatId++;
    chatIds.set(key, id);
    chatOwners.set(id, {sender, chatId});
    sender.once('destroyed', () => forgetChat(sender, chatId));
  }
  return id;
}

function forgetChat(sender: WebContents, chatId: number): void {
  const key = chatKey(sender, chatId);
  const id = chatIds.get(key);
  if (id === undefined) return;
  chatIds.delete(key);
  chatOwners.delete(id);
}

export function sendChatEvent(sender: WebContents, agent: Agent, chatId: number, event: AgentChatEvent): void {
  const owner = chatOwners.get(chatId);
  if (owner && owner.sender === sender && !sender.isDestroyed()) sender.send('agent-chat-event', agent, owner.chatId, event);
}

export function initializeAgents(backends: Record<Agent, AgentBackend>): void {
  ipcMain.handle('agent-status', (_event, agent: Agent, fresh: boolean) => backends[agent].status(fresh));
  ipcMain.handle('agent-models', (_event, agent: Agent) => backends[agent].models());
  ipcMain.handle('agent-usage', (_event, agent: Agent) => backends[agent].usage());
  ipcMain.handle('agent-install-script', (event) => installAgentScript(BrowserWindow.fromWebContents(event.sender)));
  ipcMain.handle('agent-log-in', (event, agent: Agent) => backends[agent].logIn(event.sender));
  ipcMain.handle('agent-log-out', (_event, agent: Agent) => backends[agent].logOut());
  ipcMain.handle('agent-chat-send', (event, agent: Agent, chatId: number, text: string, options: AgentChatOptions) =>
    backends[agent].send(event.sender, globalChatId(event.sender, chatId), text, options));
  ipcMain.handle('agent-chat-interrupt', (event, agent: Agent, chatId: number) => {
    const id = chatIds.get(chatKey(event.sender, chatId));
    if (id !== undefined) return backends[agent].interrupt(id);
  });
  ipcMain.handle('agent-chat-close', (event, agent: Agent, chatId: number) => {
    const id = chatIds.get(chatKey(event.sender, chatId));
    if (id === undefined) return;
    backends[agent].close(id);
    forgetChat(event.sender, chatId);
  });
  app.on('will-quit', () => {
    for (const backend of Object.values(backends)) backend.closeAll();
  });
}
