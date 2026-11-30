import { findDatabase } from './databaseStore.svelte';

export type TrackingProps = Record<string, string | number | boolean>;

export function track(eventName: string, props?: TrackingProps): void {
  window.electron.track(eventName, props);
}

export function sourceOf(database: string | null): string {
  return database === null ? 'workspace' : findDatabase(database)?.engine ?? 'unknown';
}
