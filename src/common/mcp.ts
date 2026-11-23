export const MCP_DEFAULT_PORT = 7873

export interface McpStatus {
  enabled: boolean
  running: boolean
  url: string
  token: string
  error: string | null
}

export const MCP_MAX_ROWS = 500

export const MCP_DEFAULT_ROWS = 100

const DATABASE_ARG = {
  type: 'string',
  description: 'The name of a saved database from list_sources. Omit it to use the Workspace.',
}

export const MCP_TOOLS = [
  {
    name: 'list_sources',
    description:
      'List where queries can run: the Workspace (a local DuckDB holding imported CSVs, downloaded tables and saved query results) ' +
      'and the saved databases with their engine, host, port and database name. Credentials are never included.',
    inputSchema: {type: 'object', properties: {}},
  },
  {
    name: 'list_tables',
    description: 'List the tables and their columns in a saved database, or in the Workspace when database is omitted.',
    inputSchema: {type: 'object', properties: {database: DATABASE_ARG}},
  },
  {
    name: 'run_query',
    description:
      'Run a SQL query the same way the Run button does. It opens in a new query tab so the user can see it, and its result opens in a result tab. ' +
      'Workspace queries use DuckDB SQL, and each result is saved as a new Workspace table that later Workspace queries can select from. ' +
      'Database queries use that database\'s own SQL dialect and can only use its tables. ' +
      `Returns the result's name, its columns, up to max_rows rows and the total row count when it's known.`,
    inputSchema: {
      type: 'object',
      properties: {
        sql: {type: 'string', description: 'One SQL statement.'},
        database: DATABASE_ARG,
        max_rows: {type: 'integer', minimum: 0, maximum: MCP_MAX_ROWS, description: `How many rows to return. Defaults to ${MCP_DEFAULT_ROWS}.`},
      },
      required: ['sql'],
    },
  },
]
