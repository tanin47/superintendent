import * as Sentry from '@sentry/electron/main';
import type {ErrorEvent} from '@sentry/electron/main';
import {app, ipcMain, type IpcMainInvokeEvent} from 'electron';
import {isKnownError} from '../common/knownErrors';
import {isReported, markReported} from '../common/reportedErrors';
import type {ErrorReport} from '../common/types';

declare const SENTRY_ENVIRONMENT: string;

const REMOVED_INTEGRATIONS = new Set([
  'SentryMinidump',
  // GlitchTip doesn't support sessions
  'MainProcessSession',
  'Console',
  'LocalVariables',
  'LocalVariablesAsync',
  'ElectronNet',
  'NodeFetch',
]);

const KEPT_BREADCRUMB_CATEGORIES = new Set(['electron', 'child-process']);
const DROPPED_BREADCRUMB_MESSAGES = new Set(['screen.display-metrics-changed']);
const DATABASE_ERROR = /^[A-Z][a-z]+(?: [A-Z][a-z]+)? Error: /;
const USER_REPORT_TAG = 'user-report';
const FLUSH_TIMEOUT_MS = 10000;

export function maskText(text: string): string {
  return text.replace(/[A-Za-z0-9]|[^\x00-\x7F]/gu, (char) => {
    if (/[A-Z]/.test(char)) return 'A';
    if (/[a-z]/.test(char)) return 'a';
    if (/\p{Nd}/u.test(char)) return 'N';
    if (/\p{Lu}|\p{Lt}/u.test(char)) return 'U';
    return 'u';
  });
}

function maskPath(path: string): string {
  return path.startsWith('app:///') || path.startsWith('node:') ? path : maskText(path);
}

function errorTemplate(message: string): string | null {
  if (!DATABASE_ERROR.test(message)) return null;
  return maskText(message.split('\n')[0].replace(/"(?:[^"]|"")*"/g, '""').replace(/'(?:[^']|'')*'/g, "''"));
}

function mask(event: ErrorEvent): void {
  const template = errorTemplate(event.exception?.values?.at(-1)?.value ?? '');
  if (template !== null) event.fingerprint = [template];
  if (event.message) event.message = maskText(event.message);
  for (const exception of event.exception?.values ?? []) {
    if (exception.value) exception.value = maskText(exception.value);
    for (const frame of exception.stacktrace?.frames ?? []) {
      if (frame.filename) frame.filename = maskPath(frame.filename);
      if (frame.abs_path) frame.abs_path = maskPath(frame.abs_path);
    }
  }
  delete event.user;
}

function scrub(event: ErrorEvent): ErrorEvent {
  if (event.tags?.[USER_REPORT_TAG] !== 'true') mask(event);
  for (const exception of event.exception?.values ?? []) {
    for (const frame of exception.stacktrace?.frames ?? []) delete frame.vars;
  }
  event.breadcrumbs = event.breadcrumbs?.filter((breadcrumb) =>
    KEPT_BREADCRUMB_CATEGORIES.has(breadcrumb.category ?? '') && !DROPPED_BREADCRUMB_MESSAGES.has(breadcrumb.message ?? ''));
  delete event.extra;
  delete event.request;
  delete event.server_name;
  return event;
}

export function initializeErrorReporting(): void {
  Sentry.init({
    enabled: !app.commandLine.hasSwitch('e2e-machine-file'),
    environment: SENTRY_ENVIRONMENT,
    dsn: 'https://6efad08f7d3a4a5ba5b63f9d7906090c@g.superintendent.app/1',
    includeServerName: false,
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      graphQL: {document: false, variables: false},
      genAI: {inputs: false, outputs: false},
      mcp: {inputs: false, outputs: false},
      databaseQueryData: false,
      queues: false,
    },
    integrations: (defaults) => defaults.filter((integration) => !REMOVED_INTEGRATIONS.has(integration.name)),
    beforeSend: scrub,
  });
}

export function reportError(source: string, error: unknown, tags: Record<string, string> = {}): void {
  console.error(source, error);
  if (isKnownError(error) || isReported(error)) return;
  Sentry.captureException(error, {tags: {...tags, source}});
  markReported(error);
}

export async function sendErrorReport({source, error, email, message}: ErrorReport): Promise<void> {
  const tags = {source, [USER_REPORT_TAG]: 'true'};
  const user = email === null ? undefined : {email};
  if (error === null) {
    Sentry.captureMessage(message, {level: 'info', tags, user, fingerprint: [USER_REPORT_TAG, 'feedback', message]});
  } else {
    const reported = new Error(error);
    reported.name = 'UserReport';
    Sentry.captureException(reported, {tags, user, contexts: {report: {message}}, fingerprint: [USER_REPORT_TAG, error.split('\n')[0]]});
  }
  if (!await Sentry.flush(FLUSH_TIMEOUT_MS)) throw new Error("Couldn't send the report. Check your internet connection and try again.");
}

export function handle(channel: string, listener: (event: IpcMainInvokeEvent, ...args: any[]) => unknown): void {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      return await listener(event, ...args);
    } catch (error) {
      reportError(`Failed to handle ${channel}`, error);
      throw error;
    }
  });
}
