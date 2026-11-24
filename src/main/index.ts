import {app, BrowserWindow, clipboard, ClipboardItem, dialog, ipcMain, Menu, shell, type MenuItemConstructorOptions} from 'electron';
import {existsSync} from 'node:fs';
import * as path from 'node:path';
import {DatabaseApi} from "./databaseApi";
import {accessBookmark, fillDatabaseSecrets, loadLastProject, loadLegacyDatabases, saveLastProject, storeDatabaseSecrets, stripDatabaseSecrets} from "./machineStore";
import {loadPreferences, savePreferences} from "./preferences";
import {initializeMcpServer} from "./mcpServer";
import {initializeAgents} from "./agentBackend";
import {claudeCodeBackend} from "./claudeCode";
import {codexBackend} from "./codex";
import type {CsvImportOptions} from "../common/csv";
import type {MenuCommand} from "../preload";
import type {CopySelection, CsvExportSource, Filter, InsertValues, DatabaseConnection, DatabaseSource, TableRef, QueryResultType, QueryRowId, Preferences, ProjectManifest, SavedDatabase, Sort, SqliteConnectionConfig, StartupProject} from "../common/types";
import {PROJECT_EXTENSION} from "../common/types";

// Injected by @electron-forge/plugin-webpack, named after the "main_window" entry point
declare const MAIN_WINDOW_WEBPACK_ENTRY: string;
declare const MAIN_WINDOW_PRELOAD_WEBPACK_ENTRY: string;

const databaseApi = new DatabaseApi()

function openExternalLink(url: string): void {
  if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url);
}

// In development the renderer is served by the webpack dev server, whose live reload navigates the window.
function isDevServerUrl(url: string): boolean {
  const entry = new URL(MAIN_WINDOW_WEBPACK_ENTRY);
  return entry.protocol.startsWith('http') && new URL(url).origin === entry.origin;
}

const createWindow = (): void => {
  const mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    backgroundColor: '#000',
    show: false,
    titleBarStyle: 'hidden',
    ...(process.platform === 'darwin'
      ? {trafficLightPosition: {x: 12, y: 9}}
      : {titleBarOverlay: {color: '#091319', symbolColor: '#9fb9d0', height: 32}}),
    webPreferences: {
      preload: MAIN_WINDOW_PRELOAD_WEBPACK_ENTRY,
    },
  });

  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('enter-full-screen', () => mainWindow.webContents.send('full-screen-change', true));
  mainWindow.on('leave-full-screen', () => mainWindow.webContents.send('full-screen-change', false));
  mainWindow.webContents.setWindowOpenHandler(({url}) => {
    openExternalLink(url);
    return {action: 'deny'};
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (isDevServerUrl(url)) return;
    event.preventDefault();
    openExternalLink(url);
  });

  mainWindow.loadURL(MAIN_WINDOW_WEBPACK_ENTRY);

  // Open DevTools by default during development (not in packaged builds)
  // if (!app.isPackaged) {
  //   mainWindow.webContents.openDevTools();
  // }
};

ipcMain.on('get-preload-path', (e) => {
  e.returnValue = MAIN_WINDOW_PRELOAD_WEBPACK_ENTRY;
});

const PROJECT_FILTERS = [{name: 'Superintendent project', extensions: [PROJECT_EXTENSION]}];

function isProjectFile(filePath: string): boolean {
  return filePath.toLowerCase().endsWith(`.${PROJECT_EXTENSION}`);
}

const openedPaths: string[] = [];
let openedPathsReceiver: Electron.WebContents | null = null;
let openedPathsTimer: ReturnType<typeof setTimeout> | null = null;

// macOS emits one open-file event per file, so they are batched before being sent to the window.
function flushOpenedPaths(): void {
  if (openedPathsTimer !== null || openedPathsReceiver === null) return;
  openedPathsTimer = setTimeout(() => {
    openedPathsTimer = null;
    if (openedPathsReceiver === null || openedPathsReceiver.isDestroyed()) return;
    openedPathsReceiver.send('open-files', openedPaths.splice(0));
  }, 100);
}

