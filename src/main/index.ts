import {app, BrowserWindow, ipcMain} from 'electron';
import {DatabaseApi} from "./databaseApi";
import type {CsvImportOptions} from "../common/csv";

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
  const result = await databaseApi.query("select 1")
  console.log(result)
}

app.whenReady().then(() => {
  ipcMain.handle('ping', () => 'pong');
  ipcMain.handle('import-csv', (_event, options: CsvImportOptions) => databaseApi.importCsv(options));
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });

  void initializeDatabaseApi()
});

app.on('window-all-closed', () => {
  app.quit();
});
