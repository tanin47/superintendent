import {app, ipcMain, type WebContents} from 'electron';
import type {ChildProcess} from 'node:child_process';
import type {Agent, AgentChatEvent, AgentChatOptions, AgentModel, AgentStatus, AgentUsage} from '../common/agent';

export interface AgentBackend {
  status(fresh: boolean): Promise<AgentStatus>
  models(): Promise<AgentModel[]>
  usage(): Promise<AgentUsage>
  install(sender: WebContents): Promise<AgentStatus>
  logIn(sender: WebContents): Promise<AgentStatus>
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

export function sendChatEvent(sender: WebContents, agent: Agent, chatId: number, event: AgentChatEvent): void {
  if (!sender.isDestroyed()) sender.send('agent-chat-event', agent, chatId, event);
}

export function initializeAgents(backends: Record<Agent, AgentBackend>): void {
  ipcMain.handle('agent-status', (_event, agent: Agent, fresh: boolean) => backends[agent].status(fresh));
  ipcMain.handle('agent-models', (_event, agent: Agent) => backends[agent].models());
  ipcMain.handle('agent-usage', (_event, agent: Agent) => backends[agent].usage());
  ipcMain.handle('agent-install', (event, agent: Agent) => backends[agent].install(event.sender));
  ipcMain.handle('agent-log-in', (event, agent: Agent) => backends[agent].logIn(event.sender));
  ipcMain.handle('agent-chat-send', (event, agent: Agent, chatId: number, text: string, options: AgentChatOptions) => backends[agent].send(event.sender, chatId, text, options));
  ipcMain.handle('agent-chat-interrupt', (_event, agent: Agent, chatId: number) => backends[agent].interrupt(chatId));
  ipcMain.handle('agent-chat-close', (_event, agent: Agent, chatId: number) => backends[agent].close(chatId));
  app.on('will-quit', () => {
    for (const backend of Object.values(backends)) backend.closeAll();
  });
}
