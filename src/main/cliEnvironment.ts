import {app} from 'electron';
import {reportError} from './errorReporting';
import {execFile, spawn, type ExecFileException, type SpawnOptions} from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import type {Readable, Writable} from 'node:stream';
import {agentScriptReady, runScriptCli, ScriptProcess} from './agentScript';

export type Cli = {file: string, args: string[], viaScript?: boolean};

export type Environment = {executable: Cli | null, path: string, needsPermission: boolean};

export interface CliProcess {
  readonly stdin: Writable | null
  readonly stdout: Readable | null
  readonly stderr: Readable | null
  readonly pid?: number
  readonly exitCode: number | null
  on(event: 'exit', listener: (code: number | null) => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
  once(event: 'exit', listener: (code: number | null) => void): unknown
  once(event: 'error', listener: (error: Error) => void): unknown
  kill(): boolean
}

export function run(file: string, args: string[], env: NodeJS.ProcessEnv = process.env): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, {timeout: 15000, env, windowsHide: true}, (error, stdout) => (error ? reject(Object.assign(error, {stdout})) : resolve(stdout)));
  });
}

// The script starts with launchd's environment, so it only gets the variables the app set on top of its own.
function scriptEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const changed = Object.entries(env).filter(([key, value]) => key !== 'PATH' && value !== undefined && value !== process.env[key]);
  return Object.fromEntries([...(process.env.SHELL ? [['SHELL', process.env.SHELL]] : []), ...changed]) as Record<string, string>;
}

export function runCli(cli: Cli, args: string[], env: NodeJS.ProcessEnv): Promise<string> {
  if (cli.viaScript) return runScriptCli(cli.file, [...cli.args, ...args], os.homedir(), scriptEnv(env));
  return run(cli.file, [...cli.args, ...args], env);
}

export function spawnCli(cli: Cli, args: string[], options: SpawnOptions): CliProcess {
  if (cli.viaScript) {
    const withStdin = Array.isArray(options.stdio) && options.stdio[0] === 'pipe';
    const cwd = typeof options.cwd === 'string' ? options.cwd : os.homedir();
    return new ScriptProcess(cli.file, [...cli.args, ...args], cwd, scriptEnv(options.env ?? process.env), withStdin);
  }
  return spawn(cli.file, [...cli.args, ...args], {...options, windowsHide: true});
}

// A CLI started through node, like an npm shim, runs the real program as a child of its own, and killing only node
// would leave that program running on Windows.
export function stopCli(child: CliProcess): void {
  if (process.platform === 'win32' && child.pid !== undefined && child.exitCode === null) {
    spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], {windowsHide: true});
  } else {
    child.kill();
  }
}

async function isFile(candidate: string): Promise<boolean> {
  return fs.stat(candidate).then((stat) => stat.isFile(), () => false);
}

let shellPath: Promise<string> | null = null;

// Apps opened from Finder don't get the PATH from the user's shell profile, so it's read from a login shell.
async function readLoginShellPath(): Promise<string> {
  if (process.platform === 'win32') return process.env.PATH ?? '';
  const marker = '__SUPERINTENDENT_PATH__';
  const {stdout, error} = await new Promise<{stdout: string, error: ExecFileException | null}>((resolve) => {
    const child = execFile(
      process.env.SHELL || '/bin/zsh',
      ['-ilc', `printf '${marker}%s${marker}' "$PATH"`],
      {timeout: 15000},
      (error, stdout) => resolve({stdout, error}),
    );
    child.stdin?.end();
  });
  // A shell profile that ends with a failing command makes the shell exit non-zero after it printed the PATH.
  const parts = stdout.split(marker);
  if (parts.length >= 3) return parts[1];
  if (error) {
    const reason = error.killed ? `killed by ${error.signal}` : `exit code ${error.code}`;
    reportError('Failed to read the login shell PATH', new Error(`Login shell failed: ${reason}`));
  }
  return process.env.PATH ?? '';
}

function loginShellPath(fresh: boolean): Promise<string> {
  if (fresh) shellPath = null;
  shellPath ??= readLoginShellPath();
  return shellPath;
}

async function findExecutable(searchPath: string, names: string[], extraFolders: string[]): Promise<string | null> {
  const folders = [...searchPath.split(path.delimiter).filter((folder) => folder !== ''), ...extraFolders];
  for (const folder of folders) {
    for (const name of names) {
      const candidate = path.join(folder, name);
      if (await isFile(candidate)) return candidate;
    }
  }
  return null;
}

const NODE_SCRIPT = /\.[cm]?js$/i;

async function nodeCli(script: string, searchPath: string, nextToScript: string): Promise<Cli | null> {
  const bundled = path.join(nextToScript, 'node.exe');
  const node = (await isFile(bundled)) ? bundled : await findExecutable(searchPath, ['node.exe'], []);
  return node === null ? null : {file: node, args: [script]};
}

