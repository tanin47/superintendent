import * as Sentry from '@sentry/electron/renderer';
import { isKnownError } from '../common/knownErrors';
import { isReported, markReported } from '../common/reportedErrors';

export function isIpcError(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith('Error invoking remote method ');
}

export function reportError(source: string, error: unknown, tags: Record<string, string> = {}): void {
  console.error(source, error);
  if (isKnownError(error) || isReported(error) || isIpcError(error)) return;
  Sentry.captureException(error, { tags: { ...tags, source } });
  markReported(error);
}
