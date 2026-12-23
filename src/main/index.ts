import {app, BrowserWindow, clipboard, ClipboardItem, dialog, ipcMain, Menu, shell, type IpcMainEvent, type IpcMainInvokeEvent, type MenuItemConstructorOptions} from 'electron';
import {existsSync, statSync} from 'node:fs';
import {open, writeFile} from 'node:fs/promises';
import * as path from 'node:path';
import {DatabaseApi} from "./databaseApi";
import {accessBookmark, accessProjectBookmarks, dismissStarReminder, fillDatabaseSecrets, noteUsageAndCheckStarReminder, loadOpenProjects, loadRecentProjects, saveOpenProjects, saveProjectBookmark, saveRecentProjects, storeDatabaseSecrets, stripDatabaseSecrets} from "./machineStore";
import {loadPreferences, savePreferences} from "./preferences";
import {changeHistory, loadHistory} from "./history";
import {initializeMcpServer} from "./mcpServer";
import {initializeAgents} from "./agentBackend";
import {claudeCodeBackend} from "./claudeCode";
import {codexBackend} from "./codex";
import {handleSquirrelEvent} from "./squirrel";
import {handle, initializeErrorReporting, reportError, sendErrorReport} from "./errorReporting";
import {initializeTracking, track, trackCrashes, type TrackingProps} from "./tracking";
import {checkForUpdatesFromMenu, initializeUpdater, updateRemindersSupported, updatesSupported} from "./updater";
import {addWindow, allWindows, bringToFront, lastFocusedWindow, removeWindow, windowFor, type AppWindow} from "./windows";
import {CSV_DELIMITERS, decodeSample, detectDelimiter, detectEncoding, formatCsv, type CsvImportOptions} from "../common/csv";
import type {PivotQuery} from "../common/pivot";
import type {MenuCommand} from "../preload";
import type {ClipboardContent, CopySelection, CsvExportSource, ErrorReport, Filter, InsertValues, DatabaseConnection, DatabaseSource, TableRef, QueryResultType, QueryRowId, Preferences, ProjectManifest, HistoryChange, SavedDatabase, Sort, SqliteConnectionConfig, StatsColumn} from "../common/types";
import {PROJECT_EXTENSION} from "../common/types";

initializeErrorReporting();

// On macOS the system routes opened files to the running app. Elsewhere each opened file starts a new process, which
// hands its files to the first one and quits.
const exiting = handleSquirrelEvent() || (process.platform !== 'darwin' && !app.requestSingleInstanceLock());
if (exiting) app.quit();
// Must match the ID Squirrel gives the Start menu shortcut (com.squirrel.<package name>.<exe name>), or Windows treats
// the running window and the pinned shortcut as different apps on the taskbar.
if (process.platform === 'win32') app.setAppUserModelId('com.squirrel.superintendent.Superintendent');

// Injected by @electron-forge/plugin-webpack, named after the "main_window" entry point
declare const MAIN_WINDOW_WEBPACK_ENTRY: string;
declare const MAIN_WINDOW_PRELOAD_WEBPACK_ENTRY: string;

function openExternalLink(url: string): void {
  if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url);
}

// In development the renderer is served by the webpack dev server, whose live reload navigates the window.
function isDevServerUrl(url: string): boolean {
  const entry = new URL(MAIN_WINDOW_WEBPACK_ENTRY);
  return entry.protocol.startsWith('http') && new URL(url).origin === entry.origin;
}

const CASCADE_OFFSET = 24;

let quitting = false;

function persistOpenProjects(): void {
  if (quitting) return;
  const paths = [...new Set(allWindows().flatMap((entry) => (entry.projectPath === null ? [] : [entry.projectPath])))];
  saveOpenProjects(paths).catch((error) => reportError('Failed to save the open projects', error));
}

const MAX_RECENT_PROJECTS = 10;

let recentProjects: string[] = [];

function updateRecentProjects(projectPaths: string[]): void {
  recentProjects = projectPaths;
  Menu.setApplicationMenu(buildMenu());
  saveRecentProjects(projectPaths).catch((error) => reportError('Failed to save the recent projects', error));
}

function noteRecentProject(projectPath: string): void {
  if (recentProjects.length > 0 && samePath(recentProjects[0], projectPath)) return;
  updateRecentProjects([projectPath, ...recentProjects.filter((other) => !samePath(other, projectPath))].slice(0, MAX_RECENT_PROJECTS));
}

