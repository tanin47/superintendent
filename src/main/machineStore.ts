import {app, safeStorage} from 'electron';
import {reportError} from './errorReporting';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {isSqliteConnection, type DatabaseConnection, type SavedDatabase, type SqliteConnectionConfig} from '../common/types';

type Connection = {[key: string]: unknown};

type StoredValues = {[key: string]: unknown};

type MachineFile = {version: 1, openProjects: string[], recentProjects: string[], projectBookmarks: {[path: string]: string}, databases: {[id: string]: StoredValues}, updateReminder?: UpdateReminder, agentScriptBookmark?: string, usage?: Usage, starReminderDismissed?: boolean};

export type UpdateReminder = {version: string, at: number};

type Usage = {days: number, lastDay: string};

const STAR_REMINDER_DAYS = 3;

// Passwords and SQLite bookmarks belong to this computer, so project files leave them out and this file keeps them.
function machineFilePath(): string {
  // End-to-end tests run in parallel, so each worker passes its own file.
  const e2eFile = app.commandLine.getSwitchValue('e2e-machine-file');
  return e2eFile || path.join(app.getPath('userData'), 'machine.json');
}

function machineKeys(connection: Connection): string[] {
  if ('file' in connection) return ['bookmark'];
  return connection.kind === 'snowflake' ? ['token', 'privateKey', 'passphrase'] : ['password'];
}

function isSecretKey(key: string): boolean {
  return key !== 'bookmark';
}

function encryptedKey(key: string): string {
  return `encrypted${key[0].toUpperCase()}${key.slice(1)}`;
}

async function encryptValues(values: {[key: string]: string}, canEncrypt: boolean): Promise<StoredValues> {
  const stored: StoredValues = {};
  for (const [key, value] of Object.entries(values)) {
    if (canEncrypt) stored[encryptedKey(key)] = (await safeStorage.encryptStringAsync(value)).toString('base64');
    else stored[key] = value;
  }
  return stored;
}

async function decryptValues(stored: StoredValues, keys: string[], label: string): Promise<{values: {[key: string]: string}, shouldReEncrypt: boolean}> {
  const values: {[key: string]: string} = {};
  let shouldReEncrypt = false;
  for (const key of keys) {
    const encrypted = stored[encryptedKey(key)];
    if (typeof encrypted !== 'string') {
      if (typeof stored[key] === 'string') {
        values[key] = stored[key];
        shouldReEncrypt = true;
      }
      continue;
    }
    try {
      const decrypted = await safeStorage.decryptStringAsync(Buffer.from(encrypted, 'base64'));
      values[key] = decrypted.result;
      shouldReEncrypt ||= decrypted.shouldReEncrypt;
    } catch (error) {
      reportError(`Failed to decrypt the ${key}`, error);
    }
  }
  return {values, shouldReEncrypt};
}

function valuesOf(connection: Connection): {[key: string]: string} {
  return Object.fromEntries(
    machineKeys(connection)
      .filter((key) => typeof connection[key] === 'string')
      .map((key) => [key, connection[key] as string]),
  );
}

function withValues(database: SavedDatabase, values: {[key: string]: string}): SavedDatabase {
  const connection: Connection = {...database.connection};
  for (const key of machineKeys(connection)) {
    if (values[key] !== undefined) connection[key] = values[key];
    else if (isSecretKey(key)) connection[key] = '';
    else delete connection[key];
  }
  return {...database, connection: connection as unknown as DatabaseConnection};
}

let writing: Promise<void> = Promise.resolve();

function readStrings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function readBookmarks(value: unknown): {[path: string]: string} {
  if (typeof value !== 'object' || value === null) return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
}

// Before multiple windows, the file kept only the last project as lastProject.
function readOpenProjects(content: {openProjects?: unknown, lastProject?: unknown}): string[] {
  if (Array.isArray(content.openProjects)) return readStrings(content.openProjects);
  return typeof content.lastProject === 'string' ? [content.lastProject] : [];
}

function readUpdateReminder(value: unknown): UpdateReminder | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const {version, at} = value as {version?: unknown, at?: unknown};
  return typeof version === 'string' && typeof at === 'number' ? {version, at} : undefined;
}

function readUsage(value: unknown): Usage | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const {days, lastDay} = value as {days?: unknown, lastDay?: unknown};
  return typeof days === 'number' && typeof lastDay === 'string' ? {days, lastDay} : undefined;
}

