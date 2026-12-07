Superintendent
===============

[![Test (Mac)](https://github.com/tanin47/superintendent/actions/workflows/test-mac.yml/badge.svg)](https://github.com/tanin47/superintendent/actions/workflows/test-mac.yml)
[![Test (Windows)](https://github.com/tanin47/superintendent/actions/workflows/test-windows.yml/badge.svg)](https://github.com/tanin47/superintendent/actions/workflows/test-windows.yml)
[![Test (Linux)](https://github.com/tanin47/superintendent/actions/workflows/test-linux.yml/badge.svg)](https://github.com/tanin47/superintendent/actions/workflows/test-linux.yml)
[![License: MIT](https://img.shields.io/github/license/tanin47/superintendent)](LICENSE)

Your SQL workspace for CSVs and databases.

Open the app, import your CSV, and write your SQL. No scripts, no CSV cleanup, no terminal. Everything runs on your machine.

Import CSV and Parquet files, and connect to PostgreSQL, MySQL, SQL Server, SQLite, ClickHouse, and Snowflake.

Download the app from the [website](https://superintendent.app). Available for Mac, Windows, and Linux (.deb and .rpm).

[Demo](https://github.com/user-attachments/assets/b7a08a08-1786-44bd-880c-e17422940c42)

Features
--------

- **Join data across sources**: Pull CSVs and query results from databases like PostgreSQL, ClickHouse, and Snowflake into one workspace and join them with plain SQL. No ETL, no staging tables.
- **Clean CSVs on import**: Messy column names are cleaned up, duplicate column names are made unique, and data types are detected automatically.
- **Inspect and edit every row**: Scroll through millions of rows, spot bad values, and fix them right in the grid.
- **Save your workspace**: Keep your validation queries and rerun them after a migration or a backfill.
- **Work with Claude Code and Codex in the app**: Ask an AI agent to import data, write queries, and explore results right inside the app.
- **Connect other AI agents with MCP**: The built-in MCP server lets any MCP-capable agent work with your workspace.
- **Your data stays on your machine**: Queries run locally. Nothing is uploaded, and there's no account.

Screenshots
-----------

<table>
  <tr>
    <td align="center"><a href="marketing/mac/import_csv.jpg"><img src="marketing/mac/import_csv.jpg" width="260" alt="Import a CSV"></a><br>Import a CSV</td>
    <td align="center"><a href="marketing/mac/connect_database.jpg"><img src="marketing/mac/connect_database.jpg" width="260" alt="Connect to a database"></a><br>Connect to a database</td>
    <td align="center"><a href="marketing/mac/write_sql.jpg"><img src="marketing/mac/write_sql.jpg" width="260" alt="Write SQL"></a><br>Write SQL</td>
  </tr>
  <tr>
    <td align="center"><a href="marketing/mac/filter_and_sort.jpg"><img src="marketing/mac/filter_and_sort.jpg" width="260" alt="Filter and sort"></a><br>Filter and sort</td>
    <td align="center"><a href="marketing/mac/edit.jpg"><img src="marketing/mac/edit.jpg" width="260" alt="Edit rows"></a><br>Edit rows</td>
  </tr>
</table>

Get started
-----------

1. Download the app from the [website](https://superintendent.app), install it, and open it.
2. Import your CSVs or connect to your databases.
3. Write your SQL: join sources, scroll through rows, and fix values in the grid.

FAQ
---

**Does my data leave my machine?**

No. Query results are pulled into a local workspace and SQL runs there. Nothing is uploaded, and there's no account.

**Does Superintendent track me?**

Only anonymous usage patterns, like which features get used, and the types of errors that happen, like an error code when a query fails, through [Aptabase](https://aptabase.com). We don't collect anything that identifies you, and none of your data, queries, files, or error messages are ever sent.

**Do edits in the grid change my database?**

Only when you ask. You edit one cell at a time and confirm each change. Edits work only on tables with a primary key, so each edit touches exactly one row. Query results are read-only. Editing an imported CSV changes the workspace copy, not the original file.

**Why not just use a Python script, DuckDB, or SQLite?**

They take CSVs as they are, so you have to fix column names and types first. Superintendent cleans CSVs on import and lets you save your checks and rerun them later.

**Is it really free?**

Yes. Superintendent is free and open source.

Development
-----------

See [DEVELOP.md](DEVELOP.md) for how to set up, run tests, and build the app.

License
-------

[MIT](LICENSE)
