# Decoding masked error messages

Error reports sent to GlitchTip are masked before they leave the user's machine so they don't leak table names, column names, values or file paths. The masking happens in `maskText` in `src/main/errorReporting.ts`, applied to the event message, exception values and stack frame paths.

## How text is masked

Each character is replaced by its class, one character for one code point:

| Original | Masked as |
| --- | --- |
| ASCII uppercase `A`–`Z` | `A` |
| ASCII lowercase `a`–`z` | `a` |
| Any decimal digit (ASCII or not) | `0` |
| Non-ASCII uppercase or titlecase letter (`É`, `Ж`) | `U` |
| Any other non-ASCII character (`é`, `中`, emoji, `→`) | `u` |
| ASCII punctuation, symbols and whitespace | unchanged |

So word lengths, casing, digit counts, punctuation, quotes, parentheses, operators, `^^^` markers and line structure all survive. Stack frame paths starting with `app:///` or `node:` are not masked, so frames inside the app's own bundle are readable.

## Internal column names

The app adds hidden columns to tables and queries (`src/database/index.ts`), so they show up often in DuckDB errors. Recognize them by their masked shape:

| Masked | Original | What it is |
| --- | --- | --- |
| `_aaaaa_aa` | `_super_id` | Row id added to every table (`row_number() OVER () - 1`), used to edit and delete rows. Kept as the last column. |
| `_aaaaa_aa_0` | `_super_id_1`, `_super_id_2`, … | Duplicates DuckDB makes when a query like `SELECT * FROM a JOIN b` copies each table's `_super_id`. Dropped by `dropSuperIdColumns`. |
| `__aaaaa_aaa_aa` | `__super_row_id` | DuckDB's `rowid` aliased when the app reads a table (`SELECT rowid AS "__super_row_id", * ...`), used as the last `ORDER BY` term for a stable sort. |
| `aaaaa_aa` | `super_id` | A `_super_id` column from imported data, renamed by `uniqueColumnNames` (leading underscores stripped). |

A user's own column could have the same shape, so confirm from context, e.g. the identifier appears in `* AAAAAAA ("_aaaaa_aa"), "_aaaaa_aa"` (`* EXCLUDE ("_super_id"), "_super_id"`), `AAAAA "_aaaaa_aa" = $0` (`WHERE "_super_id" = $1`), or `aaa_aaaaaa() AAAA () - 0 AA "_aaaaa_aa"` (`row_number() OVER () - 1 AS "_super_id"`), SQL the user wouldn't have written.

## How to decode

1. Identify the error source from the shape of the prefix. Most come from DuckDB, e.g. `Aaaaaa Aaaaa:` = `Binder Error:`, `Aaaaaa Aaaaa:` = `Parser Error:`, `Aaaaaaa Aaaaa:` = `Catalog Error:`, `Aaaaaaaaaa Aaaaa:` = `Conversion Error:`, `AA Aaaaa:` = `IO Error:`.
2. Match the rest of the message against known message templates of that source by word lengths and punctuation. Search the codebase, `node_modules` (e.g. DuckDB's bundled messages) or the library's source for candidates with the same shape, and confirm every word length matches.
3. In SQL, all-caps words are usually keywords: `AAA` between conditions is `AND`, `AA (...)` is `IN`, `AAAAA` is `WHERE`, `AAAA 0:` is `LINE 1:`. A three-letter all-caps word followed by `(` is usually an aggregate such as `SUM`, `AVG`, `MIN`, `MAX`.
4. Treat user data (identifiers, string literals, numbers, file names) as unrecoverable. Describe only its shape, e.g. "a two-word string literal" or "a four-digit number", and never guess specific values.
5. Report the decoded message, which parts are certain versus inferred, what the error means and how to fix it.

## Example

```
Aaaaaa Aaaaa: AAAAA aaaaaa aaaaaa aaaaaaa aaaaaaaaaa! AAAA 0: ... Aaaaaaa_Aaaa = 'Aaaaaa Aaaaaaa' AAA Aaaaaaa AA (0, 0) AAA AAA(Aaaa_Aaa_Aaa) > 0000 ^^^^^^^^^^^^^^^^^
```

decodes to

```
Binder Error: WHERE clause cannot contain aggregates! LINE 1: ... <column> = '<two words>' AND <column> IN (<n>, <n>) AND SUM(<column>) > <4 digits>
```

The user's query has an aggregate in `WHERE`. The fix is to move that condition to `HAVING` with a `GROUP BY`, or use `QUALIFY` with a window function.
