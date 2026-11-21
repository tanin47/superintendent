import {app, safeStorage} from 'electron';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {isSqliteConnection, type ClickhouseConnectionConfig, type PostgresConnectionConfig, type SavedDatabase, type SqliteConnectionConfig} from '../common/types';

type StoredSecret = {password?: string, encryptedPassword?: string}

type StoredPasswordConnection = (Omit<PostgresConnectionConfig, 'password'> | Omit<ClickhouseConnectionConfig, 'password'>) & StoredSecret

type StoredDatabase = Omit<SavedDatabase, 'connection'> & {connection: StoredPasswordConnection | SqliteConnectionConfig}

type StoredFile = {version: 1, databases: StoredDatabase[]}

function filePath(): string {
  // End-to-end tests run in parallel, so each worker passes its own file.
  const e2eFile = app.commandLine.getSwitchValue('e2e-databases-file');
  return e2eFile || path.join(app.getPath('userData'), 'databases.json');
}

function isStoredSqlite(connection: StoredDatabase['connection']): connection is SqliteConnectionConfig {
  return 'file' in connection;
}

async function encrypt(database: SavedDatabase, canEncrypt: boolean): Promise<StoredDatabase> {
  if (isSqliteConnection(database.connection)) return {...database, connection: database.connection};
  const {password, ...connection} = database.connection;
  const secret = canEncrypt
    ? {encryptedPassword: (await safeStorage.encryptStringAsync(password)).toString('base64')}
    : {password};
  return {...database, connection: {...connection, ...secret}};
}

async function decrypt(database: StoredDatabase): Promise<{database: SavedDatabase, shouldReEncrypt: boolean}> {
  if (isStoredSqlite(database.connection)) return {database: {...database, connection: database.connection}, shouldReEncrypt: false};
  const {password, encryptedPassword, ...connection} = database.connection;
  if (encryptedPassword === undefined) {
    return {database: {...database, connection: {...connection, password: password ?? ''}}, shouldReEncrypt: true};
  }
  try {
    const decrypted = await safeStorage.decryptStringAsync(Buffer.from(encryptedPassword, 'base64'));
    return {database: {...database, connection: {...connection, password: decrypted.result}}, shouldReEncrypt: decrypted.shouldReEncrypt};
  } catch (error) {
    console.error(`Failed to decrypt the password of ${database.name}`, error);
    return {database: {...database, connection: {...connection, password: ''}}, shouldReEncrypt: false};
  }
}

const accessedBookmarks = new Set<string>();

// In the App Sandbox, access to a file or folder the user chose lasts only for that session. Its bookmark restores it.
export function accessBookmark(connection: SqliteConnectionConfig): void {
  const bookmark = connection.bookmark;
  if (!process.mas || bookmark === undefined || accessedBookmarks.has(bookmark)) return;
  app.startAccessingSecurityScopedResource(bookmark);
  accessedBookmarks.add(bookmark);
}

let writing: Promise<void> = Promise.resolve();

export function saveDatabases(databases: SavedDatabase[]): Promise<void> {
  writing = writing.catch(() => undefined).then(async () => {
    const canEncrypt = await safeStorage.isAsyncEncryptionAvailable();
    const content: StoredFile = {version: 1, databases: await Promise.all(databases.map((database) => encrypt(database, canEncrypt)))};
    const target = filePath();
    const temp = `${target}.tmp`;
    await fs.mkdir(path.dirname(target), {recursive: true});
    await fs.writeFile(temp, JSON.stringify(content, null, 2), {mode: 0o600});
    await fs.rename(temp, target);
  });
  return writing;
}

export async function loadDatabases(): Promise<SavedDatabase[]> {
  let content: StoredFile;
  try {
    content = JSON.parse(await fs.readFile(filePath(), 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error('Failed to read the saved databases', error);
    return [];
  }
  const results = await Promise.all(content.databases.map(decrypt));
  const databases = results.map((result) => result.database);
  for (const {connection} of databases) {
    if (isSqliteConnection(connection)) accessBookmark(connection);
  }
  if (results.some((result) => result.shouldReEncrypt) && await safeStorage.isAsyncEncryptionAvailable()) {
    void saveDatabases(databases).catch((error) => console.error('Failed to re-encrypt the saved databases', error));
  }
  return databases;
}
