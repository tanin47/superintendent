import type {DatabaseEngine} from './types'

export type HintEngine = DatabaseEngine | 'duckdb'
export type HintTable = {name: string, columns: string[]}

const MAX_LISTED_COLUMNS = 30

export const ONE_QUERY_AT_A_TIME = 'Only one query can run at a time. Run each query in its own tab.'

const MISSING_COLUMN_PATTERNS: Record<HintEngine, RegExp[]> = {
  duckdb: [/Referenced column "([^"]+)" not found/, /does not have a column named "([^"]+)"/],
  postgresql: [/column (?:[\w"]+\.)?"([^"]+)" does not exist/, /column \w+\.(\w+) does not exist/],
  mysql: [/Unknown column '(?:[^'.]*\.)?([^']+)' in/],
  sqlite: [/no such column: (?:\w+\.)?([^\n]+)/],
  sqlserver: [/Invalid column name '([^']+)'/],
  snowflake: [/invalid identifier '(?:[^'.]*\.)?"?([^'"]+)"?'/],
  clickhouse: [/Unknown expression (?:or function )?identifier [`']([^`']+)[`']/, /Missing columns: '([^']+)'/],
}

const TEXT_AS_NUMBER_PATTERNS: Record<HintEngine, RegExp[]> = {
  duckdb: [/STRING_LITERAL/, /Could not convert string '/],
  postgresql: [/\bunknown\b[^\n]*\bnot unique\b|\bnot unique\b[^\n]*\bunknown\b/, /invalid input syntax for type/],
  mysql: [],
  sqlite: [],
  sqlserver: [/Conversion failed when converting the n?varchar value '/, /Operand data type n?varchar is invalid/],
  snowflake: [/Numeric value '[^']*' is not recognized/],
  clickhouse: [/Illegal types? [^\n]*String/, /Cannot parse (?:input|string)/],
}

const GENERIC_TEXT_AS_NUMBER: Partial<Record<HintEngine, RegExp>> = {
  duckdb: /STRING_LITERAL/,
  postgresql: /\bunknown\b[^\n]*\bnot unique\b|\bnot unique\b[^\n]*\bunknown\b/,
}

export function quoteColumn(engine: HintEngine, name: string): string {
  if (engine === 'mysql') return `\`${name.replaceAll('`', '``')}\``
  if (engine === 'sqlserver') return `[${name.replaceAll(']', ']]')}]`
  return `"${name.replaceAll('"', '""')}"`
}

function displayColumn(engine: HintEngine, name: string): string {
  const plain = engine === 'postgresql' ? /^[a-z_][a-z0-9_]*$/ : engine === 'snowflake' ? /^[A-Z_][A-Z0-9_]*$/ : /^[A-Za-z_][A-Za-z0-9_]*$/
  return plain.test(name) ? name : quoteColumn(engine, name)
}

function joinWords(words: string[]): string {
  return words.length <= 1 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`
}

function normalize(name: string): string {
  return name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
}

function editDistance(a: string, b: string): number {
  let previous = Array.from({length: b.length + 1}, (_, index) => index)
  for (let i = 1; i <= a.length; i++) {
    const current = [i]
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    previous = current
  }
  return previous[b.length]
}

function closestColumn(name: string, columns: string[]): string | null {
  const normalized = normalize(name)
  const same = columns.find((column) => normalize(column) === normalized)
  if (same !== undefined) return same
  const lower = name.toLowerCase()
  const limit = Math.max(1, Math.floor(lower.length / 4))
  let best: string | null = null
  let bestDistance = limit + 1
  for (const column of columns) {
    const distance = editDistance(lower, column.toLowerCase())
    if (distance < bestDistance) {
      best = column
      bestDistance = distance
    }
  }
  return best
}

function referencedColumns(sql: string, tables: HintTable[]): string[] {
  const names = new Set([...sql.matchAll(/\b(?:from|join)\s+["`[]?([^\s"`\]),;]+)["`\]]?/gi)].map((match) => match[1].split('.').pop()!.toLowerCase()))
  const columns = tables.filter((table) => names.has(table.name.toLowerCase())).flatMap((table) => table.columns)
  return [...new Set(columns)]
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function comparedWord(sql: string, word: string): RegExpExecArray | null {
  const compared = new RegExp(`(?:=|<>|!=|<=|>=|<|>|\\blike|\\bilike)\\s*${word}`, 'i').exec(sql)
  const listed = new RegExp(`\\bin\\s*\\([^)]*?(?<![\\w"'\`.])${word}`, 'i').exec(sql)
  return compared ?? listed
}

function bareComparedWord(sql: string, name: string): string | null {
  return comparedWord(sql, `(${escapeRegExp(name)})(?![\\w"'\`.(])`)?.[1] ?? null
}

function quotedComparedWord(sql: string, name: string): boolean {
  return comparedWord(sql, `"${escapeRegExp(name.replaceAll('"', '""'))}"`) !== null
}

function spacedAliasHint(engine: HintEngine, sql: string, message: string): string | null {
  if (engine !== 'duckdb' && engine !== 'postgresql') return null
  const token = /syntax error at or near "(\w+)"/.exec(message)?.[1]
  if (token === undefined) return null
  const alias = new RegExp(`\\bas\\s+(\\w+)\\s+(${escapeRegExp(token)})\\b`, 'i').exec(sql)
  if (alias === null) return null
  return `To name a column with spaces, put the name in double quotes: AS ${quoteColumn(engine, `${alias[1]} ${alias[2]}`)}.`
}

function multipleStatementsHint(engine: HintEngine, sql: string, message: string): string | null {
  if (engine === 'postgresql' && /cannot insert multiple commands into a prepared statement/.test(message)) return ONE_QUERY_AT_A_TIME
  if (engine === 'snowflake' && /Actual statement count \d+ did not match the desired statement count/.test(message)) return ONE_QUERY_AT_A_TIME
  if (engine === 'clickhouse' && /Multi-statements are not allowed/.test(message)) return ONE_QUERY_AT_A_TIME
  if (engine !== 'mysql') return null
  const near = /You have an error in your SQL syntax;[^\n]* near '([^\n]+)' at line \d+/.exec(message)?.[1]
  if (near === undefined || near.trim() === '') return null
  return new RegExp(`;\\s*${escapeRegExp(near.slice(0, 40))}`).test(sql) ? ONE_QUERY_AT_A_TIME : null
}

function missingColumnHint(engine: HintEngine, sql: string, message: string, columns: string[]): string | null {
  const missing = MISSING_COLUMN_PATTERNS[engine].map((pattern) => pattern.exec(message)?.[1]).find((name) => name !== undefined)?.trim()
  if (missing === undefined) return null
  const closest = columns.length > 0 ? closestColumn(missing, columns) : null
  if (closest !== null && closest !== missing) return `There's no column ${quoteColumn(engine, missing)}. Did you mean ${displayColumn(engine, closest)}?`
  const text = bareComparedWord(sql, missing)
  if (text !== null) return `There's no column ${quoteColumn(engine, missing)}. To compare with the text ${text}, put it in single quotes: '${text.replaceAll("'", "''")}'.`
  if (engine !== 'mysql' && engine !== 'sqlserver' && quotedComparedWord(sql, missing)) {
    return `There's no column ${quoteColumn(engine, missing)}. Double quotes refer to a column. To compare with the text ${missing}, put it in single quotes: '${missing.replaceAll("'", "''")}'.`
  }
  if (columns.length === 0) return null
  const listed = columns.slice(0, MAX_LISTED_COLUMNS).map((column) => displayColumn(engine, column)).join(', ')
  const more = columns.length > MAX_LISTED_COLUMNS ? `, and ${columns.length - MAX_LISTED_COLUMNS} more` : ''
  return `There's no column ${quoteColumn(engine, missing)}. The available columns are: ${listed}${more}.`
}

function textAsNumberHint(engine: HintEngine, sql: string, message: string, columns: string[]): string | null {
  if (!TEXT_AS_NUMBER_PATTERNS[engine].some((pattern) => pattern.test(message))) return null
  const literals = [...sql.matchAll(/'((?:[^']|'')*)'/g)].map((match) => match[1].replaceAll("''", "'"))
  const named = [...new Set(literals)].flatMap((literal) => {
    const column = columns.find((candidate) => candidate.toLowerCase() === literal.toLowerCase())
    return column === undefined ? [] : [{literal, column}]
  })
  if (named.length > 0) {
    const texts = joinWords(named.map(({literal}) => `'${literal.replaceAll("'", "''")}'`))
    const fixed = joinWords(named.map(({column}) => quoteColumn(engine, column)))
    return named.length === 1
      ? `${texts} is text, not a column, because it's in single quotes. Use ${fixed} to refer to the column.`
      : `${texts} are text, not columns, because they're in single quotes. Use ${fixed} to refer to the columns.`
  }
  if (GENERIC_TEXT_AS_NUMBER[engine]?.test(message)) {
    return `Single quotes make text, not a column name. To refer to a column, use ${quoteColumn(engine, 'Column Name')}.`
  }
  return null
}

export type HintKind = 'one-query' | 'missing-column' | 'text-as-number' | 'spaced-alias' | 'cross-source'
export type QueryErrorHint = {kind: HintKind, text: string}

function hinted(kind: HintKind, text: string | null): QueryErrorHint | null {
  return text === null ? null : {kind, text}
}

export function queryErrorHint(engine: HintEngine, sql: string, message: string, tables: HintTable[]): QueryErrorHint | null {
  const columns = referencedColumns(sql, tables)
  return hinted('one-query', multipleStatementsHint(engine, sql, message))
    ?? hinted('missing-column', missingColumnHint(engine, sql, message, columns))
    ?? hinted('text-as-number', textAsNumberHint(engine, sql, message, columns))
    ?? hinted('spaced-alias', spacedAliasHint(engine, sql, message))
}