app.on('open-file', (event, filePath) => {
  event.preventDefault();
  openedPaths.push(filePath);
  flushOpenedPaths();
});

ipcMain.on('listen-open-files', (event) => {
  openedPathsReceiver = event.sender;
  if (openedPaths.length > 0) flushOpenedPaths();
});

function showOpenDialog(window: BrowserWindow | null, options: Electron.OpenDialogOptions): Promise<Electron.OpenDialogReturnValue> {
  return window ? dialog.showOpenDialog(window, options) : dialog.showOpenDialog(options);
}

// SQLite writes journal files next to the database. The App Sandbox only allows the exact file the user chose, so the
// sandboxed build also asks for the folder. The bookmark keeps that access after the app restarts.
async function chooseSqliteFile(window: BrowserWindow | null): Promise<SqliteConnectionConfig | null> {
  const chosen = await showOpenDialog(window, {properties: ['openFile'], message: 'Choose a SQLite database', securityScopedBookmarks: process.mas});
  if (chosen.canceled || chosen.filePaths.length === 0) return null;
  const file = chosen.filePaths[0];
  if (!process.mas) return {file};

  const folder = path.dirname(file);
  const access = await showOpenDialog(window, {
    properties: ['openDirectory'],
    defaultPath: folder,
    buttonLabel: 'Allow Access',
    message: `Allow access to "${path.basename(folder)}" so Superintendent can save changes to ${path.basename(file)}.`,
    securityScopedBookmarks: true,
  });
  const granted = access.canceled ? undefined : access.filePaths[0];
  const coversFile = granted !== undefined && !path.relative(granted, folder).startsWith('..');
  const connection: SqliteConnectionConfig = {file, bookmark: coversFile ? access.bookmarks?.[0] : chosen.bookmarks?.[0]};
  accessBookmark(connection);
  return connection;
}

function sendMenuCommand(command: MenuCommand): void {
  const window = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  window?.webContents.send('menu-command', command);
}

function buildMenu(): Menu {
  const isMac = process.platform === 'darwin';
  const template: MenuItemConstructorOptions[] = [
    ...(isMac ? [{role: 'appMenu'} as MenuItemConstructorOptions] : []),
    {
      label: 'File',
      submenu: [
        {label: 'Open Project…', accelerator: 'CmdOrCtrl+O', click: () => sendMenuCommand('open')},
        {type: 'separator'},
        {label: 'Save Project', accelerator: 'CmdOrCtrl+S', click: () => sendMenuCommand('save')},
        {label: 'Save Project As…', accelerator: 'CmdOrCtrl+Shift+S', click: () => sendMenuCommand('save-as')},
        {type: 'separator'},
        {label: 'Import CSV…', accelerator: 'CmdOrCtrl+P', click: () => sendMenuCommand('import-csv')},
        {type: 'separator'},
        isMac ? {role: 'close'} : {role: 'quit'},
      ],
    },
    {role: 'editMenu'},
    {
      label: 'View',
      submenu: [
        {label: 'Toggle Sidebar', accelerator: 'CmdOrCtrl+B', click: () => sendMenuCommand('toggle-sidebar')},
        {label: 'Toggle AI Agent', accelerator: 'CmdOrCtrl+L', click: () => sendMenuCommand('toggle-claude')},
        {type: 'separator'},
        {role: 'reload'},
        {role: 'forceReload'},
        {role: 'toggleDevTools'},
        {type: 'separator'},
        {role: 'resetZoom'},
        {role: 'zoomIn'},
        {role: 'zoomOut'},
        {type: 'separator'},
        {role: 'togglefullscreen'},
      ],
    },
    {role: 'windowMenu'},
  ];
  return Menu.buildFromTemplate(template);
}

async function initializeDatabaseApi(): Promise<void> {
  await databaseApi.initialize()
}