// Windows can't start a .cmd without cmd.exe, whose quoting would mangle arguments like JSON. An npm shim only runs
// "%dp0%\<package script>" with node, so the script is run with node directly instead.
async function windowsCli(executable: string, searchPath: string): Promise<Cli | null> {
  const folder = path.dirname(executable);
  if (NODE_SCRIPT.test(executable)) return nodeCli(executable, searchPath, folder);
  if (!/\.cmd$/i.test(executable)) return {file: executable, args: []};
  const shim = await fs.readFile(executable, 'utf8').catch(() => '');
  const target = [...shim.matchAll(/"%dp0%\\([^"]+)"/gi)].map((match) => match[1]).filter((file) => !/(^|\\)node\.exe$/i.test(file)).pop();
  if (target === undefined) return null;
  const resolved = path.join(folder, target);
  if (NODE_SCRIPT.test(resolved)) return nodeCli(resolved, searchPath, folder);
  return /\.exe$/i.test(resolved) ? {file: resolved, args: []} : null;
}

export async function loadEnvironment(options: {e2eSwitch: string, names: string[], extraFolders: string[], fresh: boolean}): Promise<Environment> {
  if (process.mas) {
    const ready = await agentScriptReady();
    return {executable: ready ? {file: options.names[0], args: [], viaScript: true} : null, path: '', needsPermission: !ready};
  }
  const searchPath = await loginShellPath(options.fresh);
  const e2ePath = app.commandLine.getSwitchValue(options.e2eSwitch);
  const found = e2ePath
    ? ((await isFile(e2ePath)) ? e2ePath : null)
    : await findExecutable(searchPath, process.platform === 'win32' ? options.names.flatMap((name) => [`${name}.exe`, `${name}.cmd`]) : options.names, options.extraFolders);
  const executable = found === null ? null : process.platform === 'win32' ? await windowsCli(found, searchPath) : {file: found, args: []};
  const folders = [found ? path.dirname(found) : null, ...searchPath.split(path.delimiter)].filter((folder) => folder);
  return {executable, path: [...new Set(folders)].join(path.delimiter), needsPermission: false};
}

export function childEnv(env: Environment): NodeJS.ProcessEnv {
  return {...process.env, PATH: env.path};
}

export async function chatDirectory(): Promise<string> {
  const cwd = path.join(app.getPath('userData'), 'claude-chat');
  await fs.mkdir(cwd, {recursive: true});
  return cwd;
}

export const SYSTEM_PROMPT = [
  'You are running inside Superintendent, a desktop app for working with CSVs and databases.',
  'Use the superintendent MCP tools to look at and query the user\'s Workspace and saved databases, and to open query and result tabs for them.',
  'You have no shell or file access here.',
  'Show data to the user in query and result tabs rather than in the chat: when an answer involves data, run the query or open the result tab so the user sees the query and its result there, and keep the chat to a short explanation of what the result shows. Only put a few values in the chat when they are the answer itself.',
  'When it makes the result clearer, use set_result_tab_filter_and_sort to filter and sort the result tab, for example to sort by the column the user asked about or to narrow it to the matching rows.',
  'When particular rows, columns or cells are what the user should look at, such as the outliers, the rows that answer the question or the column that explains it, highlight them in the result tab with set_result_tab_selection. A selection is one block, so filter or sort first to bring those rows together.',
  'When a chart shows the answer better than rows do, such as a trend over time, a comparison across categories or a distribution, show it with set_result_tab_chart. Aggregate in the query first, or pivot the tab with set_result_tab_pivot, because the chart plots the rows as they are.',
  'When the user wants to break numbers down by one or two columns, such as revenue by region and month, or counts by status, pivot the result tab with set_result_tab_pivot. It shows the grid with totals, and the chart view charts the pivot.',
  'When the user refers to rows or cells they selected, call list_tabs to see their selection.',
  'To look at rows that already exist in a table, a saved query or a result tab, use read_result instead of running a new query.',
  'Your database queries run read-only. When the user wants to change data, write the UPDATE, INSERT or DELETE, open it in a query tab with open_query_tab, and ask the user to review it and press Run. Never claim you changed the data yourself.',
  'Present the answer cleanly: before you finish, call list_tabs and use close_tab to close the query tabs and result tabs that are unrelated to what you are showing the user, including the ones you opened for your own exploration and the ones left over from earlier questions, so that only the tabs that show the answer stay open. Never close a query tab that list_tabs marks as unsaved unless you opened it yourself, because closing it discards the user\'s edits. Leave the tabs that list_tabs marks as pinned open, and only unpin a tab when the user asks.',
  'Pin a result tab with set_tab_pinned when the user will want to keep it while the work goes on, such as a result they asked to keep, one that later questions build on, or one they will compare other results against. Don\'t pin every result.',
  'Keep the Workspace tidy for the user: give the queries you create short, descriptive names and delete the queries you created that the user no longer needs.',
].join(' ');
