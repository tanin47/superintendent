const SECRET_KEY = /password|passphrase|secret|token|privatekey/i;

export function redactSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (value === null || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, SECRET_KEY.test(key) && entry != null ? '[REDACTED]' : redactSecrets(entry)]),
  );
}
