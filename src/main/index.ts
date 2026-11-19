import {app, BrowserWindow, dialog, ipcMain, shell} from 'electron';
import * as path from 'node:path';
import {DatabaseApi} from "./databaseApi";
import type {CsvImportOptions} from "../common/csv";
import type {CsvExportSource, Filter, PostgresConnectionConfig, PostgresSource, PostgresTableRef, QueryResultType, QueryRowId, Sort} from "../common/types";

// Injected by @electron-forge/plugin-webpack, named after the "main_window" entry point
declare const MAIN_WINDOW_WEBPACK_ENTRY: string;
declare const MAIN_WINDOW_PRELOAD_WEBPACK_ENTRY: string;

const databaseApi = new DatabaseApi()

const createWindow = (): void => {
  const mainWindow = new BrowserWindow({
    width: 800,
    height: 600,
    webPreferences: {
      preload: MAIN_WINDOW_PRELOAD_WEBPACK_ENTRY,
    },
  });

  mainWindow.loadURL(MAIN_WINDOW_WEBPACK_ENTRY);

  // Open DevTools by default during development (not in packaged builds)
  if (!app.isPackaged) {
    mainWindow.webContents.openDevTools();
  }
};

ipcMain.on('get-preload-path', (e) => {
  e.returnValue = MAIN_WINDOW_PRELOAD_WEBPACK_ENTRY;
});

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
  ipcMain.handle('run-query', (_event, sql: string, replaceTableName: string | null) => databaseApi.runQuery(sql, replaceTableName));
  ipcMain.handle('load-more', (_event, table: string, filters: Filter[], sorts: Sort[], offset: number) =>
    databaseApi.loadMore(table, filters, sorts, offset));
  ipcMain.handle('postgres-run-query', (_event, connection: PostgresConnectionConfig, sql: string, filters: Filter[], sorts: Sort[], offset: number) =>
    databaseApi.postgresRunQuery(connection, sql, filters, sorts, offset));
  ipcMain.handle('postgres-update-cell', (_event, connection: PostgresConnectionConfig, table: PostgresTableRef, column: string, rowId: QueryRowId, value: string | null) =>
    databaseApi.postgresUpdateCell(connection, table, column, rowId, value));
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
  ipcMain.handle('export-csv', (event, jobId: string, source: CsvExportSource, filters: Filter[], sorts: Sort[], filePath: string) =>
    databaseApi.exportCsv(jobId, source, filters, sorts, filePath, (done) => {
      if (!event.sender.isDestroyed()) event.sender.send('job-progress', jobId, done)
    }));
  ipcMain.handle('show-item-in-folder', (_event, filePath: string) => shell.showItemInFolder(filePath));
  ipcMain.handle('cancel-job', (_event, jobId: string) => databaseApi.cancelJob(jobId));
  ipcMain.handle('postgres-load-tables', (_event, connection: PostgresConnectionConfig) => databaseApi.postgresLoadTables(connection));
  ipcMain.handle('query-table', (_event, table: string, type: QueryResultType, filters: Filter[], sorts: Sort[]) => databaseApi.queryTable(table, type, filters, sorts));
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });

  void initializeDatabaseApi()
});

app.on('window-all-closed', () => {
  app.quit();
});
