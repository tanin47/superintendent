import { WORKSPACE_EXTENSION } from '../common/types';

export const workspace = $state<{
  path: string | null;
  dirty: boolean;
  changes: number;
  importDelimiter: string | null;
  exportDelimiter: string | null;
}>({
  path: null,
  dirty: false,
  changes: 0,
  importDelimiter: null,
  exportDelimiter: null,
});

export function markDirty(): void {
  workspace.dirty = true;
  workspace.changes++;
}

export function workspaceName(path: string | null): string {
  if (path === null) return 'Workspace';
  const base = path.split(/[\\/]/).pop() ?? path;
  const extension = `.${WORKSPACE_EXTENSION}`;
  return base.endsWith(extension) ? base.slice(0, -extension.length) : base;
}
