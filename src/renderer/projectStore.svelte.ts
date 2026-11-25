import { PROJECT_EXTENSION } from '../common/types';

export const project = $state<{
  path: string | null;
  started: boolean;
  dirty: boolean;
  changes: number;
  importDelimiter: string | null;
  exportDelimiter: string | null;
}>({
  path: null,
  started: false,
  dirty: false,
  changes: 0,
  importDelimiter: null,
  exportDelimiter: null,
});

export function markDirty(): void {
  project.dirty = true;
  project.changes++;
}

export function projectName(path: string | null): string {
  if (path === null) return 'Untitled';
  const base = path.split(/[\\/]/).pop() ?? path;
  const extension = `.${PROJECT_EXTENSION}`;
  return base.endsWith(extension) ? base.slice(0, -extension.length) : base;
}
