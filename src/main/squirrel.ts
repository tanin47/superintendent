import {spawn, spawnSync} from 'node:child_process';
import * as path from 'node:path';
import {PROJECT_EXTENSION} from '../common/types';

const PROG_ID = 'Superintendent.Project';
const CLASSES = 'HKCU\\Software\\Classes';

function reg(args: string[]): void {
  spawnSync('reg.exe', args, {windowsHide: true});
}

function setDefault(key: string, value: string): void {
  reg(['add', `${CLASSES}\\${key}`, '/ve', '/d', value, '/f']);
}

// Squirrel installs each version in its own app-x.y.z folder and keeps a launcher with the same name in the folder
// above, which runs the newest version. Registering the launcher keeps the file association working across updates.
function registerFileAssociation(): void {
  const launcher = path.resolve(path.dirname(process.execPath), '..', path.basename(process.execPath));
  setDefault(`.${PROJECT_EXTENSION}`, PROG_ID);
  setDefault(PROG_ID, 'Superintendent Project');
  setDefault(`${PROG_ID}\\DefaultIcon`, `"${launcher}",0`);
  setDefault(`${PROG_ID}\\shell\\open\\command`, `"${launcher}" "%1"`);
}

function unregisterFileAssociation(): void {
  reg(['delete', `${CLASSES}\\.${PROJECT_EXTENSION}`, '/f']);
  reg(['delete', `${CLASSES}\\${PROG_ID}`, '/f']);
}

function updateShortcuts(action: 'createShortcut' | 'removeShortcut'): void {
  const updateExe = path.resolve(path.dirname(process.execPath), '..', 'Update.exe');
  spawn(updateExe, [`--${action}=${path.basename(process.execPath)}`], {detached: true, windowsHide: true}).unref();
}

// Squirrel.Windows runs the app with one of these flags while installing, updating or uninstalling it, and the app
// has to quit right after handling it.
export function handleSquirrelEvent(): boolean {
  if (process.platform !== 'win32') return false;
  switch (process.argv[1]) {
    case '--squirrel-install':
    case '--squirrel-updated':
      registerFileAssociation();
      updateShortcuts('createShortcut');
      return true;
    case '--squirrel-uninstall':
      unregisterFileAssociation();
      updateShortcuts('removeShortcut');
      return true;
    case '--squirrel-obsolete':
      return true;
    default:
      return false;
  }
}
