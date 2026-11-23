import { format } from 'sql-formatter';
import { findDatabase } from './databaseStore.svelte';

export function formatSql(sql: string, database: string | null): string {
  return format(sql, { language: findDatabase(database)?.engine ?? 'duckdb' });
}
