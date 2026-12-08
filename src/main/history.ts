import {app} from 'electron';
import {reportError} from './errorReporting';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type {HistoryChange, HistoryEntry} from '../common/types';
import {applyHistoryChange} from '../common/history';

function filePath(): string {
  // End-to-end tests run in parallel, so each worker passes its own file.
  const e2eFile = app.commandLine.getSwitchValue('e2e-history-file');
  return e2eFile || path.join(app.getPath('userData'), 'history.json');
}

let entries: Promise<HistoryEntry[]> | null = null;
let changing: Promise<void> = Promise.resolve();

async function readEntries(): Promise<HistoryEntry[]> {
  try {
    const content = JSON.parse(await fs.readFile(filePath(), 'utf8'));
    return Array.isArray(content.entries) ? content.entries : [];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') reportError('Failed to read the query history', error);
    return [];
  }
}

export function loadHistory(): Promise<HistoryEntry[]> {
  entries ??= readEntries();
  return entries;
}

export function changeHistory(change: HistoryChange): Promise<void> {
  changing = changing.catch(() => undefined).then(async () => {
    const next = applyHistoryChange(await loadHistory(), change);
    entries = Promise.resolve(next);
    const target = filePath();
    const temp = `${target}.tmp`;
    await fs.mkdir(path.dirname(target), {recursive: true});
    await fs.writeFile(temp, JSON.stringify({version: 1, entries: next}));
    await fs.rename(temp, target);
  });
  return changing;
}
