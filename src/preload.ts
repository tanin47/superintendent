import '@sentry/electron/preload';
import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';
import type { CsvImportOptions } from './common/csv';
import type { McpStatus } from './common/mcp';
import type { ChartRows } from './common/chart';
import type { PivotGroups, PivotQuery } from './common/pivot';
import type { Agent, AgentChatEvent, AgentChatOptions, AgentModel, AgentStatus, AgentUsage } from './common/agent';
import type {ClipboardContent, ErrorReport, ColumnStats, CopySelection, CsvExportResult, CsvExportSource, DatabaseQueryResult, DatabaseTableInfo, Filter, InsertValues, DatabaseConnection, SqliteConnectionConfig, DatabaseSource, TableRef, Preferences, QueryResult, QueryResultType, QueryRow, QueryRowId, SavedDatabase, Sort, StatsColumn, ProjectManifest, HistoryChange, HistoryEntry} from "./common/types";

export type MenuCommand = 'save' | 'save-as' | 'import-csv' | 'toggle-claude' | 'toggle-sidebar' | 'new-query';

const versions = {
  node: (): string => process.versions.node,
  chrome: (): string => process.versions.chrome,
  electron: (): string => process.versions.electron,
  ping: (): Promise<string> => ipcRenderer.invoke('ping'),
  // we can also expose variables, not just functions
};

