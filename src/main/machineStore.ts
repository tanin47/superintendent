import {app, safeStorage} from 'electron';
import {randomUUID} from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {isSqliteConnection, type DatabaseConnection, type SavedDatabase, type SqliteConnectionConfig} from '../common/types';

type Connection = {[key: string]: unknown};

type StoredValues = {[key: string]: unknown};

type MachineFile = {version: 1, openProjects: string[], databases: {[id: string]: StoredValues}};

// Passwords and SQLite bookmarks belong to this computer, so project files leave them out and this file keeps them.
function machineFilePath(): string {
  // End-to-end tests run in parallel, so each worker passes its own file.
  const e2eFile = app.commandLine.getSwitchValue('e2e-machine-file');
  return e2eFile || path.join(app.getPath('userData'), 'machine.json');
}

// Before projects, the databases were saved for the whole app in this file.
function legacyFilePath(): string {
  const e2eFile = app.commandLine.getSwitchValue('e2e-databases-file');
  return e2eFile || path.join(app.getPath('userData'), 'databases.json');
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
      console.error(`Failed to decrypt the ${key} of ${label}`, error);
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

// Before multiple windows, the file kept only the last project as lastProject.
function readOpenProjects(content: {openProjects?: unknown, lastProject?: unknown}): string[] {
  if (Array.isArray(content.openProjects)) return content.openProjects.filter((value): value is string => typeof value === 'string');
  return typeof content.lastProject === 'string' ? [content.lastProject] : [];
}

async function readMachineFile(): Promise<MachineFile> {
  try {
    const content = JSON.parse(await fs.readFile(machineFilePath(), 'utf8'));
    return {
      version: 1,
      openProjects: readOpenProjects(content),
      databases: content.databases ?? {},
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error('Failed to read the machine settings', error);
    return {version: 1, openProjects: [], databases: {}};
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
    void storeDatabaseSecrets(filled).catch((error) => console.error('Failed to re-encrypt the database passwords', error));
  }
  return filled;
}

export async function loadLegacyDatabases(): Promise<SavedDatabase[]> {
  let content: {databases?: SavedDatabase[]};
  try {
    content = JSON.parse(await fs.readFile(legacyFilePath(), 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error('Failed to read the saved databases', error);
    return [];
  }
  const databases = await Promise.all((content.databases ?? []).map(async (database) => {
    const connection = database.connection as unknown as Connection;
    const {values} = await decryptValues(connection, machineKeys(connection), database.name);
    const plain: Connection = {...connection};
    for (const key of machineKeys(connection)) delete plain[encryptedKey(key)];
    return withValues({...database, id: randomUUID(), connection: plain as unknown as DatabaseConnection}, values);
  }));
  accessBookmarks(databases);
  return databases;
}

export async function allSecretValues(): Promise<string[]> {
  const file = await readSettled();
  const stored = await Promise.all(Object.entries(file.databases).map(async ([id, values]) => {
    const keys = Object.keys(values).map((key) => key.replace(/^encrypted(.)/, (_, first: string) => first.toLowerCase())).filter(isSecretKey);
    return Object.values((await decryptValues(values, keys, id)).values);
  }));
  const legacy = (await loadLegacyDatabases()).map(({connection}) =>
    Object.entries(valuesOf(connection as unknown as Connection)).filter(([key]) => isSecretKey(key)).map(([, value]) => value));
  return [...stored, ...legacy].flatMap((values) => values).filter((value) => value !== '');
}

export async function loadOpenProjects(): Promise<string[]> {
  return (await readSettled()).openProjects;
}

export function saveOpenProjects(projectPaths: string[]): Promise<void> {
  return updateMachineFile((file) => {
    file.openProjects = projectPaths;
  });
}

const accessedBookmarks = new Set<string>();

// In the App Sandbox, access to a file or folder the user chose lasts only for that session. Its bookmark restores it.
export function accessBookmark(connection: SqliteConnectionConfig): void {
  const bookmark = connection.bookmark;
  if (!process.mas || bookmark === undefined || accessedBookmarks.has(bookmark)) return;
  app.startAccessingSecurityScopedResource(bookmark);
  accessedBookmarks.add(bookmark);
}

function accessBookmarks(databases: SavedDatabase[]): void {
  for (const {connection} of databases) {
    if (isSqliteConnection(connection)) accessBookmark(connection);
  }
}
