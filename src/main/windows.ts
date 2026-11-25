import {BrowserWindow, type WebContents} from 'electron';
import type {DatabaseApi} from './databaseApi';
import type {SavedDatabase} from '../common/types';

export type AppWindow = {
  window: BrowserWindow
  webContents: WebContents
  databaseApi: DatabaseApi
  projectPath: string | null
  dirty: boolean
  startupDatabases: SavedDatabase[]
  pendingPaths: string[]
  listening: boolean
}

const windows: AppWindow[] = [];

export function addWindow(entry: AppWindow): void {
  windows.push(entry);
  entry.window.on('focus', () => {
    const index = windows.indexOf(entry);
    if (index > 0) windows.unshift(...windows.splice(index, 1));
  });
}

export function removeWindow(entry: AppWindow): void {
  const index = windows.indexOf(entry);
  if (index >= 0) windows.splice(index, 1);
}

export function allWindows(): AppWindow[] {
  return [...windows];
}

export function windowFor(sender: WebContents): AppWindow | null {
  return windows.find((entry) => entry.webContents === sender) ?? null;
}

export function windowById(id: number): AppWindow | null {
  return windows.find((entry) => entry.window.id === id) ?? null;
}

export function lastFocusedWindow(): AppWindow | null {
  const focused = BrowserWindow.getFocusedWindow();
  return windows.find((entry) => entry.window === focused) ?? windows[0] ?? null;
}

export function bringToFront(entry: AppWindow): void {
  if (entry.window.isMinimized()) entry.window.restore();
  entry.window.show();
  entry.window.focus();
}