const electron = {
  platform: process.platform,
  getPreloadPath: (): string => ipcRenderer.sendSync('get-preload-path'),
  sendErrorReport: (report: ErrorReport): Promise<void> => ipcRenderer.invoke('send-error-report', report),
  track: (eventName: string, props?: Record<string, string | number | boolean>): void => ipcRenderer.send('track', eventName, props),
  getPathForFile: (file: File): string => webUtils.getPathForFile(file),
  importCsv: (options: CsvImportOptions): Promise<QueryResult> => ipcRenderer.invoke('import-csv', options),
  detectCsvDelimiter: (path: string): Promise<string | null> => ipcRenderer.invoke('detect-csv-delimiter', path),
  confirmAgentImport: (path: string): Promise<boolean> => ipcRenderer.invoke('confirm-agent-import', path),
  deleteTable: (name: string): Promise<void> => ipcRenderer.invoke('delete-table', name),
  renameTable: (from: string, to: string): Promise<void> => ipcRenderer.invoke('rename-table', from, to),
  updateCell: (table: string, column: string, rowId: QueryRowId, value: string | null): Promise<QueryRow> =>
    ipcRenderer.invoke('update-cell', table, column, rowId, value),
  insertRow: (table: string, values: InsertValues): Promise<QueryRow> => ipcRenderer.invoke('insert-row', table, values),
  deleteRow: (table: string, rowId: QueryRowId): Promise<void> => ipcRenderer.invoke('delete-row', table, rowId),
  runQuery: (sql: string, replaceTableName: string | null, fromAgent: boolean): Promise<QueryResult> =>
    ipcRenderer.invoke('run-query', sql, replaceTableName, fromAgent),
  queryTable: (table: string, type: QueryResultType, filters: Filter[], sorts: Sort[]): Promise<QueryResult> =>
    ipcRenderer.invoke('query-table', table, type, filters, sorts),
  loadMore: (table: string, filters: Filter[], sorts: Sort[], offset: number): Promise<QueryRow[]> =>
    ipcRenderer.invoke('load-more', table, filters, sorts, offset),
  storeDatabaseSecrets: (databases: SavedDatabase[]): Promise<void> => ipcRenderer.invoke('store-database-secrets', databases),
  loadPreferences: (): Promise<Preferences> => ipcRenderer.invoke('load-preferences'),
  savePreferences: (preferences: Preferences): Promise<void> => ipcRenderer.invoke('save-preferences', preferences),
  onPreferencesChanged: (callback: (preferences: Preferences) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, preferences: Preferences): void => callback(preferences);
    ipcRenderer.on('preferences-changed', listener);
    return () => ipcRenderer.off('preferences-changed', listener);
  },
  checkStarReminder: (): Promise<boolean> => ipcRenderer.invoke('check-star-reminder'),
  dismissStarReminder: (): Promise<void> => ipcRenderer.invoke('dismiss-star-reminder'),
  onStarReminderDismissed: (callback: () => void): (() => void) => {
    const listener = (): void => callback();
    ipcRenderer.on('star-reminder-dismissed', listener);
    return () => ipcRenderer.off('star-reminder-dismissed', listener);
  },
  loadHistory: (): Promise<HistoryEntry[]> => ipcRenderer.invoke('load-history'),
  changeHistory: (change: HistoryChange): Promise<void> => ipcRenderer.invoke('change-history', change),
  onHistoryChanged: (callback: (change: HistoryChange) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, change: HistoryChange): void => callback(change);
    ipcRenderer.on('history-changed', listener);
    return () => ipcRenderer.off('history-changed', listener);
  },
  databaseLoadTables: (connection: DatabaseConnection): Promise<DatabaseTableInfo[]> =>
    ipcRenderer.invoke('database-load-tables', connection),
  databaseRunQuery: (connection: DatabaseConnection, sql: string, filters: Filter[], sorts: Sort[], offset: number, readOnly: boolean, reportErrors: boolean): Promise<DatabaseQueryResult> =>
    ipcRenderer.invoke('database-run-query', connection, sql, filters, sorts, offset, readOnly, reportErrors),
  databaseUpdateCell: (connection: DatabaseConnection, table: TableRef, column: string, rowId: QueryRowId, value: string | null): Promise<QueryRow> =>
    ipcRenderer.invoke('database-update-cell', connection, table, column, rowId, value),
  databaseInsertRow: (connection: DatabaseConnection, table: TableRef, values: InsertValues): Promise<QueryRow> =>
    ipcRenderer.invoke('database-insert-row', connection, table, values),
  databaseDeleteRow: (connection: DatabaseConnection, table: TableRef, rowId: QueryRowId): Promise<void> =>
    ipcRenderer.invoke('database-delete-row', connection, table, rowId),
  databaseViewTable: (connection: DatabaseConnection, table: TableRef, filters: Filter[], sorts: Sort[], offset: number): Promise<DatabaseQueryResult> =>
    ipcRenderer.invoke('database-view-table', connection, table, filters, sorts, offset),
  databaseDownload: (jobId: string, connection: DatabaseConnection, source: DatabaseSource, filters: Filter[], sorts: Sort[], table: string, replace: boolean): Promise<QueryResult> =>
    ipcRenderer.invoke('database-download', jobId, connection, source, filters, sorts, table, replace),
  writeCsv: (path: string, rows: string[][], delimiter: string): Promise<void> => ipcRenderer.invoke('write-csv', path, rows, delimiter),
  chooseCsvPath: (name: string): Promise<string | null> => ipcRenderer.invoke('choose-csv-path', name),
  exportCsv: (jobId: string, source: CsvExportSource, filters: Filter[], sorts: Sort[], path: string, delimiter: string): Promise<CsvExportResult> =>
    ipcRenderer.invoke('export-csv', jobId, source, filters, sorts, path, delimiter),
  writeClipboard: (content: ClipboardContent): Promise<void> => ipcRenderer.invoke('write-clipboard', content),
  copyCells: (jobId: string, source: CsvExportSource, filters: Filter[], sorts: Sort[], selection: CopySelection): Promise<void> =>
    ipcRenderer.invoke('copy-cells', jobId, source, filters, sorts, selection),
  aggregateColumns: (jobId: string, source: CsvExportSource, filters: Filter[], columns: StatsColumn[]): Promise<ColumnStats[]> =>
    ipcRenderer.invoke('aggregate-columns', jobId, source, filters, columns),
  chartRows: (jobId: string, source: CsvExportSource, filters: Filter[], sorts: Sort[], columns: StatsColumn[], limit: number): Promise<ChartRows> =>
    ipcRenderer.invoke('chart-rows', jobId, source, filters, sorts, columns, limit),
  pivotGroups: (jobId: string, source: CsvExportSource, filters: Filter[], query: PivotQuery): Promise<PivotGroups> =>
    ipcRenderer.invoke('pivot-groups', jobId, source, filters, query),
  showItemInFolder: (path: string): Promise<void> => ipcRenderer.invoke('show-item-in-folder', path),
  chooseProjectSavePath: (name: string): Promise<string | null> => ipcRenderer.invoke('choose-project-save-path', name),
  openProject: (): Promise<void> => ipcRenderer.invoke('open-project'),
  openPaths: (paths: string[]): Promise<void> => ipcRenderer.invoke('open-paths', paths),
  chooseSqliteFile: (): Promise<SqliteConnectionConfig | null> => ipcRenderer.invoke('choose-sqlite-file'),
  saveProject: (path: string, manifest: ProjectManifest): Promise<void> => ipcRenderer.invoke('save-project', path, manifest),
  loadProject: (path: string): Promise<ProjectManifest> => ipcRenderer.invoke('load-project', path),
  loadStartupProject: (): Promise<string | null> => ipcRenderer.invoke('load-startup-project'),
  setProjectState: (path: string | null, dirty: boolean): void => ipcRenderer.send('set-project-state', path, dirty),
  onMenuCommand: (callback: (command: MenuCommand) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, command: MenuCommand): void => callback(command);
    ipcRenderer.on('menu-command', listener);
    return () => ipcRenderer.off('menu-command', listener);
  },
  onOpenFiles: (callback: (paths: string[]) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, paths: string[]): void => callback(paths);
    ipcRenderer.on('open-files', listener);
    ipcRenderer.send('listen-open-files');
    return () => ipcRenderer.off('open-files', listener);
  },
  onFullScreenChange: (callback: (fullScreen: boolean) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, fullScreen: boolean): void => callback(fullScreen);
    ipcRenderer.on('full-screen-change', listener);
    return () => ipcRenderer.off('full-screen-change', listener);
  },
  getMcpStatus: (): Promise<McpStatus> => ipcRenderer.invoke('get-mcp-status'),
  setMcpEnabled: (enabled: boolean): Promise<McpStatus> => ipcRenderer.invoke('set-mcp-enabled', enabled),
  onMcpCall: (callback: (tool: string, args: Record<string, unknown>) => Promise<unknown>): (() => void) => {
    const listener = (_event: IpcRendererEvent, id: number, tool: string, args: Record<string, unknown>): void => {
      callback(tool, args).then(
        (result) => ipcRenderer.send('mcp-result', id, result, null),
        (error: unknown) => ipcRenderer.send('mcp-result', id, null, error instanceof Error ? error.message : String(error)),
      );
    };
    ipcRenderer.on('mcp-call', listener);
    ipcRenderer.send('listen-mcp-calls');
    return () => ipcRenderer.off('mcp-call', listener);
  },
  showAppMenu: (x: number, y: number): void => ipcRenderer.send('show-app-menu', x, y),
  getAgentStatus: (agent: Agent, fresh = false): Promise<AgentStatus> => ipcRenderer.invoke('agent-status', agent, fresh),
  installAgentScript: (): Promise<boolean> => ipcRenderer.invoke('agent-install-script'),
  logInToAgent: (agent: Agent): Promise<AgentStatus> => ipcRenderer.invoke('agent-log-in', agent),
  logOutOfAgent: (agent: Agent): Promise<AgentStatus> => ipcRenderer.invoke('agent-log-out', agent),
  onAgentSetupOutput: (callback: (text: string) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, text: string): void => callback(text);
    ipcRenderer.on('agent-setup-output', listener);
    return () => ipcRenderer.off('agent-setup-output', listener);
  },
  getAgentModels: (agent: Agent): Promise<AgentModel[]> => ipcRenderer.invoke('agent-models', agent),
  getAgentUsage: (agent: Agent): Promise<AgentUsage> => ipcRenderer.invoke('agent-usage', agent),
  sendAgentChat: (agent: Agent, chatId: number, text: string, options: AgentChatOptions): Promise<void> => ipcRenderer.invoke('agent-chat-send', agent, chatId, text, options),
  interruptAgentChat: (agent: Agent, chatId: number): Promise<void> => ipcRenderer.invoke('agent-chat-interrupt', agent, chatId),
  closeAgentChat: (agent: Agent, chatId: number): Promise<void> => ipcRenderer.invoke('agent-chat-close', agent, chatId),
  onAgentChatEvent: (callback: (agent: Agent, chatId: number, event: AgentChatEvent) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, agent: Agent, chatId: number, event: AgentChatEvent): void => callback(agent, chatId, event);
    ipcRenderer.on('agent-chat-event', listener);
    return () => ipcRenderer.off('agent-chat-event', listener);
  },
  cancelJob: (jobId: string): Promise<void> => ipcRenderer.invoke('cancel-job', jobId),
  onJobProgress: (jobId: string, callback: (done: number) => void): (() => void) => {
    const listener = (_event: IpcRendererEvent, id: string, done: number): void => {
      if (id === jobId) callback(done);
    };
    ipcRenderer.on('job-progress', listener);
    return () => ipcRenderer.off('job-progress', listener);
  },
};

contextBridge.exposeInMainWorld('versions', versions);
contextBridge.exposeInMainWorld('electron', electron);

export type VersionsApi = typeof versions;
export type ElectronApi = typeof electron;
