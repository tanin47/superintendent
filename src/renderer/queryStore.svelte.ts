export type SavedQuery = { name: string; sql: string };

export const queries = $state<SavedQuery[]>([]);

export function deleteQuery(name: string): void {
  const index = queries.findIndex((query) => query.name === name);
  if (index !== -1) queries.splice(index, 1);
}

export function renameQuery(from: string, to: string): void {
  const query = queries.find((query) => query.name === from);
  if (query) query.name = to;
}

export function saveQuery(name: string, sql: string): void {
  const existing = queries.find((query) => query.name === name);
  if (existing) {
    existing.sql = sql;
  } else {
    queries.push({ name, sql });
  }
}
