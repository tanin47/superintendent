import {app, BrowserWindow, clipboard, ClipboardItem, dialog, ipcMain, Menu, shell, type MenuItemConstructorOptions} from 'electron';
import * as path from 'node:path';
import {DatabaseApi} from "./databaseApi";
import {loadDatabases, saveDatabases} from "./savedDatabases";
import {loadPreferences, savePreferences} from "./preferences";
import type {CsvImportOptions} from "../common/csv";
import type {MenuCommand} from "../preload";
import type {CopySelection, CsvExportSource, Filter, InsertValues, PostgresConnectionConfig, PostgresSource, PostgresTableRef, QueryResultType, QueryRowId, Preferences, SavedDatabase, Sort, WorkspaceManifest} from "../common/types";
import {WORKSPACE_EXTENSION} from "../common/types";

// Injected by @electron-forge/plugin-webpack, named after the "main_window" entry point
declare const MAIN_WINDOW_WEBPACK_ENTRY: string;
declare const MAIN_WINDOW_PRELOAD_WEBPACK_ENTRY: string;

const databaseApi = new DatabaseApi()

const createWindow = (): void => {
  const mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    backgroundColor: '#000',
    show: false,
    webPreferences: {
      preload: MAIN_WINDOW_PRELOAD_WEBPACK_ENTRY,
    },
  });

  mainWindow.once('ready-to-show', () => mainWindow.show());

  mainWindow.loadURL(MAIN_WINDOW_WEBPACK_ENTRY);

  // Open DevTools by default during development (not in packaged builds)
  // if (!app.isPackaged) {
  //   mainWindow.webContents.openDevTools();
  // }
};

ipcMain.on('get-preload-path', (e) => {
  e.returnValue = MAIN_WINDOW_PRELOAD_WEBPACK_ENTRY;
});

const WORKSPACE_FILTERS = [{name: 'Super workspace', extensions: [WORKSPACE_EXTENSION]}];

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
        {label: 'Open Workspace…', accelerator: 'CmdOrCtrl+O', click: () => sendMenuCommand('open')},
        {type: 'separator'},
        {label: 'Save Workspace', accelerator: 'CmdOrCtrl+S', click: () => sendMenuCommand('save')},
        {label: 'Save Workspace As…', accelerator: 'CmdOrCtrl+Shift+S', click: () => sendMenuCommand('save-as')},
        {type: 'separator'},
        {label: 'Import CSV…', accelerator: 'CmdOrCtrl+P', click: () => sendMenuCommand('import-csv')},
        {type: 'separator'},
        isMac ? {role: 'close'} : {role: 'quit'},
      ],
    },
    {role: 'editMenu'},
    {role: 'viewMenu'},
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
  ipcMain.handle('postgres-run-query', (_event, connection: PostgresConnectionConfig, sql: string, filters: Filter[], sorts: Sort[], offset: number) =>
    databaseApi.postgresRunQuery(connection, sql, filters, sorts, offset));
  ipcMain.handle('postgres-update-cell', (_event, connection: PostgresConnectionConfig, table: PostgresTableRef, column: string, rowId: QueryRowId, value: string | null) =>
    databaseApi.postgresUpdateCell(connection, table, column, rowId, value));
  ipcMain.handle('postgres-insert-row', (_event, connection: PostgresConnectionConfig, table: PostgresTableRef, values: InsertValues) =>
    databaseApi.postgresInsertRow(connection, table, values));
  ipcMain.handle('postgres-delete-row', (_event, connection: PostgresConnectionConfig, table: PostgresTableRef, rowId: QueryRowId) =>
    databaseApi.postgresDeleteRow(connection, table, rowId));
  ipcMain.handle('postgres-view-table', (_event, connection: PostgresConnectionConfig, table: PostgresTableRef, filters: Filter[], sorts: Sort[], offset: number) =>
    databaseApi.postgresViewTable(connection, table, filters, sorts, offset));
  ipcMain.handle('postgres-download', (event, jobId: string, connection: PostgresConnectionConfig, source: PostgresSource, filters: Filter[], sorts: Sort[], table: string, replace: boolean) =>
    databaseApi.postgresDownload(jobId, connection, source, filters, sorts, table, replace, (done) => {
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
  ipcMain.handle('choose-workspace-save-path', async (event, name: string) => {
    // End-to-end tests can't drive the native file dialogs, so they pass the workspace file to use instead.
    const e2eWorkspaceFile = app.commandLine.getSwitchValue('e2e-workspace-file');
    if (e2eWorkspaceFile) return e2eWorkspaceFile;
    const window = BrowserWindow.fromWebContents(event.sender);
    const options = {
      defaultPath: path.join(app.getPath('documents'), `${name}.${WORKSPACE_EXTENSION}`),
      filters: WORKSPACE_FILTERS,
    };
    const result = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
    return result.canceled || !result.filePath ? null : result.filePath;
  });
  ipcMain.handle('choose-workspace-open-path', async (event) => {
    const e2eWorkspaceFile = app.commandLine.getSwitchValue('e2e-workspace-file');
    if (e2eWorkspaceFile) return e2eWorkspaceFile;
    const window = BrowserWindow.fromWebContents(event.sender);
    const options: Electron.OpenDialogOptions = {properties: ['openFile'], filters: WORKSPACE_FILTERS};
    const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
    return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0];
  });
  ipcMain.handle('save-workspace', (_event, filePath: string, manifest: WorkspaceManifest) => databaseApi.saveWorkspace(filePath, manifest));
  ipcMain.handle('load-workspace', (_event, filePath: string) => databaseApi.loadWorkspace(filePath));
  ipcMain.on('set-workspace-state', (event, filePath: string | null, dirty: boolean) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (!window) return;
    const name = filePath ? path.basename(filePath) : 'Workspace';
    const unsaved = dirty && process.platform !== 'darwin' ? '• ' : '';
    window.setTitle(`${unsaved}${name} — Superintendent`);
    if (process.platform === 'darwin') {
      window.setRepresentedFilename(filePath ?? '');
      window.setDocumentEdited(dirty);
    }
  });
  ipcMain.handle('show-item-in-folder', (_event, filePath: string) => shell.showItemInFolder(filePath));
  ipcMain.handle('cancel-job', (_event, jobId: string) => databaseApi.cancelJob(jobId));
  ipcMain.handle('load-databases', () => loadDatabases());
  ipcMain.handle('save-databases', (_event, databases: SavedDatabase[]) => saveDatabases(databases));
  ipcMain.handle('load-preferences', () => loadPreferences());
  ipcMain.handle('save-preferences', (_event, preferences: Preferences) => savePreferences(preferences));
  ipcMain.handle('postgres-load-tables', (_event, connection: PostgresConnectionConfig) => databaseApi.postgresLoadTables(connection));
  ipcMain.handle('query-table', (_event, table: string, type: QueryResultType, filters: Filter[], sorts: Sort[]) => databaseApi.queryTable(table, type, filters, sorts));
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
