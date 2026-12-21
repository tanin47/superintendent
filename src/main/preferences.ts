import {app} from 'electron';
import {reportError} from './errorReporting';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {EDITOR_KEYMAPS, type EditorKeymap, type Preferences} from '../common/types';

const EMPTY: Preferences = {importDelimiter: null, exportDelimiter: null, keymap: 'normal', reportEmail: null};

function filePath(): string {
  // End-to-end tests run in parallel, so each worker passes its own file.
  const e2eFile = app.commandLine.getSwitchValue('e2e-preferences-file');
  return e2eFile || path.join(app.getPath('userData'), 'preferences.json');
}

function toKeymap(content: {keymap?: unknown, vimMode?: unknown}): EditorKeymap {
  if (EDITOR_KEYMAPS.includes(content.keymap as EditorKeymap)) return content.keymap as EditorKeymap;
  return content.vimMode === true ? 'vim' : 'normal';
}

let writing: Promise<void> = Promise.resolve();

export function savePreferences(preferences: Preferences): Promise<void> {
  writing = writing.catch(() => undefined).then(async () => {
    const target = filePath();
    const temp = `${target}.tmp`;
    await fs.mkdir(path.dirname(target), {recursive: true});
    await fs.writeFile(temp, JSON.stringify({version: 1, ...preferences}, null, 2));
    await fs.rename(temp, target);
  });
  return writing;
}

export async function loadPreferences(): Promise<Preferences> {
  try {
    const content = JSON.parse(await fs.readFile(filePath(), 'utf8'));
    return {importDelimiter: content.importDelimiter ?? null, exportDelimiter: content.exportDelimiter ?? null, keymap: toKeymap(content), reportEmail: typeof content.reportEmail === 'string' ? content.reportEmail : null};
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') reportError('Failed to read the preferences', error);
    return EMPTY;
  }
}
