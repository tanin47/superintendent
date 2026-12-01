Superintendent
===============

Your SQL workspace for CSVs and databases.

Open the app, import your CSV, and write your SQL. No scripts, no CSV cleanup, no terminal. Everything runs on your machine.

Download the app from the [website](https://v2.superintendent.app).

[![Watch the demo](marketing/write_sql.jpg)](marketing/demo.mp4)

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

**Import a CSV**

![Import a CSV](marketing/import_csv.jpg)

**Connect to a database**

![Connect to a database](marketing/connect_database.jpg)

**Write SQL**

![Write SQL](marketing/write_sql.jpg)

**Filter and sort**

![Filter and sort](marketing/filter_and_sort.jpg)

**Edit rows**

![Edit rows](marketing/edit.jpg)

Get started
-----------

1. Download the app from the [website](https://v2.superintendent.app), install it, and open it.
2. Import your CSVs or connect to your databases.
3. Write your SQL: join sources, scroll through rows, and fix values in the grid.

FAQ
---

**Does my data leave my machine?**

No. Query results are pulled into a local workspace and SQL runs there. Nothing is uploaded, and there's no account.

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
