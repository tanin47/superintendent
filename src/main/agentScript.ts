import {dialog, type BrowserWindow} from 'electron';
import {close} from 'node:fs';
import * as fs from 'node:fs/promises';
import * as net from 'node:net';
import * as path from 'node:path';
import {reportError} from './errorReporting';
import {accessAgentScriptBookmark, loadAgentScriptBookmark, saveAgentScriptBookmark} from './machineStore';

type ScriptPipes = {stdin: number, stdout: number, stderr: number};

type AppScripts = {
  scriptsFolder(): string
  run(script: string, args: string[], onExit: (error: string | null) => void): ScriptPipes
};

const SCRIPT_NAME = 'run-agent.sh';
const EXIT_MARKER = '__SUPERINTENDENT_EXIT__';
const PATH_MARKER = '__SUPERINTENDENT_PATH__';
const TIMEOUT_MS = 15000;

export const SCRIPT = `#!/bin/zsh
# Superintendent from the Mac App Store runs Claude Code and Codex CLI through this script, because its sandbox
# can't start them itself. The script only runs those two programs.
# Usage: ${SCRIPT_NAME} <folder> [NAME=value ...] -- <claude|codex> [arguments ...]

finish() {
  printf '\\n%s%d\\n' ${EXIT_MARKER} "$1" >&2
  exit "$1"
}

cd -- "$1" || finish 1
shift
while [[ $# -gt 0 && $1 != -- ]]; do
  export -- "$1"
  shift
done
shift

login_path=$("\${SHELL:-/bin/zsh}" -ilc 'printf "${PATH_MARKER}%s${PATH_MARKER}" "$PATH"' </dev/null 2>/dev/null)
if [[ $login_path == *${PATH_MARKER}*${PATH_MARKER}* ]]; then
  login_path=\${login_path#*${PATH_MARKER}}
  PATH=\${login_path%%${PATH_MARKER}*}:$PATH
fi
export PATH=$PATH:$HOME/.local/bin:$HOME/.claude/local:/opt/homebrew/bin:/usr/local/bin

case $1 in
  claude|codex) ;;
  *) print -u2 -r -- "This script only runs claude and codex."; finish 64 ;;
esac
whence -p -- "$1" >/dev/null || { print -u2 -r -- "$1 isn't installed."; finish 127 }

"$@"
finish $?
`;

let addon: AppScripts | null = null;

function appScripts(): AppScripts {
  if (addon === null) {
    const module = {exports: {} as AppScripts};
    const file = path.join(__dirname, 'native_modules', 'appScripts.dylib').replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
    process.dlopen(module, file);
    addon = module.exports;
  }
  return addon;
}

function scriptsFolder(): string {
  return appScripts().scriptsFolder();
}

function scriptFile(): string {
  return path.join(scriptsFolder(), SCRIPT_NAME);
}

async function writeScript(): Promise<void> {
  const file = scriptFile();
  await fs.writeFile(file, SCRIPT);
  await fs.chmod(file, 0o755);
}

// The sandbox can read the Application Scripts folder but only write to it with the access the user granted.
export async function agentScriptReady(): Promise<boolean> {
  if ((await fs.readFile(scriptFile(), 'utf8').catch(() => null)) === SCRIPT) return true;
  const bookmark = await loadAgentScriptBookmark();
  if (bookmark === undefined) return false;
  accessAgentScriptBookmark(bookmark);
  try {
    await writeScript();
    return true;
  } catch (error) {
    reportError('Failed to update the agent script', error);
    return false;
  }
}

export async function installAgentScript(window: BrowserWindow | null): Promise<boolean> {
  const folder = scriptsFolder();
  const options: Electron.OpenDialogOptions = {
    defaultPath: folder,
    properties: ['openDirectory', 'createDirectory'],
    message: 'Superintendent needs to add a script to this folder to run Claude Code and Codex CLI. Click Allow to let it.',
    buttonLabel: 'Allow',
    securityScopedBookmarks: true,
  };
  const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
  if (result.canceled || result.filePaths.length === 0) return false;
  if (path.resolve(result.filePaths[0]) !== path.resolve(folder)) throw new Error(`Choose the folder ${folder}.`);
  const bookmark = result.bookmarks?.[0];
  if (bookmark) await saveAgentScriptBookmark(bookmark);
  await writeScript();
  return true;
}

function readAll(fd: number): {socket: net.Socket, text: Promise<string>} {
  const socket = new net.Socket({fd, readable: true, writable: false});
  const chunks: Buffer[] = [];
  socket.on('data', (chunk: Buffer) => chunks.push(chunk));
  const text = new Promise<string>((resolve) => socket.once('close', () => resolve(Buffer.concat(chunks).toString())));
  return {socket, text};
}

function exitCode(stderr: string): {code: number | null, stderr: string} {
  const match = stderr.match(new RegExp(`\\n?${EXIT_MARKER}(\\d+)\\n?$`));
  if (match === null) return {code: null, stderr};
  return {code: Number(match[1]), stderr: stderr.slice(0, match.index)};
}

function scriptArgs(cwd: string, env: Record<string, string>, name: string, args: string[]): string[] {
  return [cwd, ...Object.entries(env).map(([key, value]) => `${key}=${value}`), '--', name, ...args];
}

export function runScriptCli(name: string, args: string[], cwd: string, env: Record<string, string>): Promise<string> {
  return new Promise((resolve, reject) => {
    let exitError: string | null = null;
    let onExit = (): void => {};
    const exited = new Promise<void>((resolveExit) => {
      onExit = resolveExit;
    });
    const pipes = appScripts().run(scriptFile(), scriptArgs(cwd, env, name, args), (error) => {
      exitError = error;
      onExit();
    });
    close(pipes.stdin, () => {});
    const stdout = readAll(pipes.stdout);
    const stderr = readAll(pipes.stderr);
    const timer = setTimeout(() => {
      stdout.socket.destroy();
      stderr.socket.destroy();
      reject(new Error(`${name} didn't finish in ${TIMEOUT_MS / 1000} seconds.`));
    }, TIMEOUT_MS);
    void Promise.all([stdout.text, stderr.text, exited]).then(([output, errors]) => {
      clearTimeout(timer);
      const result = exitCode(errors);
      if (result.code === 0) resolve(output);
      else reject(new Error(result.stderr.trim() || exitError || `${name} exited with code ${result.code}.`));
    });
  });
}
