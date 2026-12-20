import {dialog, type BrowserWindow} from 'electron';
import {EventEmitter} from 'node:events';
import {close} from 'node:fs';
import * as fs from 'node:fs/promises';
import * as net from 'node:net';
import * as path from 'node:path';
import {PassThrough} from 'node:stream';
import {reportError} from './errorReporting';
import {accessAgentScriptBookmark, loadAgentScriptBookmark, saveAgentScriptBookmark} from './machineStore';

type ScriptPipes = {stdin: number, stdout: number, stderr: number};

type AppScripts = {
  scriptsFolder(): string
  run(script: string, args: string[], onExit: (error: string | null) => void): ScriptPipes
};

const SCRIPT_NAME = 'run-agent.sh';
const EXIT_MARKER = '__SUPERINTENDENT_EXIT__';
const PID_MARKER = '__SUPERINTENDENT_PID__';
const PATH_MARKER = '__SUPERINTENDENT_PATH__';
const TIMEOUT_MS = 15000;

export const SCRIPT = `#!/bin/zsh
# Superintendent from the Mac App Store runs Claude Code and Codex CLI through this script, because its sandbox
# can't start them itself. The script only runs those two programs, and only stops the ones it started.
# Usage: ${SCRIPT_NAME} <folder> [NAME=value ...] -- <claude|codex> [arguments ...]
#        ${SCRIPT_NAME} stop <pid>

if [[ $1 == stop ]]; then
  [[ $2 == <-> ]] || exit 64
  parent=$(ps -o ppid= -p "$2" 2>/dev/null)
  [[ -n $parent ]] || exit 0
  if [[ $(ps -o command= -p "\${parent// /}") == "/bin/zsh $0 "* ]]; then
    kill -TERM -- "$2"
  fi
  exit 0
fi

finish() {
  printf '%s%d\\n' ${EXIT_MARKER} "$1" >&2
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

"$@" <&0 &
child=$!
printf '%s%d\\n' ${PID_MARKER} "$child" >&2
wait "$child"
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

function scriptArgs(cwd: string, env: Record<string, string>, name: string, args: string[]): string[] {
  return [cwd, ...Object.entries(env).map(([key, value]) => `${key}=${value}`), '--', name, ...args];
}

function closePipes(pipes: ScriptPipes): void {
  for (const fd of [pipes.stdin, pipes.stdout, pipes.stderr]) close(fd, () => {});
}

function stopScriptProcess(pid: number): void {
  try {
    closePipes(appScripts().run(scriptFile(), ['stop', String(pid)], () => {}));
  } catch (error) {
    reportError('Failed to stop the agent', error);
  }
}

const MARKER_LINE = new RegExp(`^(.*)(${PID_MARKER}|${EXIT_MARKER})(\\d+)$`);

// Stands in for a ChildProcess. The script reports the program's PID and exit code on stderr, which this takes out.
export class ScriptProcess extends EventEmitter {
  readonly stdin: net.Socket | null;
  readonly stdout: net.Socket;
  readonly stderr = new PassThrough();
  pid: number | undefined;
  exitCode: number | null = null;
  private stopRequested = false;
  private exited = false;

  constructor(name: string, args: string[], cwd: string, env: Record<string, string>, withStdin: boolean) {
    super();
    let taskError: string | null = null;
    let taskDone = (): void => {};
    const taskFinished = new Promise<void>((resolve) => {
      taskDone = resolve;
    });
    const pipes = appScripts().run(scriptFile(), scriptArgs(cwd, env, name, args), (error) => {
      taskError = error;
      taskDone();
    });

    if (withStdin) {
      this.stdin = new net.Socket({fd: pipes.stdin, readable: false, writable: true});
      this.stdin.on('error', () => {});
    } else {
      this.stdin = null;
      close(pipes.stdin, () => {});
    }
    this.stdout = new net.Socket({fd: pipes.stdout, readable: true, writable: false});
    this.stdout.on('error', () => {});
    const stderr = new net.Socket({fd: pipes.stderr, readable: true, writable: false});
    stderr.on('error', () => {});

    let partial = '';
    stderr.on('data', (chunk: Buffer) => {
      const lines = (partial + chunk.toString()).split('\n');
      partial = lines.pop()!;
      for (const line of lines) this.readStderrLine(line);
    });
    const stdoutClosed = new Promise((resolve) => this.stdout.once('close', resolve));
    const stderrClosed = new Promise((resolve) => stderr.once('close', resolve));
    void Promise.all([stdoutClosed, stderrClosed, taskFinished]).then(() => {
      if (partial !== '') this.readStderrLine(partial, false);
      this.stderr.end();
      this.exited = true;
      setImmediate(() => {
        if (this.exitCode === null && taskError !== null) this.emit('error', new Error(taskError));
        else this.emit('exit', this.exitCode);
      });
    });
  }

  kill(): boolean {
    if (this.exited) return false;
    this.stdin?.end();
    if (this.pid === undefined) this.stopRequested = true;
    else stopScriptProcess(this.pid);
    return true;
  }

  private readStderrLine(line: string, complete = true): void {
    const match = line.match(MARKER_LINE);
    if (match === null) {
      this.stderr.write(complete ? `${line}\n` : line);
      return;
    }
    if (match[1] !== '') this.stderr.write(match[1]);
    const value = Number(match[3]);
    if (match[2] === EXIT_MARKER) {
      this.exitCode = value;
    } else {
      this.pid = value;
      if (this.stopRequested) stopScriptProcess(value);
    }
  }
}

export function runScriptCli(name: string, args: string[], cwd: string, env: Record<string, string>): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = new ScriptProcess(name, args, cwd, env, false);
    let output = '';
    let errors = '';
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      errors += chunk.toString();
    });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`${name} didn't finish in ${TIMEOUT_MS / 1000} seconds.`));
    }, TIMEOUT_MS);
    child.once('error', (error: Error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', (code: number | null) => {
      clearTimeout(timer);
      if (code === 0) resolve(output);
      else reject(Object.assign(new Error(errors.trim() || `${name} exited with code ${code}.`), {stdout: output}));
    });
  });
}
