import { EDITOR_KEYMAPS, type Preferences } from '../common/types';
import { reportError } from './errorReporting';
import { CSV_DELIMITERS } from '../common/csv';
import { markDirty, project } from './projectStore.svelte';

export type DelimiterKind = 'importDelimiter' | 'exportDelimiter';

const DEFAULT_DELIMITER = ',';

export const preferences = $state<Preferences>({ importDelimiter: null, exportDelimiter: null, keymap: 'normal', reportEmail: null });

export function toDelimiter(value: string | null | undefined): string | null {
  return CSV_DELIMITERS.find((option) => option.value === value)?.value ?? null;
}

function applyPreferences(saved: Preferences): void {
  preferences.importDelimiter = toDelimiter(saved.importDelimiter);
  preferences.exportDelimiter = toDelimiter(saved.exportDelimiter);
  preferences.keymap = saved.keymap;
  preferences.reportEmail = saved.reportEmail;
}

export function restorePreferences(): Promise<void> {
  return window.electron.loadPreferences().then(applyPreferences);
}

export function listenForPreferenceChanges(): () => void {
  return window.electron.onPreferencesChanged(applyPreferences);
}

function persistPreferences(): void {
  window.electron.savePreferences($state.snapshot(preferences)).catch((error) => reportError('Failed to save the preferences', error));
}

export function cycleKeymap(): void {
  preferences.keymap = EDITOR_KEYMAPS[(EDITOR_KEYMAPS.indexOf(preferences.keymap) + 1) % EDITOR_KEYMAPS.length];
  persistPreferences();
}

export function preferredDelimiter(kind: DelimiterKind): string {
  return project[kind] ?? preferences[kind] ?? DEFAULT_DELIMITER;
}

export function rememberDelimiter(kind: DelimiterKind, delimiter: string): void {
  if (project[kind] !== delimiter) {
    project[kind] = delimiter;
    markDirty();
  }
  preferences[kind] = delimiter;
  persistPreferences();
}

export function rememberReportEmail(email: string | null): void {
  if (preferences.reportEmail === email) return;
  preferences.reportEmail = email;
  persistPreferences();
}
