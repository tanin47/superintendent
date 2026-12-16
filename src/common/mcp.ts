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

const TAB_ID_ARG = {type: 'integer', description: 'A tab id from list_tabs.'}

function activateArg(tabs = 'the tab') {
  return {
    type: 'boolean',
    description: `Whether to switch to ${tabs}. Defaults to true. Set it to false to work in the background and keep the user on the tabs they're looking at.`,
  }
}

const TITLES: Record<string, string> = {
  list_sources: 'List sources',
  list_tables: 'List tables',
  import_file: 'Import file',
  rename_table: 'Rename table',
  delete_table: 'Delete table',
  download_to_workspace: 'Download to Workspace',
  list_queries: 'List queries',
  rename_query: 'Rename query',
  delete_query: 'Delete query',
  run_query: 'Run query',
  read_result: 'Read result',
  set_result_tab_filter_and_sort: 'Filter and sort result tab',
  set_result_tab_selection: 'Select in result tab',
  set_result_tab_chart: 'Chart result tab',
  set_result_tab_pivot: 'Pivot result tab',
  list_tabs: 'List tabs',
  open_query_tab: 'Open query tab',
  open_result_tab: 'Open result tab',
  move_tab: 'Move tab',
  set_tab_pinned: 'Pin tab',
  close_tab: 'Close tab',
  show_window: 'Show window',
  list_windows: 'List windows',
}

export function mcpToolTitle(name: string): string {
  return TITLES[name] ?? name.replace(/_/g, ' ').replace(/^./, (letter) => letter.toUpperCase())
}

const PIVOT_ROW_ARG = {
  type: 'object',
  properties: {
    column: {type: 'string'},
  },
  required: ['column'],
}

const PIVOT_FIELD_ARG = {
  type: 'object',
  properties: {
    column: {type: 'string'},
    bucket: {type: 'string', enum: ['day', 'week', 'month', 'quarter', 'year'], description: 'Groups a timestamp column by this period. Ignored for other columns.'},
  },
  required: ['column'],
}

function tool(name: string, description: string, properties: Record<string, unknown> = {}, required: string[] = []) {
  return {name, title: mcpToolTitle(name), description, inputSchema: {type: 'object', properties, ...(required.length > 0 ? {required} : {})}}
}

