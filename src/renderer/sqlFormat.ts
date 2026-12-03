import { format } from 'sql-formatter';
import { findDatabase } from './databaseStore.svelte';

export function formatSql(sql: string, database: string | null): string {
  const engine = findDatabase(database)?.engine ?? 'duckdb';
  return format(sql, { language: engine === 'sqlserver' ? 'transactsql' : engine });
}
