import * as Sentry from '@sentry/electron/renderer';
import { isKnownError } from '../common/knownErrors';

export function reportError(source: string, error: unknown): void {
  console.error(source, error);
  if (isKnownError(error)) return;
  Sentry.captureException(error, { tags: { source } });
}
