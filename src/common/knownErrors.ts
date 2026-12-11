const KNOWN_ERRORS: RegExp[] = [
  /^Canceled$/,
  /^timeout expired$/,
  /^The server requires a password\.$/,
  /^connect ECONNREFUSED /,
  /^The command is disabled and cannot be executed$/,
]

export function isKnownError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return KNOWN_ERRORS.some((pattern) => pattern.test(message))
}
