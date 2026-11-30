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
  'You have no shell or file access here.',
  'Show data to the user in query and result tabs rather than in the chat: when an answer involves data, run the query or open the result tab so the user sees the query and its result there, and keep the chat to a short explanation of what the result shows. Only put a few values in the chat when they are the answer itself.',
  'When it makes the result clearer, use set_result_tab_filter_and_sort to filter and sort the result tab, for example to sort by the column the user asked about or to narrow it to the matching rows.',
  'When particular rows, columns or cells are what the user should look at, such as the outliers, the rows that answer the question or the column that explains it, highlight them in the result tab with set_result_tab_selection. A selection is one block, so filter or sort first to bring those rows together.',
  'When the user refers to rows or cells they selected, call list_tabs to see their selection.',
  'To look at rows that already exist in a table, a saved query or a result tab, use read_result instead of running a new query.',
  'Your database queries run read-only. When the user wants to change data, write the UPDATE, INSERT or DELETE, open it in a query tab with open_query_tab, and ask the user to review it and press Run. Never claim you changed the data yourself.',
  'Keep the Workspace tidy for the user: give the queries you create short, descriptive names, close the tabs you opened only for your own exploration while leaving open the ones that show the user the answer, and delete the queries you created that the user no longer needs.',
].join(' ');