export const MCP_TOOLS = [
  tool(
    'list_sources',
    'List where queries can run: the Workspace (a local DuckDB holding imported CSVs, downloaded tables and query tables) ' +
      'and the saved databases with their engine, host, port and database name. Credentials are never included.',
  ),
  tool(
    'list_tables',
    'List the tables and their columns in a saved database, or the Workspace\'s tables (imported CSVs and downloaded tables) when database is omitted. ' +
      'Query tables, the Workspace\'s saved queries, are listed by list_queries.',
    {database: DATABASE_ARG},
  ),
  tool(
    'import_file',
    'Import a CSV or Parquet file on this computer into the Workspace as a table, and open it in a result tab. A file ending in .parquet is read as Parquet, and the delimiter and header options are ignored. The user is asked to allow each import.',
    {
      path: {type: 'string', description: 'The absolute path of the CSV or Parquet file.'},
      delimiter: {type: 'string', description: 'The column delimiter. Detected from the file by default, or a comma if it can\'t be detected.'},
      with_header: {type: 'boolean', description: 'Whether the first row holds the column names. Defaults to true.'},
      replace_table: {type: 'string', description: 'The name of a Workspace table to replace with this file. Omit it to create a new table.'},
      activate: activateArg(),
    },
    ['path'],
  ),
  tool(
    'rename_table',
    'Rename a Workspace table.',
    {name: {type: 'string'}, new_name: {type: 'string'}},
    ['name', 'new_name'],
  ),
  tool(
    'delete_table',
    'Delete a Workspace table, and close its tabs.',
    {name: {type: 'string'}},
    ['name'],
  ),
  tool(
    'download_to_workspace',
    'Copy all rows of a saved database\'s table, or of its saved query\'s result, into the Workspace as a table, and open it in a result tab. ' +
      'Workspace query tables can then join it with other Workspace tables. To download only some rows, save a database query that selects them with run_query and download that query.',
    {
      database: {type: 'string', description: 'The name of a saved database from list_sources.'},
      name: {type: 'string', description: 'The table or saved query in that database to download.'},
      new_name: {type: 'string', description: 'The name of the new Workspace table. Defaults to name.'},
      replace_table: {type: 'string', description: 'The name of a Workspace table to replace with the downloaded rows, instead of creating a new table.'},
      activate: activateArg(),
    },
    ['database', 'name'],
  ),
  tool(
    'list_queries',
    'List the saved queries, with their SQL, in a saved database or in the Workspace when database is omitted. ' +
      'In the Workspace, a saved query is a query table: its result is saved as a table, so other Workspace queries can select from it by name. ' +
      'A database\'s saved queries can\'t be used by other queries.',
    {database: DATABASE_ARG},
  ),
  tool(
    'rename_query',
    'Rename a saved query in a saved database, or in the Workspace when database is omitted.',
    {name: {type: 'string'}, new_name: {type: 'string'}, database: DATABASE_ARG},
    ['name', 'new_name'],
  ),
  tool(
    'delete_query',
    'Delete a saved query in a saved database, or in the Workspace when database is omitted, and close its tabs.',
    {name: {type: 'string'}, database: DATABASE_ARG},
    ['name'],
  ),
  tool(
    'run_query',
    'Run a SQL query the same way the Run button does, and save it as a query. It runs in a query tab the user can see, and its result opens in a result tab. ' +
      'In the Workspace, it is saved as a query table. Workspace queries use DuckDB SQL and can select from Workspace tables and query tables by name. ' +
      'A Workspace query must be one SELECT. It can\'t read files or URLs, and its only table functions are range, generate_series, unnest, json_each and json_tree. ' +
      'Database queries use that database\'s own SQL dialect and can only select from its tables, not from its saved queries or the Workspace. ' +
      'Database queries run read-only, so they can\'t change data or tables. To change data, open a query tab with the SQL using open_query_tab and ask the user to review and run it. ' +
      `Returns the query's name, its columns, up to max_rows rows and the total row count when it's known.`,
    {
      sql: {type: 'string', description: 'One SQL statement.'},
      database: DATABASE_ARG,
      name: {type: 'string', description: 'Save the query under this name, replacing the saved query with that name if there is one. Omit it to save under a new random name.'},
      max_rows: {type: 'integer', minimum: 0, maximum: MCP_MAX_ROWS, description: `How many rows to return. Defaults to ${MCP_DEFAULT_ROWS}.`},
      activate: activateArg('the query tab and the result tab'),
    },
    ['sql'],
  ),
  tool(
    'read_result',
    'Read rows from a table, a saved query or an open result tab without running a new query, saving anything or opening tabs. ' +
      'Pass a result tab id to read the rows as the user sees them, with that tab\'s filters and sorts. Pass a name to read a table or saved query as it is. ' +
      'Returns the columns, up to max_rows rows starting at offset, and the total row count when it\'s known.',
    {
      id: {...TAB_ID_ARG, description: 'A result tab id from list_tabs.'},
      name: {type: 'string', description: 'The table or saved query to read. Pass either id or name.'},
      database: DATABASE_ARG,
      offset: {type: 'integer', minimum: 0, description: 'How many rows to skip. Defaults to 0.'},
      max_rows: {type: 'integer', minimum: 0, maximum: MCP_MAX_ROWS, description: `How many rows to return. Defaults to ${MCP_DEFAULT_ROWS}.`},
    },
  ),
  tool(
    'list_tabs',
    'List the open tabs in order: query tabs, which hold SQL editors, and result tabs, which show tables and query results. ' +
      'Each tab has an id that the other tab tools take. A query tab is unsaved when its SQL has edits that haven\'t been run, which closing the tab discards. ' +
      'A pinned tab is one the user or you chose to keep: it stays ahead of the other tabs and can\'t be closed until it is unpinned.',
  ),
  tool(
    'open_query_tab',
    'Open a saved query in a query tab, or open a new query tab with the given SQL without running it. ' +
      'Use it for SQL that changes data, such as UPDATE, INSERT or DELETE, so the user can review it and press Run.',
    {
      name: {type: 'string', description: 'The saved query to open. Omit it to open a new query tab.'},
      database: DATABASE_ARG,
      sql: {type: 'string', description: 'The SQL to put in a new query tab.'},
      activate: activateArg(),
    },
  ),
  tool(
    'open_result_tab',
    'Show a table or a saved query\'s result in a result tab, reusing the tab if it\'s already open.',
    {name: {type: 'string', description: 'The table or saved query to show.'}, database: DATABASE_ARG, activate: activateArg()},
    ['name'],
  ),
  tool(
    'set_result_tab_filter_and_sort',
    'Filter and sort the rows a result tab shows, the same way the user does from its column headers. ' +
      'filters and sorts each replace the tab\'s current ones; omit one to keep it as it is, or pass an empty list to clear it. ' +
      'Filters are combined with AND. Sorts apply in order. ' +
      `Returns the tab's filters, sorts, columns, up to max_rows of its rows and the total row count when it's known.`,
    {
      id: {...TAB_ID_ARG, description: 'A result tab id from list_tabs.'},
      filters: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            column: {type: 'string'},
            op: {type: 'string', enum: ['eq', 'gt', 'lt', 'gte', 'lte', 'is_null', 'is_not_null']},
            value: {type: ['string', 'number', 'boolean'], description: 'The value to compare with. Not used by is_null and is_not_null.'},
          },
          required: ['column', 'op'],
        },
      },
      sorts: {
        type: 'array',
        items: {
          type: 'object',
          properties: {column: {type: 'string'}, direction: {type: 'string', enum: ['asc', 'desc'], description: 'Defaults to asc.'}},
          required: ['column'],
        },
      },
      max_rows: {type: 'integer', minimum: 0, maximum: MCP_MAX_ROWS, description: `How many rows to return. Defaults to ${MCP_DEFAULT_ROWS}.`},
      activate: activateArg(),
    },
    ['id'],
  ),
  tool(
    'set_result_tab_selection',
    'Select rows, columns or a block of cells in a result tab to highlight them for the user, and scroll the tab to them. ' +
      'Pass rows to select whole rows, columns to select whole columns, or both to select the cells where they meet. Pass neither to clear the selection. ' +
      'A selection is one block: the rows must be consecutive and the columns must be next to each other, so filter or sort the tab first to bring the rows together. ' +
      'Rows are numbered from 0 in the order the tab shows them, the same as read_result\'s offset for that tab. list_tabs shows the current selection, including one the user made.',
    {
      id: {...TAB_ID_ARG, description: 'A result tab id from list_tabs.'},
      rows: {
        type: 'object',
        properties: {from: {type: 'integer', minimum: 0}, to: {type: 'integer', minimum: 0, description: 'The last row to select. Defaults to from.'}},
        required: ['from'],
      },
      columns: {type: 'array', items: {type: 'string'}, description: 'The names of the columns to select.'},
      activate: activateArg(),
    },
    ['id'],
  ),
  tool(
    'set_result_tab_chart',
    'Show a result tab as a chart, or switch it back to the table. The chart plots the tab\'s rows as they are, after its filters and sorts, up to the first 50,000 rows. ' +
      'It doesn\'t aggregate, so run a query that groups and sums the rows first, for example one row per month or per category, or pivot the tab with set_result_tab_pivot. ' +
      'When the tab is pivoted, the chart plots the pivot instead: its first row field is the X axis and the other fields split the series, so x, y and split_by can\'t be set. ' +
      'Omitted settings keep their current value, or are picked from the column types when the tab has no chart yet. ' +
      'The chart is saved with the project. Returns the chart settings in use.',
    {
      id: {...TAB_ID_ARG, description: 'A result tab id from list_tabs.'},
      view: {type: 'string', enum: ['chart', 'table'], description: 'Defaults to chart. Pass table to show the rows again; the chart settings are kept.'},
      type: {type: 'string', enum: ['bar', 'line', 'area', 'scatter', 'pie'], description: 'Line or area for a trend over time, bar to compare categories, scatter for two numbers, pie for a few parts of a whole.'},
      x: {type: ['string', 'null'], description: 'The column for the X axis, or the slice labels of a pie. Pass null to use the row number.'},
      y: {type: 'array', items: {type: 'string'}, description: 'The number columns to plot, one series each. A pie or a split chart uses only the first.'},
      split_by: {type: ['string', 'null'], description: 'A column whose values each get their own series, for example a region column to draw one line per region. Pass null to stop splitting.'},
      stacked: {type: 'boolean', description: 'Whether to stack the series of a bar, line or area chart.'},
      log_scale: {type: 'boolean', description: 'Whether the Y axis uses a log scale.'},
      activate: activateArg(),
    },
    ['id'],
  ),
  tool(
    'set_result_tab_pivot',
    'Pivot a result tab, or turn its pivot off. The pivot groups the tab\'s rows, after its filters, by the row fields and the column field, and aggregates one value for each group. ' +
      'The database does the grouping, so it covers every row, not only the loaded ones. The table view shows the pivot grid, and the chart view charts it. ' +
      'Omitted settings keep their current value, or are picked from the column types when the tab has no pivot yet. ' +
      'The pivot is saved with the project. Returns the pivot settings in use.',
    {
      id: {...TAB_ID_ARG, description: 'A result tab id from list_tabs.'},
      enabled: {type: 'boolean', description: 'Defaults to true. Pass false to show the rows again; the pivot settings are kept.'},
      view: {type: 'string', enum: ['table', 'chart'], description: 'Whether to show the pivot as a grid or as a chart. Omit to keep the current view.'},
      rows: {type: 'array', items: PIVOT_ROW_ARG, description: 'The columns to group the rows by, outermost first. Pass an empty list for a single row that aggregates every row.'},
      column: {anyOf: [PIVOT_FIELD_ARG, {type: 'null'}], description: 'The column whose values each get their own column in the grid, or their own series in the chart. Pass null for none.'},
      value: {
        type: 'object',
        properties: {
          aggregate: {type: 'string', enum: ['sum', 'count', 'count_distinct', 'avg', 'max', 'min']},
          column: {type: 'string', description: 'The column to aggregate. Leave it out for count, which counts the rows. Sum, avg, min and max need a number column.'},
        },
        required: ['aggregate'],
        description: 'What to show for each group.',
      },
      activate: activateArg(),
    },
    ['id'],
  ),
  tool(
    'move_tab',
    'Move a tab to a new position among the tabs of its kind. Position 0 is the leftmost. Tabs the user pinned stay ahead of the other tabs.',
    {id: TAB_ID_ARG, index: {type: 'integer', minimum: 0}},
    ['id', 'index'],
  ),
  tool(
    'set_tab_pinned',
    'Pin a query tab or a result tab so it stays open, or unpin it. A pinned tab moves ahead of the tabs that aren\'t pinned, and close_tab and the user\'s Close all tabs and Close other tabs leave it open.',
    {id: TAB_ID_ARG, pinned: {type: 'boolean', description: 'Whether the tab is pinned. Defaults to true.'}},
    ['id'],
  ),
  tool('close_tab', 'Close a query tab or a result tab. It fails for a pinned tab.', {id: TAB_ID_ARG}, ['id']),
  tool('show_window', 'Bring the Superintendent window to the front, restoring it if it\'s minimized, so the user can see what you did.'),
]

const WINDOW_ARG = {type: 'integer', description: 'A window id from list_windows. Omit it to use the window the user used last.'}

// Outside agents can reach every window, so their tools also take the window. The in-app chat stays in its own window.
export const MCP_WINDOW_TOOLS = [
  tool('list_windows', 'List the open Superintendent windows. Each window has its own project with its own Workspace, saved databases, queries and tabs.'),
  ...MCP_TOOLS.map((definition) => ({
    ...definition,
    inputSchema: {...definition.inputSchema, properties: {...definition.inputSchema.properties, window: WINDOW_ARG}},
  })),
]
