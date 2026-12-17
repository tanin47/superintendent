import {initialize, trackEvent} from '@aptabase/electron/main';
import {reportError} from './errorReporting';
import {app} from 'electron';
import {errorDetails} from '../common/errorDetails';

declare const APTABASE_APP_KEY: string;

export type TrackingProps = Record<string, string | number | boolean>;

const enabled = APTABASE_APP_KEY !== '';

export function initializeTracking(): void {
  if (!enabled) return;
  initialize(APTABASE_APP_KEY, {host: 'https://atb.superintendent.app'}).catch((error) => reportError('Failed to initialize tracking', error));
}

export function track(eventName: string, props?: TrackingProps): void {
  if (!enabled) return;
  trackEvent(eventName, props).catch((error) => reportError('Failed to track an event', error));
}

// A process that is killed or exits cleanly, like the database process of a closed window, didn't crash.
const CRASH_REASONS = new Set(['abnormal-exit', 'crashed', 'oom', 'launch-failed', 'integrity-failure'])

export function trackCrashes(): void {
  process.on('uncaughtExceptionMonitor', (error) => track('crash', {process: 'main', kind: 'uncaught_exception', ...errorDetails(error)}));
  process.on('unhandledRejection', (reason) => {
    console.error('Unhandled rejection', reason);
    track('crash', {process: 'main', kind: 'unhandled_rejection', ...errorDetails(reason)});
  });
  app.on('render-process-gone', (_event, _webContents, details) => {
    if (CRASH_REASONS.has(details.reason)) track('crash', {process: 'renderer', kind: details.reason, code: String(details.exitCode)});
  });
  app.on('child-process-gone', (_event, details) => {
    if (CRASH_REASONS.has(details.reason)) track('crash', {process: details.type, kind: details.reason, code: String(details.exitCode)});
  });
}
