import * as Sentry from '@sentry/electron/utility';
import {isKnownError} from '../common/knownErrors'
import {isReported, markReported} from '../common/reportedErrors'

export function reportError(source: string, error: unknown): void {
  console.error(source, error)
  if (isKnownError(error) || isReported(error)) return
  Sentry.captureException(error, {tags: {source}})
  markReported(error)
}
