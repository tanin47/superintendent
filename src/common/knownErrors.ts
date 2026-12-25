const KNOWN_ERRORS: RegExp[] = [
  /^Canceled$/,
  /^timeout expired$/,
  /^The server requires a password\.$/,
  /^connect (?:ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ETIMEDOUT) /,
  /^getaddrinfo (?:ENOTFOUND|EAI_AGAIN) /,
  /^Access denied for user /,
  /^role ".+" does not exist/,
  /^file is not a database$/,
  /^The command is disabled and cannot be executed$/,
  /^Only one query can run at a time\./,
  / was saved by an older version of Superintendent, /,
]

export function isKnownError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return KNOWN_ERRORS.some((pattern) => pattern.test(message))
}