app.whenReady().then(() => {
  ipcMain.handle('ping', () => 'pong');
  ipcMain.handle('import-csv', (_event, options: CsvImportOptions) => databaseApi.importCsv(options));
  ipcMain.handle('delete-table', (_event, name: string) => databaseApi.deleteTable(name));
  ipcMain.handle('rename-table', (_event, from: string, to: string) => databaseApi.renameTable(from, to));
  ipcMain.handle('update-cell', (_event, table: string, column: string, rowId: QueryRowId, value: string | null) =>
    databaseApi.updateCell(table, column, rowId, value));
  ipcMain.handle('insert-row', (_event, table: string, values: InsertValues) => databaseApi.insertRow(table, values));
  ipcMain.handle('delete-row', (_event, table: string, rowId: QueryRowId) => databaseApi.deleteRow(table, rowId));
  ipcMain.handle('run-query', (_event, sql: string, replaceTableName: string | null) => databaseApi.runQuery(sql, replaceTableName));
  ipcMain.handle('load-more', (_event, table: string, filters: Filter[], sorts: Sort[], offset: number) =>
    databaseApi.loadMore(table, filters, sorts, offset));
  ipcMain.handle('database-run-query', (_event, connection: DatabaseConnection, sql: string, filters: Filter[], sorts: Sort[], offset: number) =>
    databaseApi.databaseRunQuery(connection, sql, filters, sorts, offset));
  ipcMain.handle('database-update-cell', (_event, connection: DatabaseConnection, table: TableRef, column: string, rowId: QueryRowId, value: string | null) =>
    databaseApi.databaseUpdateCell(connection, table, column, rowId, value));
  ipcMain.handle('database-insert-row', (_event, connection: DatabaseConnection, table: TableRef, values: InsertValues) =>
    databaseApi.databaseInsertRow(connection, table, values));
  ipcMain.handle('database-delete-row', (_event, connection: DatabaseConnection, table: TableRef, rowId: QueryRowId) =>
    databaseApi.databaseDeleteRow(connection, table, rowId));
  ipcMain.handle('database-view-table', (_event, connection: DatabaseConnection, table: TableRef, filters: Filter[], sorts: Sort[], offset: number) =>
    databaseApi.databaseViewTable(connection, table, filters, sorts, offset));
  ipcMain.handle('database-download', (event, jobId: string, connection: DatabaseConnection, source: DatabaseSource, filters: Filter[], sorts: Sort[], table: string, replace: boolean) =>
    databaseApi.databaseDownload(jobId, connection, source, filters, sorts, table, replace, (done) => {
      if (!event.sender.isDestroyed()) event.sender.send('job-progress', jobId, done)
    }));
  ipcMain.handle('choose-csv-path', async (event, name: string) => {
    // End-to-end tests can't drive the native save dialog, so they pass a directory to export into instead.
    const e2eExportDir = app.commandLine.getSwitchValue('e2e-export-dir');
    if (e2eExportDir) return path.join(e2eExportDir, `${name}.csv`);
    const window = BrowserWindow.fromWebContents(event.sender);
    const options = {
      defaultPath: path.join(app.getPath('downloads'), `${name}.csv`),
      filters: [{name: 'CSV', extensions: ['csv']}],
    };
    const result = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
    return result.canceled || !result.filePath ? null : result.filePath;
  });
  ipcMain.handle('export-csv', (event, jobId: string, source: CsvExportSource, filters: Filter[], sorts: Sort[], filePath: string, delimiter: string) =>
    databaseApi.exportCsv(jobId, source, filters, sorts, filePath, delimiter, (done) => {
      if (!event.sender.isDestroyed()) event.sender.send('job-progress', jobId, done)
    }));
  ipcMain.handle('copy-cells', async (event, jobId: string, source: CsvExportSource, filters: Filter[], sorts: Sort[], selection: CopySelection) => {
    const content = await databaseApi.copyCells(jobId, source, filters, sorts, selection, (done) => {
      if (!event.sender.isDestroyed()) event.sender.send('job-progress', jobId, done)
    });
    await clipboard.write([new ClipboardItem({'text/plain': content.text, 'text/html': content.html})]);
  });
  ipcMain.handle('choose-project-save-path', async (event, name: string) => {
    // End-to-end tests can't drive the native file dialogs, so they pass the project file to use instead.
    const e2eProjectFile = app.commandLine.getSwitchValue('e2e-project-file');
    if (e2eProjectFile) return e2eProjectFile;
    const window = BrowserWindow.fromWebContents(event.sender);
    const options = {
      defaultPath: path.join(app.getPath('documents'), `${name}.${PROJECT_EXTENSION}`),
      filters: PROJECT_FILTERS,
    };
    const result = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
    return result.canceled || !result.filePath ? null : result.filePath;
  });
  ipcMain.handle('choose-project-open-path', async (event) => {
    const e2eProjectFile = app.commandLine.getSwitchValue('e2e-project-file');
    if (e2eProjectFile) return e2eProjectFile;
    const window = BrowserWindow.fromWebContents(event.sender);
    const options: Electron.OpenDialogOptions = {properties: ['openFile'], filters: PROJECT_FILTERS};
    const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
    return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0];
  });
  ipcMain.handle('choose-sqlite-file', (event) => chooseSqliteFile(BrowserWindow.fromWebContents(event.sender)));
  ipcMain.handle('save-project', async (_event, filePath: string, manifest: ProjectManifest) => {
    const databases = manifest.databases ?? [];
    await storeDatabaseSecrets(databases);
    await databaseApi.saveProject(filePath, {...manifest, databases: databases.map(stripDatabaseSecrets)});
    await saveLastProject(filePath);
  });
  ipcMain.handle('load-project', async (_event, filePath: string) => {
    const manifest = await databaseApi.loadProject(filePath);
    const databases = await fillDatabaseSecrets(manifest.databases ?? []);
    await saveLastProject(filePath);
    return {...manifest, databases};
  });
  ipcMain.handle('load-startup-project', async (): Promise<StartupProject> => {
    // A project opened from Finder at launch arrives as an open-file event and replaces the last project.
    if (openedPaths.some(isProjectFile)) return {path: null, databases: []};
    const lastProject = await loadLastProject();
    if (lastProject !== null && existsSync(lastProject)) return {path: lastProject, databases: []};
    return {path: null, databases: await loadLegacyDatabases()};
  });
  ipcMain.handle('store-database-secrets', (_event, databases: SavedDatabase[]) => storeDatabaseSecrets(databases));
  ipcMain.on('set-project-state', (event, filePath: string | null, dirty: boolean) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window) return;
    const name = filePath ? path.basename(filePath) : 'Untitled';
    const unsaved = dirty && process.platform !== 'darwin' ? '• ' : '';
    window.setTitle(`${unsaved}${name} — Superintendent`);
    if (process.platform === 'darwin') window.setDocumentEdited(dirty);
  });
  ipcMain.handle('show-item-in-folder', (_event, filePath: string) => shell.showItemInFolder(filePath));
  ipcMain.handle('cancel-job', (_event, jobId: string) => databaseApi.cancelJob(jobId));
  ipcMain.handle('load-preferences', () => loadPreferences());
  ipcMain.handle('save-preferences', (_event, preferences: Preferences) => savePreferences(preferences));
  ipcMain.handle('database-load-tables', (_event, connection: DatabaseConnection) => databaseApi.databaseLoadTables(connection));
  ipcMain.handle('query-table', (_event, table: string, type: QueryResultType, filters: Filter[], sorts: Sort[]) => databaseApi.queryTable(table, type, filters, sorts));
  initializeMcpServer();
  initializeAgents({"claude-code": claudeCodeBackend, codex: codexBackend});
  Menu.setApplicationMenu(buildMenu());
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });

  void initializeDatabaseApi()
});

app.on('window-all-closed', () => {
  app.quit();
});
