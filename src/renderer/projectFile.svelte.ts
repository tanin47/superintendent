import { PROJECT_EXTENSION, PROJECT_FILE_VERSION, type ProjectManifest } from '../common/types';
import { findDatabase, replaceDatabases, savedDatabases } from './databaseStore.svelte';
import { queries } from './queryStore.svelte';
import { bottomTabs, topTabs } from './tabStore.svelte';
import { csvTables } from './tableStore.svelte';
import { project, projectName } from './projectStore.svelte';
import { toDelimiter } from './preferencesStore.svelte';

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
    ...(project.importDelimiter !== null ? { importDelimiter: project.importDelimiter } : {}),
    ...(project.exportDelimiter !== null ? { exportDelimiter: project.exportDelimiter } : {}),
  };
}

export async function saveProject(saveAs: boolean): Promise<boolean> {
  const path = saveAs || project.path === null
    ? await window.electron.chooseProjectSavePath(projectName(project.path))
    : project.path;
  if (path === null) return false;

  const changes = project.changes;
  await window.electron.saveProject(path, buildManifest());
  project.path = path;
  if (project.changes === changes) project.dirty = false;
  return true;
}

export function isProjectFile(path: string): boolean {
  return path.toLowerCase().endsWith(`.${PROJECT_EXTENSION}`);
}

async function loadProject(path: string): Promise<void> {
  const manifest = await window.electron.loadProject(path);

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

  project.importDelimiter = toDelimiter(manifest.importDelimiter);
  project.exportDelimiter = toDelimiter(manifest.exportDelimiter);
  project.path = path;
  project.dirty = false;
}

let starting: Promise<void> = Promise.resolve();

export function startProject(): Promise<void> {
  starting = (async () => {
    const startup = await window.electron.loadStartupProject();
    if (startup.path === null) {
      replaceDatabases(startup.databases);
      return;
    }
    try {
      await loadProject(startup.path);
    } catch (error) {
      console.error(`Failed to reopen ${startup.path}`, error);
    }
  })();
  return starting;
}

export function projectStarted(): Promise<void> {
  return starting.catch(() => undefined);
}

export async function openProject(givenPath: string | null = null): Promise<boolean> {
  await projectStarted();
  const path = givenPath ?? (await window.electron.chooseProjectOpenPath());
  if (path === null) return false;
  await loadProject(path);
  return true;
}