function createWindow(projectPath: string | null = null, pendingPaths: string[] = []): AppWindow {
  const previous = lastFocusedWindow()?.window.getBounds();
  const mainWindow = new BrowserWindow({
    width: previous?.width ?? 1280,
    height: previous?.height ?? 800,
    ...(previous ? {x: previous.x + CASCADE_OFFSET, y: previous.y + CASCADE_OFFSET} : {}),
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

  const databaseApi = new DatabaseApi();
  databaseApi.initialize().catch((error) => reportError('Failed to start the database', error));
  const entry: AppWindow = {
    window: mainWindow,
    webContents: mainWindow.webContents,
    databaseApi,
    projectPath,
    dirty: false,
    pendingPaths,
    listening: false,
  };
  addWindow(entry);
  if (projectPath !== null) {
    persistOpenProjects();
    noteRecentProject(projectPath);
  }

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
  // A window that keeps itself open to ask about unsaved changes also stops the app from quitting.
  mainWindow.webContents.on('will-prevent-unload', () => {
    quitting = false;
  });
  mainWindow.on('closed', () => {
    databaseApi.dispose();
    removeWindow(entry);
    // The last window's projects stay saved, so they reopen with the app.
    if (allWindows().length > 0) persistOpenProjects();
  });

  mainWindow.loadURL(MAIN_WINDOW_WEBPACK_ENTRY);

  // Open DevTools by default during development (not in packaged builds)
  // if (!app.isPackaged) {
  //   mainWindow.webContents.openDevTools();
  // }
  return entry;
}

function requireWindow(event: IpcMainEvent | IpcMainInvokeEvent): AppWindow {
  const entry = windowFor(event.sender);
  if (!entry) throw new Error('The window was closed.');
  return entry;
}

function databaseApiFor(event: IpcMainInvokeEvent): DatabaseApi {
  return requireWindow(event).databaseApi;
}

ipcMain.on('get-preload-path', (e) => {
  e.returnValue = MAIN_WINDOW_PRELOAD_WEBPACK_ENTRY;
});

const PROJECT_FILTERS = [{name: 'Superintendent project', extensions: [PROJECT_EXTENSION]}];

function isProjectFile(filePath: string): boolean {
  return filePath.toLowerCase().endsWith(`.${PROJECT_EXTENSION}`);
}

function samePath(a: string, b: string): boolean {
  return path.resolve(a) === path.resolve(b);
}

function isReplaceable(entry: AppWindow): boolean {
  return entry.projectPath === null && !entry.dirty;
}

function flushPaths(entry: AppWindow): void {
  if (!entry.listening || entry.pendingPaths.length === 0 || entry.webContents.isDestroyed()) return;
  entry.webContents.send('open-files', entry.pendingPaths.splice(0));
}

function deliverPaths(entry: AppWindow, paths: string[]): void {
  entry.pendingPaths.push(...paths);
  flushPaths(entry);
}

// Each project gets its own window. Only a blank window is reused, and CSV files go with the first project.
function openPaths(paths: string[], requester: AppWindow | null): void {
  const projects = paths.filter(isProjectFile).filter((project, index, all) => all.findIndex((other) => samePath(other, project)) === index);
  let csvPaths = paths.filter((filePath) => !isProjectFile(filePath));
  if (projects.length === 0) {
    if (csvPaths.length === 0) return;
    if (requester === null) {
      createWindow(null, csvPaths);
      return;
    }
    deliverPaths(requester, csvPaths);
    bringToFront(requester);
    return;
  }

  let reusable = requester !== null && isReplaceable(requester) ? requester : null;
  for (const project of projects) {
    noteRecentProject(project);
    const existing = allWindows().find((entry) => entry.projectPath !== null && samePath(entry.projectPath, project));
    let target: AppWindow;
    if (existing) {
      target = existing;
      deliverPaths(target, csvPaths);
    } else if (reusable) {
      target = reusable;
      reusable = null;
      deliverPaths(target, [project, ...csvPaths]);
    } else {
      target = createWindow(project, csvPaths);
    }
    bringToFront(target);
    csvPaths = [];
  }
}

const openedPaths: string[] = [];
let openedPathsTimer: ReturnType<typeof setTimeout> | null = null;
let startupDone = false;

// macOS emits one open-file event per file, so they are batched before being routed to the windows.
function flushOpenedPaths(): void {
  if (openedPathsTimer !== null || !startupDone) return;
  openedPathsTimer = setTimeout(() => {
    openedPathsTimer = null;
    openPaths(openedPaths.splice(0), lastFocusedWindow());
  }, 100);
}

app.on('open-file', (event, filePath) => {
  event.preventDefault();
  openedPaths.push(filePath);
  flushOpenedPaths();
});

// Windows and Linux pass opened files as arguments, after the executable and, when run unpackaged, the app folder.
function pathsFromArgs(argv: string[], workingDirectory: string): string[] {
  return argv.slice(process.defaultApp ? 2 : 1)
    .filter((arg) => !arg.startsWith('-'))
    .map((arg) => path.resolve(workingDirectory, arg))
    .filter((filePath) => statSync(filePath, {throwIfNoEntry: false})?.isFile() ?? false);
}

if (process.platform !== 'darwin') openedPaths.push(...pathsFromArgs(process.argv, process.cwd()));

app.on('second-instance', (_event, argv, workingDirectory) => {
  const paths = pathsFromArgs(argv, workingDirectory);
  if (paths.length === 0) {
    const window = lastFocusedWindow();
    if (window) bringToFront(window);
    return;
  }
  openedPaths.push(...paths);
  flushOpenedPaths();
});

ipcMain.on('listen-open-files', (event) => {
  const entry = windowFor(event.sender);
  if (!entry) return;
  entry.listening = true;
  flushPaths(entry);
});

// A project opened from Finder at launch replaces the projects that were open last time.
async function openStartupWindows(): Promise<void> {
  await accessProjectBookmarks();
  recentProjects = await loadRecentProjects();
  Menu.setApplicationMenu(buildMenu());
  const launched = openedPaths.splice(0);
  if (launched.some(isProjectFile)) {
    openPaths(launched, null);
  } else {
    const restored = (await loadOpenProjects()).filter((project) => existsSync(project));
    const windows = restored.length > 0
      ? restored.map((project) => createWindow(project))
      : [createWindow()];
    deliverPaths(windows[windows.length - 1], launched);
  }
  startupDone = true;
  if (openedPaths.length > 0) flushOpenedPaths();
}

async function chooseProjectToOpen(window: BrowserWindow | null): Promise<string | null> {
  // End-to-end tests can't drive the native file dialogs, so they pass the project file to use instead.
  const e2eProjectFile = app.commandLine.getSwitchValue('e2e-project-file');
  if (e2eProjectFile) return e2eProjectFile;
  const result = await showOpenDialog(window, {properties: ['openFile'], filters: PROJECT_FILTERS, securityScopedBookmarks: process.mas});
  if (result.canceled || result.filePaths.length === 0) return null;
  await rememberProjectAccess(result.filePaths[0], result.bookmarks?.[0]);
  return result.filePaths[0];
}

// The App Sandbox allows a chosen project only until the app quits. Its bookmark lets the app reopen it later.
async function rememberProjectAccess(projectPath: string, bookmark: string | undefined): Promise<void> {
  if (!bookmark) return;
  await saveProjectBookmark(projectPath, bookmark).catch((error) => reportError('Failed to save the project bookmark', error));
}

async function openProjectFromDialog(requester: AppWindow | null): Promise<void> {
  const projectPath = await chooseProjectToOpen(requester?.window ?? null);
  if (projectPath !== null) openPaths([projectPath], requester);
}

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

function recentProjectsMenu(): MenuItemConstructorOptions[] {
  const existing = recentProjects.filter((project) => existsSync(project));
  return [
    ...existing.map((project): MenuItemConstructorOptions => ({
      label: path.basename(project),
      toolTip: project,
      click: () => openPaths([project], lastFocusedWindow()),
    })),
    ...(existing.length > 0 ? [{type: 'separator'} as MenuItemConstructorOptions] : []),
    {label: 'Clear Menu', enabled: existing.length > 0, click: () => updateRecentProjects([])},
  ];
}

async function showAbout(): Promise<void> {
  const options = {type: 'info', title: 'About Superintendent', message: 'Superintendent', detail: `Version ${app.getVersion()}`} as const;
  const window = BrowserWindow.getFocusedWindow();
  await (window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options));
}

function buildMenu(): Menu {
  const isMac = process.platform === 'darwin';
  const template: MenuItemConstructorOptions[] = [
    ...(isMac ? [{
      label: app.name,
      submenu: [
        {role: 'about'},
        ...(updatesSupported() || updateRemindersSupported() ? [{label: 'Check for Updates…', click: () => checkForUpdatesFromMenu()}] : []),
        {type: 'separator'},
        {role: 'services'},
        {type: 'separator'},
        {role: 'hide'},
        {role: 'hideOthers'},
        {role: 'unhide'},
        {type: 'separator'},
        {role: 'quit'},
      ],
    } as MenuItemConstructorOptions] : []),
    {
      label: 'File',
      submenu: [
        {label: 'New Query', accelerator: 'CmdOrCtrl+T', click: () => sendMenuCommand('new-query')},
        {label: 'New Window', accelerator: 'CmdOrCtrl+N', click: () => void createWindow()},
        {label: 'Open Project…', accelerator: 'CmdOrCtrl+O', click: () => void openProjectFromDialog(lastFocusedWindow())},
        {label: 'Recent Projects', submenu: recentProjectsMenu()},
        {type: 'separator'},
        {label: 'Save Project', accelerator: 'CmdOrCtrl+S', click: () => sendMenuCommand('save')},
        {label: 'Save Project As…', accelerator: 'CmdOrCtrl+Shift+S', click: () => sendMenuCommand('save-as')},
        {type: 'separator'},
        {label: 'Import CSV or Parquet…', accelerator: 'CmdOrCtrl+P', click: () => sendMenuCommand('import-csv')},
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
    ...(isMac ? [] : [{
      role: 'help',
      submenu: [
        {label: 'About Superintendent', click: () => void showAbout()},
        ...(updatesSupported() || updateRemindersSupported() ? [{label: 'Check for Updates…', click: () => checkForUpdatesFromMenu()}] : []),
      ],
    } as MenuItemConstructorOptions]),
  ];
  return Menu.buildFromTemplate(template);
}

if (!exiting) {
  initializeTracking();
  trackCrashes();
}

async function detectFileDelimiter(filePath: string): Promise<string | null> {
  try {
    const file = await open(filePath, 'r');
    try {
      const buffer = Buffer.alloc(64 * 1024);
      const {bytesRead} = await file.read(buffer, 0, buffer.length, 0);
      const sample = buffer.subarray(0, bytesRead);
      const encoding = detectEncoding(sample);
      return encoding === null ? null : detectDelimiter(decodeSample(sample, encoding));
    } finally {
      await file.close();
    }
  } catch {
    return null;
  }
}

app.whenReady().then(() => {
  if (exiting) return;
  track('app_started');
  ipcMain.on('track', (_event, eventName: string, props?: TrackingProps) => track(eventName, props));
  handle('ping', () => 'pong');
  ipcMain.handle('send-error-report', (_event, report: ErrorReport) => sendErrorReport(report));
  ipcMain.on('show-app-menu', (event, x: number, y: number) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (window) Menu.getApplicationMenu()?.popup({window, x, y});
  });
  handle('import-csv', (event, options: CsvImportOptions) => databaseApiFor(event).importCsv(options));
  handle('detect-csv-delimiter', (_event, filePath: string) => detectFileDelimiter(filePath));
  handle('delete-table', (event, name: string) => databaseApiFor(event).deleteTable(name));
  handle('rename-table', (event, from: string, to: string) => databaseApiFor(event).renameTable(from, to));
  handle('update-cell', (event, table: string, column: string, rowId: QueryRowId, value: string | null) =>
    databaseApiFor(event).updateCell(table, column, rowId, value));
  handle('insert-row', (event, table: string, values: InsertValues) => databaseApiFor(event).insertRow(table, values));
  handle('delete-row', (event, table: string, rowId: QueryRowId) => databaseApiFor(event).deleteRow(table, rowId));
  handle('run-query', (event, sql: string, replaceTableName: string | null, fromAgent: boolean) =>
    databaseApiFor(event).runQuery(sql, replaceTableName, fromAgent !== false));
  handle('load-more', (event, table: string, filters: Filter[], sorts: Sort[], offset: number) =>
    databaseApiFor(event).loadMore(table, filters, sorts, offset));
  handle('database-run-query', (event, connection: DatabaseConnection, sql: string, filters: Filter[], sorts: Sort[], offset: number, readOnly: boolean, reportErrors: boolean) =>
    databaseApiFor(event).databaseRunQuery(connection, sql, filters, sorts, offset, readOnly !== false, reportErrors !== false));
  handle('database-update-cell', (event, connection: DatabaseConnection, table: TableRef, column: string, rowId: QueryRowId, value: string | null) =>
    databaseApiFor(event).databaseUpdateCell(connection, table, column, rowId, value));
  handle('database-insert-row', (event, connection: DatabaseConnection, table: TableRef, values: InsertValues) =>
    databaseApiFor(event).databaseInsertRow(connection, table, values));
  handle('database-delete-row', (event, connection: DatabaseConnection, table: TableRef, rowId: QueryRowId) =>
    databaseApiFor(event).databaseDeleteRow(connection, table, rowId));
  handle('database-view-table', (event, connection: DatabaseConnection, table: TableRef, filters: Filter[], sorts: Sort[], offset: number) =>
    databaseApiFor(event).databaseViewTable(connection, table, filters, sorts, offset));
  handle('database-download', (event, jobId: string, connection: DatabaseConnection, source: DatabaseSource, filters: Filter[], sorts: Sort[], table: string, replace: boolean) =>
    databaseApiFor(event).databaseDownload(jobId, connection, source, filters, sorts, table, replace, (done) => {
      if (!event.sender.isDestroyed()) event.sender.send('job-progress', jobId, done)
    }));
  handle('choose-csv-path', async (event, name: string) => {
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
  handle('write-csv', async (_event, filePath: string, rows: string[][], delimiter: string) => {
    if (!CSV_DELIMITERS.some((option) => option.value === delimiter)) throw new Error(`Unsupported delimiter: ${JSON.stringify(delimiter)}`);
    await writeFile(filePath, formatCsv(rows, delimiter));
  });
  handle('export-csv', (event, jobId: string, source: CsvExportSource, filters: Filter[], sorts: Sort[], filePath: string, delimiter: string) =>
    databaseApiFor(event).exportCsv(jobId, source, filters, sorts, filePath, delimiter, (done) => {
      if (!event.sender.isDestroyed()) event.sender.send('job-progress', jobId, done)
    }));
  handle('copy-cells', async (event, jobId: string, source: CsvExportSource, filters: Filter[], sorts: Sort[], selection: CopySelection) => {
    const content = await databaseApiFor(event).copyCells(jobId, source, filters, sorts, selection, (done) => {
      if (!event.sender.isDestroyed()) event.sender.send('job-progress', jobId, done)
    });
    await clipboard.write([new ClipboardItem({'text/plain': content.text, 'text/html': content.html})]);
  });
  handle('write-clipboard', async (_event, content: ClipboardContent) => {
    await clipboard.write([new ClipboardItem({'text/plain': content.text, 'text/html': content.html})]);
  });
  handle('aggregate-columns', (event, jobId: string, source: CsvExportSource, filters: Filter[], columns: StatsColumn[]) =>
    databaseApiFor(event).aggregateColumns(jobId, source, filters, columns));
  handle('chart-rows', (event, jobId: string, source: CsvExportSource, filters: Filter[], sorts: Sort[], columns: StatsColumn[], limit: number) =>
    databaseApiFor(event).chartRows(jobId, source, filters, sorts, columns, limit));
  handle('pivot-groups', (event, jobId: string, source: CsvExportSource, filters: Filter[], query: PivotQuery) =>
    databaseApiFor(event).pivotGroups(jobId, source, filters, query));
  handle('choose-project-save-path', async (event, name: string) => {
    // End-to-end tests can't drive the native file dialogs, so they pass the project file to use instead.
    const e2eProjectFile = app.commandLine.getSwitchValue('e2e-project-file');
    if (e2eProjectFile) return e2eProjectFile;
    const window = BrowserWindow.fromWebContents(event.sender);
    const options = {
      defaultPath: path.join(app.getPath('documents'), `${name}.${PROJECT_EXTENSION}`),
      filters: PROJECT_FILTERS,
      securityScopedBookmarks: process.mas,
    };
    const result = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) return null;
    await rememberProjectAccess(result.filePath, result.bookmark);
    return result.filePath;
  });
  handle('confirm-agent-import', async (event, filePath: string) => {
    // End-to-end tests can't click the native dialog, so they allow the imports up front.
    if (app.commandLine.hasSwitch('e2e-allow-agent-imports')) return true;
    const window = BrowserWindow.fromWebContents(event.sender);
    const options: Electron.MessageBoxOptions = {
      type: 'question',
      message: 'Allow the AI agent to import this file?',
      detail: `${filePath}\n\nThe agent will be able to read everything in it.`,
      buttons: ['Import', 'Don\'t Import'],
      defaultId: 1,
      cancelId: 1,
    };
    const {response} = window ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options);
    return response === 0;
  });
  handle('open-project', (event) => openProjectFromDialog(requireWindow(event)));
  handle('open-paths', (event, paths: string[]) => openPaths(paths, requireWindow(event)));
  handle('choose-sqlite-file', (event) => chooseSqliteFile(BrowserWindow.fromWebContents(event.sender)));
  handle('save-project', async (event, filePath: string, manifest: ProjectManifest) => {
    const databases = manifest.databases ?? [];
    await storeDatabaseSecrets(databases);
    await databaseApiFor(event).saveProject(filePath, {...manifest, databases: databases.map(stripDatabaseSecrets)});
  });
  handle('load-project', async (event, filePath: string) => {
    const manifest = await databaseApiFor(event).loadProject(filePath);
    const databases = await fillDatabaseSecrets(manifest.databases ?? []);
    return {...manifest, databases};
  });
  handle('load-startup-project', (event): string | null => requireWindow(event).projectPath);
  handle('store-database-secrets', (_event, databases: SavedDatabase[]) => storeDatabaseSecrets(databases));
  ipcMain.on('set-project-state', (event, filePath: string | null, dirty: boolean) => {
    const entry = windowFor(event.sender);
    if (!entry) return;
    const window = entry.window;
    const moved = entry.projectPath !== filePath;
    entry.projectPath = filePath;
    entry.dirty = dirty;
    if (moved) persistOpenProjects();
    if (moved && filePath !== null) noteRecentProject(filePath);
    const name = filePath ? path.basename(filePath) : 'Untitled';
    const unsaved = dirty && process.platform !== 'darwin' ? '• ' : '';
    window.setTitle(`${unsaved}${name} — Superintendent`);
    if (process.platform === 'darwin') window.setDocumentEdited(dirty);
  });
  handle('show-item-in-folder', (_event, filePath: string) => shell.showItemInFolder(filePath));
  handle('cancel-job', (event, jobId: string) => databaseApiFor(event).cancelJob(jobId));
  handle('load-preferences', () => loadPreferences());
  handle('save-preferences', async (event, preferences: Preferences) => {
    await savePreferences(preferences);
    for (const entry of allWindows()) {
      if (entry.webContents !== event.sender && !entry.webContents.isDestroyed()) entry.webContents.send('preferences-changed', preferences);
    }
  });
  handle('check-star-reminder', () => noteUsageAndCheckStarReminder());
  handle('dismiss-star-reminder', async (event) => {
    await dismissStarReminder();
    for (const entry of allWindows()) {
      if (entry.webContents !== event.sender && !entry.webContents.isDestroyed()) entry.webContents.send('star-reminder-dismissed');
    }
  });
  handle('load-history', () => loadHistory());
  handle('change-history', async (_event, change: HistoryChange) => {
    await changeHistory(change);
    for (const entry of allWindows()) {
      if (!entry.webContents.isDestroyed()) entry.webContents.send('history-changed', change);
    }
  });
  handle('database-load-tables', (event, connection: DatabaseConnection) => databaseApiFor(event).databaseLoadTables(connection));
  handle('query-table', (event, table: string, type: QueryResultType, filters: Filter[], sorts: Sort[]) => databaseApiFor(event).queryTable(table, type, filters, sorts));
  initializeMcpServer();
  // quitAndInstall closes the windows before before-quit fires, which would otherwise drop them from the reopened projects.
  initializeUpdater({beforeRestart: () => {
    quitting = true;
  }});
  initializeAgents({"claude-code": claudeCodeBackend, codex: codexBackend});
  Menu.setApplicationMenu(buildMenu());
  openStartupWindows().catch((error) => {
    reportError('Failed to reopen the projects', error);
    if (allWindows().length === 0) createWindow();
    startupDone = true;
  });

  app.on('activate', () => {
    if (startupDone && allWindows().length === 0) createWindow();
  });
});

app.on('before-quit', () => {
  quitting = true;
});

app.on('window-all-closed', () => {
  app.quit();
});
