import { PROJECT_EXTENSION, PROJECT_FILE_VERSION, type ProjectManifest } from '../common/types';
import { reportError } from './errorReporting';
import { cleanIpcError, findDatabase, replaceDatabases, savedDatabases } from './databaseStore.svelte';
import { queries } from './queryStore.svelte';
import { bottomTabs, topTabs } from './tabStore.svelte';
import { csvTables } from './tableStore.svelte';
import { project, projectName } from './projectStore.svelte';
import { toDelimiter } from './preferencesStore.svelte';
import { moveProjectHistory } from './historyStore.svelte';
import { openErrorReport } from './reportStore.svelte';
import { charts } from './chartStore.svelte';

function isSavedResult(database: string | null, name: string): boolean {
  if (database !== null) {
    const db = findDatabase(database);
    return db !== undefined && (db.tables.some((table) => table.name === name) || db.queries.some((query) => query.name === name));
  }
  return csvTables.some((table) => table.name === name) || queries.some((query) => query.name === name);
}

function buildManifest(): ProjectManifest {
  return {
    version: PROJECT_FILE_VERSION,
    databases: savedDatabases(),
    tables: csvTables.map(({ name, columns, origin }) => ({
      name,
      columns: [...columns],
      ...(origin ? { origin: { database: origin.database, name: origin.name, downloadedAt: origin.downloadedAt.toISOString() } } : {}),
    })),
    queries: queries.map(({ name, sql, columns }) => ({ name, sql, columns: [...columns] })),
    charts: charts.filter((chart) => isSavedResult(chart.database, chart.name)).map((chart) => $state.snapshot(chart)),
    ...(project.importDelimiter !== null ? { importDelimiter: project.importDelimiter } : {}),
    ...(project.exportDelimiter !== null ? { exportDelimiter: project.exportDelimiter } : {}),
  };
}

function isPermissionError(error: unknown): boolean {
  return error instanceof Error && /\b(EPERM|EACCES)\b/.test(error.message);
}

async function saveProjectTo(path: string): Promise<boolean> {
  const changes = project.changes;
  await window.electron.saveProject(path, buildManifest());
  if (project.path === null) moveProjectHistory(null, path);
  project.path = path;
  if (project.changes === changes) project.dirty = false;
  return true;
}

// The App Sandbox loses access to a project opened without a dialog, so the user picks where to save it instead.
export async function saveProject(saveAs: boolean): Promise<boolean> {
  if (!saveAs && project.path !== null) {
    try {
      return await saveProjectTo(project.path);
    } catch (error) {
      if (!isPermissionError(error)) throw error;
      reportError('Failed to save the project without permission', error);
    }
  }
  const path = await window.electron.chooseProjectSavePath(projectName(project.path));
  if (path === null) return false;
  return await saveProjectTo(path);
}

export function isProjectFile(path: string): boolean {
  return path.toLowerCase().endsWith(`.${PROJECT_EXTENSION}`);
}

async function loadProject(path: string): Promise<void> {
  const manifest = await window.electron.loadProject(path).catch((error: unknown) => {
    throw cleanIpcError(error);
  });

  for (const tab of [...topTabs.tabs]) {
    if (tab.kind === 'query' && tab.queryName !== null) topTabs.close(tab.id);
  }
  for (const tab of [...bottomTabs.tabs]) bottomTabs.close(tab.id);

  replaceDatabases(manifest.databases ?? []);
  for (const tab of topTabs.tabs) {
    if (tab.database !== null && !findDatabase(tab.database)) tab.database = null;
  }

  csvTables.splice(
    0,
    csvTables.length,
    ...manifest.tables.map(({ name, columns, origin }) => ({
      name,
      columns,
      origin: origin ? { database: origin.database, name: origin.name, downloadedAt: new Date(origin.downloadedAt) } : undefined,
    })),
  );
  queries.splice(0, queries.length, ...manifest.queries.map(({ name, sql, columns }) => ({ name, sql, columns })));
  charts.splice(0, charts.length, ...(manifest.charts ?? []));

  project.importDelimiter = toDelimiter(manifest.importDelimiter);
  project.exportDelimiter = toDelimiter(manifest.exportDelimiter);
  project.path = path;
  project.dirty = false;
}

let starting: Promise<void> = Promise.resolve();

export function startProject(): Promise<void> {
  starting = (async () => {
    const path = await window.electron.loadStartupProject();
    if (path === null) return;
    try {
      await loadProject(path);
    } catch (error) {
      reportError('Failed to reopen a project', error);
      openErrorReport('Sidebar', error instanceof Error ? error.message : String(error));
    }
  })().finally(() => {
    project.started = true;
  });
  return starting;
}

export function projectStarted(): Promise<void> {
  return starting.catch(() => undefined);
}

export async function openProject(path: string): Promise<void> {
  await projectStarted();
  await loadProject(path);
}
