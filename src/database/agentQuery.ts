import type {DuckDBConnection} from '@duckdb/node-api'

const TABLE_REFS = new Set(['BASE_TABLE', 'JOIN', 'SUBQUERY', 'EXPRESSION_LIST', 'EMPTY', 'PIVOT', 'TABLE_FUNCTION'])
const TABLE_FUNCTIONS = new Set(['range', 'generate_series', 'unnest', 'json_each', 'json_tree'])
// DuckDB reads a file when a query selects from a name that looks like a path, such as 'data.csv' or 's3://bucket/x'.
const PATH_LIKE = /[./\\:]/

type Node = {[key: string]: unknown}

function isNode(value: unknown): value is Node {
  return typeof value === 'object' && value !== null
}

function isTableRef(node: Node): boolean {
  return 'sample' in node && 'alias' in node && !('modifiers' in node) && !('class' in node)
}

function collectCteNames(node: unknown, names: Set<string>): void {
  if (!isNode(node)) return
  const cteMap = (node.cte_map as {map?: {key?: unknown}[]} | undefined)?.map
  if (Array.isArray(cteMap)) {
    for (const entry of cteMap) if (typeof entry.key === 'string') names.add(entry.key.toLowerCase())
  }
  for (const value of Object.values(node)) collectCteNames(value, names)
}

function isWorkspaceScope(catalog: unknown, schema: unknown): boolean {
  return (catalog === '' || catalog === 'memory') && (schema === '' || schema === 'main')
}

function checkTableRef(node: Node, tables: Set<string>, cteNames: Set<string>): void {
  const type = String(node.type)
  if (type === 'SHOW_REF') throw new Error('AI agents can\'t use DESCRIBE, SHOW or SUMMARIZE in Workspace queries.')
  if (!TABLE_REFS.has(type)) throw new Error(`AI agents can't use ${type.toLowerCase().replaceAll('_', ' ')} in Workspace queries.`)
  if (type === 'BASE_TABLE') {
    const name = String(node.table_name).toLowerCase()
    const known = tables.has(name) || (cteNames.has(name) && !PATH_LIKE.test(name))
    if (!isWorkspaceScope(node.catalog_name, node.schema_name) || !known) {
      throw new Error(`AI agents can only select from Workspace tables and query tables, and "${node.table_name}" isn't one.`)
    }
  }
  if (type === 'TABLE_FUNCTION') {
    const fn = node.function as Node | undefined
    const name = String(fn?.function_name ?? '').toLowerCase()
    if (!TABLE_FUNCTIONS.has(name) || !isWorkspaceScope(fn?.catalog ?? '', fn?.schema ?? '')) {
      throw new Error(`AI agents can't use ${name || 'this table function'} in Workspace queries. They can use ${[...TABLE_FUNCTIONS].join(', ')}.`)
    }
  }
}

function walk(node: unknown, visit: (node: Node) => void): void {
  if (!isNode(node)) return
  if (!Array.isArray(node)) visit(node)
  for (const value of Object.values(node)) walk(value, visit)
}

async function workspaceTables(connection: DuckDBConnection): Promise<Set<string>> {
  const reader = await connection.runAndReadAll(
    `SELECT table_name FROM duckdb_tables() WHERE database_name = current_database() AND schema_name = 'main'
     UNION ALL SELECT view_name FROM duckdb_views() WHERE database_name = current_database() AND schema_name = 'main' AND NOT internal`,
  )
  return new Set(reader.getRows().map((row) => String(row[0]).toLowerCase()))
}

// An agent's query may come from instructions hidden in the data, so it may only read the Workspace's own tables:
// no files, no network, no settings and no other statements.
export async function checkAgentQuery(connection: DuckDBConnection, sql: string): Promise<void> {
  const reader = await connection.runAndReadAll('SELECT json_serialize_sql($1::VARCHAR)', [sql])
  const parsed = JSON.parse(String(reader.getRows()[0][0])) as {error: boolean, error_message?: string, statements?: unknown[]}
  if (parsed.error) {
    if (/only SELECT/i.test(parsed.error_message ?? '')) throw new Error('AI agents can only run SELECT queries in the Workspace.')
    throw new Error(parsed.error_message ?? 'The query couldn\'t be parsed.')
  }
  if (parsed.statements?.length !== 1) throw new Error('Run one statement at a time.')

  const tables = await workspaceTables(connection)
  const cteNames = new Set<string>()
  collectCteNames(parsed.statements[0], cteNames)
  walk(parsed.statements[0], (node) => {
    if (isTableRef(node)) checkTableRef(node, tables, cteNames)
  })
}
