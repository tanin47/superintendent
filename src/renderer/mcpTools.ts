import { MCP_DEFAULT_ROWS, MCP_MAX_ROWS } from '../common/mcp';
import { isSnowflakeConnection, isSqliteConnection } from '../common/types';
import type { DatabaseConnection, QueryResult } from '../common/types';
import { databases, databasesRestored, ENGINES, findDatabase, refreshDatabase, type Database } from './databaseStore.svelte';
import { queries } from './queryStore.svelte';
import { runTabQuery } from './queryRunner';
import { csvTables } from './tableStore.svelte';
import { topTabs } from './tabStore.svelte';

const MAX_CELL_LENGTH = 1000;

type Args = Record<string, unknown>;

function optionalString(args: Args, key: string): string | null {
  const value = args[key];
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new Error(`${key} must be a string.`);
  return value;
}

function requireDatabase(name: string): Database {
  const db = findDatabase(name);
  if (!db?.connection) throw new Error(`There's no saved database named "${name}". Call list_sources to see the databases.`);
  return db;
}

// Only these settings reach the agent. Passwords, tokens, keys, passphrases and user names never do.
function describeConnection(connection: DatabaseConnection): Record<string, string | number> {
  if (isSqliteConnection(connection)) return { file: connection.file };
  if (isSnowflakeConnection(connection)) {
    return { account: connection.account, database: connection.database, schema: connection.schema, warehouse: connection.warehouse };
  }
  return { host: connection.host, port: connection.port, database: connection.database };
}

function listSources(): unknown {
  return {
    workspace: {
      engine: 'DuckDB',
      tables: [...csvTables.map((table) => table.name), ...queries.map((query) => query.name)],
    },
    databases: databases
      .filter((db) => db.connection)
      .map((db) => ({ name: db.name, engine: ENGINES[db.engine].label, ...describeConnection(db.connection!) })),
  };
}

async function listTables(args: Args): Promise<unknown> {
  const name = optionalString(args, 'database');
  if (name === null) {
    return [...csvTables, ...queries].map((table) => ({ name: table.name, columns: [...table.columns] }));
  }
  const db = requireDatabase(name);
  await refreshDatabase(db.name);
  return db.tables.map((table) => ({ name: table.name, columns: table.columns.map((column) => ({ name: column.name, type: column.tpe })) }));
}

function formatCell(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'bigint') return Number.isSafeInteger(Number(value)) ? Number(value) : String(value);
  if (typeof value === 'string' && value.length > MAX_CELL_LENGTH) return `${value.slice(0, MAX_CELL_LENGTH)}… (${value.length} characters)`;
  return value;
}

function maxRows(args: Args): number {
  const value = args.max_rows ?? MCP_DEFAULT_ROWS;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) throw new Error('max_rows must be a whole number.');
  return Math.min(value, MCP_MAX_ROWS);
}

function describeResult(result: QueryResult, limit: number): unknown {
  const rows = result.rows.slice(0, limit).map((row) => row.values.map(formatCell));
  const knownCount = !result.hasMore || result.count > result.rows.length;
  return {
    name: result.name,
    columns: result.columns.map((column) => ({ name: column.name, type: column.tpe })),
    rows,
    totalRows: knownCount ? result.count : null,
    hasMoreRows: knownCount ? result.count > rows.length : true,
  };
}

async function runQuery(args: Args): Promise<unknown> {
  const sql = optionalString(args, 'sql');
  if (sql === null || sql.trim() === '') throw new Error('sql can\'t be empty.');
  const database = optionalString(args, 'database');
  if (database !== null) requireDatabase(database);
  const limit = maxRows(args);
  const tab = topTabs.add('query', 'New query', { sql, database });
  return describeResult(await runTabQuery(tab, sql), limit);
}

async function callTool(tool: string, args: Args): Promise<unknown> {
  await databasesRestored();
  switch (tool) {
    case 'list_sources':
      return listSources();
    case 'list_tables':
      return listTables(args);
    case 'run_query':
      return runQuery(args);
    default:
      throw new Error(`Unknown tool: ${tool}`);
  }
}

export function listenForMcpCalls(): () => void {
  return window.electron.onMcpCall(callTool);
}
