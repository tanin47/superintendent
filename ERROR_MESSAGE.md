# Decoding masked error messages

Error reports sent to GlitchTip are masked before they leave the user's machine so they don't leak table names, column names, values or file paths. The masking happens in `maskText` in `src/main/errorReporting.ts`, applied to the event message, exception values and stack frame paths.

To look up a reported error, use the GlitchTip MCP. The app's project slug is `superintendent`.

## How text is masked

Each character is replaced by its class, one character for one code point:

| Original | Masked as |
| --- | --- |
| ASCII uppercase `A`–`Z` | `A` |
| ASCII lowercase `a`–`z` | `a` |
| Any decimal digit (ASCII or not) | `N` |
| Non-ASCII uppercase or titlecase letter (`É`, `Ж`) | `U` |
| Any other non-ASCII character (`é`, `中`, emoji, `→`) | `u` |
| ASCII punctuation, symbols and whitespace | unchanged |

So word lengths, casing, digit counts, punctuation, quotes, parentheses, operators, `^^^` markers and line structure all survive. Stack frame paths starting with `app:///` or `node:` are not masked, so frames inside the app's own bundle are readable.

## Grouping and tags

Database errors (messages starting with `<Word> Error:` or `<Word> <Word> Error:`) are grouped by their first line with quoted text emptied, so `syntax error at or near "FROM"` and `syntax error at or near "WHERE"` land in the same issue. Open the issue's events to see each message.

Errors from a query tab have extra tags:

- `hint`: the hint the user saw under the error: `one-query`, `missing-column`, `text-as-number`, `python`, `clause-order`, `alias-outside-select`, `spaced-alias`, `missing-comma`, `spaced-column`, `unquoted-text`, `text-as-column`, `group-by`, `missing-from`, `extra-comma`, `cross-source` or `none`. An error with `hint:none` is a candidate for a new hint.
- `kind:user-query`: the database rejected the user's query, as opposed to an error in the app's own code.
- `agent`: `true` when an AI agent wrote and ran the query, `false` when the user ran it. An agent's mistakes rarely call for a hint, since the agent reads the error and retries.

## User reports

When a user clicks Report on an error and sends it, the event isn't masked. It has the tag `user-report:true`, the exception type `UserReport`, the user's email as the event's user if they gave one, and their optional message in the `report` context. Reports are grouped by the error's first line. Read the message as is; there's nothing to decode.

Feedback from the sidebar's "Send feedback" button is also sent unmasked, as an info-level message event (not an exception) with the tags `user-report:true` and `source:Feedback`, the user's email as the event's user if they gave one, and their message as the event's message. The email is optional, so a report without a user is anonymous.

## Internal column names

The app adds hidden columns to tables and queries (`src/database/index.ts`), so they show up often in DuckDB errors. Recognize them by their masked shape:

| Masked | Original | What it is |
| --- | --- | --- |
| `_aaaaa_aa` | `_super_id` | Row id added to every table (`row_number() OVER () - 1`), used to edit and delete rows. Kept as the last column. |
| `_aaaaa_aa_N` | `_super_id_1`, `_super_id_2`, … | Duplicates DuckDB makes when a query like `SELECT * FROM a JOIN b` copies each table's `_super_id`. Dropped by `dropSuperIdColumns`. |
| `__aaaaa_aaa_aa` | `__super_row_id` | DuckDB's `rowid` aliased when the app reads a table (`SELECT rowid AS "__super_row_id", * ...`), used as the last `ORDER BY` term for a stable sort. |
| `aaaaa_aa` | `super_id` | A `_super_id` column from imported data, renamed by `uniqueColumnNames` (leading underscores stripped). |

A user's own column could have the same shape, so confirm from context, e.g. the identifier appears in `* AAAAAAA ("_aaaaa_aa"), "_aaaaa_aa"` (`* EXCLUDE ("_super_id"), "_super_id"`), `AAAAA "_aaaaa_aa" = $N` (`WHERE "_super_id" = $1`), or `aaa_aaaaaa() AAAA () - N AA "_aaaaa_aa"` (`row_number() OVER () - 1 AS "_super_id"`), SQL the user wouldn't have written.

## How to decode

1. Identify the error source from the shape of the prefix. Most come from DuckDB, e.g. `Aaaaaa Aaaaa:` = `Binder Error:`, `Aaaaaa Aaaaa:` = `Parser Error:`, `Aaaaaaa Aaaaa:` = `Catalog Error:`, `Aaaaaaaaaa Aaaaa:` = `Conversion Error:`, `AA Aaaaa:` = `IO Error:`.
2. Match the rest of the message against known message templates of that source by word lengths and punctuation. Search the codebase, `node_modules` (e.g. DuckDB's bundled messages) or the library's source for candidates with the same shape, and confirm every word length matches.
3. In SQL, all-caps words are usually keywords: `AAA` between conditions is `AND`, `AA (...)` is `IN`, `AAAAA` is `WHERE`, `AAAA N:` is `LINE 1:`. A three-letter all-caps word followed by `(` is usually an aggregate such as `SUM`, `AVG`, `MIN`, `MAX`.
4. Treat user data (identifiers, string literals, numbers, file names) as unrecoverable. Describe only its shape, e.g. "a two-word string literal" or "a four-digit number", and never guess specific values.
5. Report the decoded message, which parts are certain versus inferred, what the error means and how to fix it.
6. Conclude whether it's a user error (e.g. a typo or invalid SQL in the user's query) or a real bug in the app that we can fix (e.g. SQL the app generates, a hidden column leaking into a user-facing error, a crash in the app's own code). Give the evidence for the verdict and, for a bug, point to the code that likely causes it.
7. If it's a user error, recommend whether we can add or improve a hint that helps users fix it themselves. Hints live in `queryErrorHint` in `src/common/queryErrorHints.ts` (e.g. suggesting the closest column for a missing one, or explaining that a single-quoted name is text). Say whether an existing hint should have fired, whether the error is common and recognizable enough for a new pattern, and what the hint would say. Recommend no hint when DuckDB's own message is already clear or the mistake is too varied to detect reliably.

## Example

```
Aaaaaa Aaaaa: AAAAA aaaaaa aaaaaa aaaaaaa aaaaaaaaaa! AAAA N: ... Aaaaaaa_Aaaa = 'Aaaaaa Aaaaaaa' AAA Aaaaaaa AA (N, N) AAA AAA(Aaaa_Aaa_Aaa) > NNNN ^^^^^^^^^^^^^^^^^
```

decodes to

```
Binder Error: WHERE clause cannot contain aggregates! LINE 1: ... <column> = '<two words>' AND <column> IN (<n>, <n>) AND SUM(<column>) > <4 digits>
```

The user's query has an aggregate in `WHERE`. The fix is to move that condition to `HAVING` with a `GROUP BY`, or use `QUALIFY` with a window function. This is a user error: the SQL is the user's own and DuckDB rejects it correctly. A hint could suggest `HAVING` or `QUALIFY` when the message is `WHERE clause cannot contain aggregates`.
