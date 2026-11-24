import {app} from 'electron';
import {execFile} from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

export type Environment = {executable: string | null, path: string};

export function run(file: string, args: string[], env: NodeJS.ProcessEnv = process.env): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, {timeout: 15000, env}, (error, stdout) => (error ? reject(error) : resolve(stdout)));
  });
}

async function isFile(candidate: string): Promise<boolean> {
  return fs.stat(candidate).then((stat) => stat.isFile(), () => false);
}

let shellPath: Promise<string> | null = null;

// Apps opened from Finder don't get the PATH from the user's shell profile, so it's read from a login shell.
async function readLoginShellPath(): Promise<string> {
  if (process.platform === 'win32') return process.env.PATH ?? '';
  const marker = '__SUPERINTENDENT_PATH__';
  try {
    const output = await run(process.env.SHELL || '/bin/zsh', ['-ilc', `printf '${marker}%s${marker}' "$PATH"`]);
    return output.split(marker)[1] ?? process.env.PATH ?? '';
  } catch {
    return process.env.PATH ?? '';
  }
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

export async function loadEnvironment(options: {e2eSwitch: string, names: string[], extraFolders: string[], fresh: boolean}): Promise<Environment> {
  const searchPath = await loginShellPath(options.fresh);
  const e2ePath = app.commandLine.getSwitchValue(options.e2eSwitch);
  const executable = e2ePath
    ? ((await isFile(e2ePath)) ? e2ePath : null)
    : await findExecutable(searchPath, process.platform === 'win32' ? options.names.flatMap((name) => [`${name}.exe`, `${name}.cmd`]) : options.names, options.extraFolders);
  const folders = [executable ? path.dirname(executable) : null, ...searchPath.split(path.delimiter)].filter((folder) => folder);
  return {executable, path: [...new Set(folders)].join(path.delimiter)};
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
  'You have no shell or file access here. Prefer running a query and opening its result tab over pasting many rows into the chat.',
].join(' ');
