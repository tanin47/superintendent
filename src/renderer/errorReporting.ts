import * as Sentry from '@sentry/electron/renderer';

export function reportError(source: string, error: unknown): void {
  console.error(source, error);
  Sentry.captureException(error, { tags: { source } });
}
