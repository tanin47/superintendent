export const workspace = $state<{ path: string | null; dirty: boolean; changes: number }>({ path: null, dirty: false, changes: 0 });

export function markDirty(): void {
  workspace.dirty = true;
  workspace.changes++;
}

export function workspaceName(path: string | null): string {
  if (path === null) return 'Workspace';
  const base = path.split(/[\\/]/).pop() ?? path;
  return base.replace(/\.superdb$/, '');
}