async function readMachineFile(): Promise<MachineFile> {
  try {
    const content = JSON.parse(await fs.readFile(machineFilePath(), 'utf8'));
    return {
      version: 1,
      openProjects: readOpenProjects(content),
      recentProjects: readStrings(content.recentProjects),
      projectBookmarks: readBookmarks(content.projectBookmarks),
      databases: content.databases ?? {},
      updateReminder: readUpdateReminder(content.updateReminder),
      agentScriptBookmark: typeof content.agentScriptBookmark === 'string' ? content.agentScriptBookmark : undefined,
      usage: readUsage(content.usage),
      starReminderDismissed: content.starReminderDismissed === true,
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') reportError('Failed to read the machine settings', error);
    return {version: 1, openProjects: [], recentProjects: [], projectBookmarks: {}, databases: {}};
  }
}

async function readSettled(): Promise<MachineFile> {
  await writing.catch(() => undefined);
  return readMachineFile();
}

function updateMachineFile(change: (file: MachineFile) => Promise<void> | void): Promise<void> {
  writing = writing.catch(() => undefined).then(async () => {
    const file = await readMachineFile();
    await change(file);
    const target = machineFilePath();
    const temp = `${target}.tmp`;
    await fs.mkdir(path.dirname(target), {recursive: true});
    await fs.writeFile(temp, JSON.stringify(file, null, 2), {mode: 0o600});
    await fs.rename(temp, target);
  });
  return writing;
}

export function storeDatabaseSecrets(databases: SavedDatabase[]): Promise<void> {
  return updateMachineFile(async (file) => {
    const canEncrypt = await safeStorage.isAsyncEncryptionAvailable();
    for (const database of databases) {
      file.databases[database.id] = await encryptValues(valuesOf(database.connection as unknown as Connection), canEncrypt);
    }
  });
}

export function stripDatabaseSecrets(database: SavedDatabase): SavedDatabase {
  const connection: Connection = {...database.connection};
  for (const key of machineKeys(connection)) delete connection[key];
  return {...database, connection: connection as unknown as DatabaseConnection};
}

export async function fillDatabaseSecrets(databases: SavedDatabase[]): Promise<SavedDatabase[]> {
  const file = await readSettled();
  const results = await Promise.all(databases.map(async (database) => {
    const stored = file.databases[database.id] ?? {};
    const {values, shouldReEncrypt} = await decryptValues(stored, machineKeys(database.connection as unknown as Connection), database.name);
    return {database: withValues(database, values), shouldReEncrypt};
  }));
  const filled = results.map((result) => result.database);
  accessBookmarks(filled);
  if (results.some((result) => result.shouldReEncrypt) && await safeStorage.isAsyncEncryptionAvailable()) {
    void storeDatabaseSecrets(filled).catch((error) => reportError('Failed to re-encrypt the database passwords', error));
  }
  return filled;
}

export async function allSecretValues(): Promise<string[]> {
  const file = await readSettled();
  const stored = await Promise.all(Object.entries(file.databases).map(async ([id, values]) => {
    const keys = Object.keys(values).map((key) => key.replace(/^encrypted(.)/, (_, first: string) => first.toLowerCase())).filter(isSecretKey);
    return Object.values((await decryptValues(values, keys, id)).values);
  }));
  return stored.flatMap((values) => values).filter((value) => value !== '');
}

export async function loadOpenProjects(): Promise<string[]> {
  return (await readSettled()).openProjects;
}

export function saveOpenProjects(projectPaths: string[]): Promise<void> {
  return updateMachineFile((file) => {
    file.openProjects = projectPaths;
  });
}

export async function loadRecentProjects(): Promise<string[]> {
  return (await readSettled()).recentProjects;
}

export async function loadUpdateReminder(): Promise<UpdateReminder | undefined> {
  return (await readSettled()).updateReminder;
}

export function saveUpdateReminder(reminder: UpdateReminder): Promise<void> {
  return updateMachineFile((file) => {
    file.updateReminder = reminder;
  });
}

export async function loadAgentScriptBookmark(): Promise<string | undefined> {
  return (await readSettled()).agentScriptBookmark;
}

export function saveAgentScriptBookmark(bookmark: string): Promise<void> {
  startAccessing(bookmark);
  return updateMachineFile((file) => {
    file.agentScriptBookmark = bookmark;
  });
}

export function accessAgentScriptBookmark(bookmark: string): void {
  startAccessing(bookmark);
}

export function saveRecentProjects(projectPaths: string[]): Promise<void> {
  return updateMachineFile((file) => {
    file.recentProjects = projectPaths;
    pruneProjectBookmarks(file);
  });
}

function pruneProjectBookmarks(file: MachineFile): void {
  const kept = new Set([...file.openProjects, ...file.recentProjects].map((projectPath) => path.resolve(projectPath)));
  for (const projectPath of Object.keys(file.projectBookmarks)) {
    if (!kept.has(projectPath)) delete file.projectBookmarks[projectPath];
  }
}

export function saveProjectBookmark(projectPath: string, bookmark: string): Promise<void> {
  startAccessing(bookmark);
  return updateMachineFile((file) => {
    file.projectBookmarks[path.resolve(projectPath)] = bookmark;
  });
}

export async function accessProjectBookmarks(): Promise<void> {
  if (!process.mas) return;
  for (const bookmark of Object.values((await readSettled()).projectBookmarks)) startAccessing(bookmark);
}

const accessedBookmarks = new Set<string>();

// In the App Sandbox, access to a file or folder the user chose lasts only for that session. Its bookmark restores it.
export function accessBookmark(connection: SqliteConnectionConfig): void {
  if (connection.bookmark !== undefined) startAccessing(connection.bookmark);
}

function startAccessing(bookmark: string): void {
  if (!process.mas || accessedBookmarks.has(bookmark)) return;
  app.startAccessingSecurityScopedResource(bookmark);
  accessedBookmarks.add(bookmark);
}

function accessBookmarks(databases: SavedDatabase[]): void {
  for (const {connection} of databases) {
    if (isSqliteConnection(connection)) accessBookmark(connection);
  }
}

function localDay(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export async function noteUsageAndCheckStarReminder(): Promise<boolean> {
  const today = localDay(new Date());
  let show = false;
  await updateMachineFile((file) => {
    const usage = file.usage?.lastDay === today ? file.usage : {days: (file.usage?.days ?? 0) + 1, lastDay: today};
    file.usage = usage;
    show = !file.starReminderDismissed && usage.days >= STAR_REMINDER_DAYS;
  });
  return show;
}

export function dismissStarReminder(): Promise<void> {
  return updateMachineFile((file) => {
    file.starReminderDismissed = true;
  });
}
