import { WORKSPACE_EXTENSION, WORKSPACE_FILE_VERSION, type WorkspaceManifest } from '../common/types';
import { queries } from './queryStore.svelte';
import { bottomTabs, topTabs } from './tabStore.svelte';
import { csvTables } from './tableStore.svelte';
import { workspace, workspaceName } from './workspaceStore.svelte';
import { toDelimiter } from './preferencesStore.svelte';

function buildManifest(): WorkspaceManifest {
  return {
    version: WORKSPACE_FILE_VERSION,
    tables: csvTables.map(({ name, columns, origin }) => ({
      name,
      columns: [...columns],
      ...(origin ? { origin: { database: origin.database, name: origin.name, downloadedAt: origin.downloadedAt.toISOString() } } : {}),
    })),
    queries: queries.map(({ name, sql, columns }) => ({ name, sql, columns: [...columns] })),
    ...(workspace.importDelimiter !== null ? { importDelimiter: workspace.importDelimiter } : {}),
    ...(workspace.exportDelimiter !== null ? { exportDelimiter: workspace.exportDelimiter } : {}),
  };
}

export async function saveWorkspace(saveAs: boolean): Promise<boolean> {
  const path = saveAs || workspace.path === null
    ? await window.electron.chooseWorkspaceSavePath(workspaceName(workspace.path))
    : workspace.path;
  if (path === null) return false;

  const changes = workspace.changes;
  await window.electron.saveWorkspace(path, buildManifest());
  workspace.path = path;
  if (workspace.changes === changes) workspace.dirty = false;
  return true;
}

export function isWorkspaceFile(path: string): boolean {
  return path.toLowerCase().endsWith(`.${WORKSPACE_EXTENSION}`);
}

export async function openWorkspace(givenPath: string | null = null): Promise<boolean> {
  const path = givenPath ?? (await window.electron.chooseWorkspaceOpenPath());
  if (path === null) return false;

  const manifest = await window.electron.loadWorkspace(path);

  for (const tab of [...topTabs.tabs]) {
    if (tab.database === null && tab.kind === 'query' && tab.queryName !== null) topTabs.close(tab.id);
  }
  for (const tab of [...bottomTabs.tabs]) {
    if (tab.database === null) bottomTabs.close(tab.id);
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

  workspace.importDelimiter = toDelimiter(manifest.importDelimiter);
  workspace.exportDelimiter = toDelimiter(manifest.exportDelimiter);
  workspace.path = path;
  workspace.dirty = false;
  return true;
}
