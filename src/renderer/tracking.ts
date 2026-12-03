import { errorDetails } from '../common/errorDetails';
import { findDatabase } from './databaseStore.svelte';

export type TrackingProps = Record<string, string | number | boolean>;

export function track(eventName: string, props?: TrackingProps): void {
  window.electron.track(eventName, props);
}

export function sourceOf(database: string | null): string {
  return database === null ? 'workspace' : findDatabase(database)?.engine ?? 'unknown';
}

export function trackCrashes(): void {
  window.addEventListener('error', (event) => track('crash', { process: 'renderer', kind: 'uncaught_exception', ...errorDetails(event.error) }));
  window.addEventListener('unhandledrejection', (event) => track('crash', { process: 'renderer', kind: 'unhandled_rejection', ...errorDetails(event.reason) }));
}
