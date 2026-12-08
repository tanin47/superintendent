import * as Sentry from '@sentry/electron/utility';

export function reportError(source: string, error: unknown): void {
  console.error(source, error)
  Sentry.captureException(error, {tags: {source}})
}
