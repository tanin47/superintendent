import type { Preferences } from '../common/types';
import { CSV_DELIMITERS } from '../common/csv';
import { markDirty, workspace } from './workspaceStore.svelte';

export type DelimiterKind = 'importDelimiter' | 'exportDelimiter';

const DEFAULT_DELIMITER = ',';

export const preferences = $state<Preferences>({ importDelimiter: null, exportDelimiter: null, vimMode: false });

export function toDelimiter(value: string | null | undefined): string | null {
  return CSV_DELIMITERS.find((option) => option.value === value)?.value ?? null;
}

export function restorePreferences(): Promise<void> {
  return window.electron.loadPreferences().then((saved) => {
    preferences.importDelimiter = toDelimiter(saved.importDelimiter);
    preferences.exportDelimiter = toDelimiter(saved.exportDelimiter);
    preferences.vimMode = saved.vimMode;
  });
}

function persistPreferences(): void {
  window.electron.savePreferences($state.snapshot(preferences)).catch((error) => console.error('Failed to save the preferences', error));
}

export function setVimMode(enabled: boolean): void {
  preferences.vimMode = enabled;
  persistPreferences();
}

export function preferredDelimiter(kind: DelimiterKind): string {
  return workspace[kind] ?? preferences[kind] ?? DEFAULT_DELIMITER;
}

export function rememberDelimiter(kind: DelimiterKind, delimiter: string): void {
  if (workspace[kind] !== delimiter) {
    workspace[kind] = delimiter;
    markDirty();
  }
  preferences[kind] = delimiter;
  persistPreferences();
}
