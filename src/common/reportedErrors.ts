const reported = new WeakSet<object>()

export function markReported<T>(error: T): T {
  if (typeof error === 'object' && error !== null) reported.add(error)
  return error
}

export function isReported(error: unknown): boolean {
  return typeof error === 'object' && error !== null && reported.has(error)
}
