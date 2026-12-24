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
  const alias = new RegExp(`\\bas\\s+(\\w+)\\s+(${escapeRegExp(token)})\\b(?!\\s*\\()`, 'i').exec(sql)
  if (alias === null) return null
  return `To name a column with spaces, put the name in double quotes: AS ${quoteColumn(engine, `${alias[1]} ${alias[2]}`)}.`
}

function missingCommaHint(engine: HintEngine, sql: string, message: string): string | null {
  if (engine !== 'duckdb' && engine !== 'postgresql') return null
  const token = /syntax error at or near "(\w+|\()"/.exec(message)?.[1]
  if (token === undefined) return null
  if (token === '(') {
    if (engine !== 'duckdb') return null
    const text = sql.trim()
    const offset = errorOffset(text, message)
    if (offset === null || text[offset] !== '(') return null
    const call = /(?<![\w"'`.])(\w+)\s+(\w+)\s*$/.exec(text.slice(0, offset))
    if (call === null || isKeyword(call[1]) || isKeyword(call[2])) return null
    return `Is a comma missing before ${call[2]}? Separate the columns in the SELECT list with commas.`
  }
  const call = new RegExp(`\\bas\\s+\\w+\\s+(${escapeRegExp(token)})\\s*\\(`, 'i').exec(sql)
  if (call === null) return null
  return `Is a comma missing before ${call[1]}? Separate the columns in the SELECT list with commas.`
}

const KEYWORDS = new Set([
  'ALL', 'AND', 'ANY', 'AS', 'ASC', 'BETWEEN', 'BY', 'CASE', 'CAST', 'CROSS', 'DESC', 'DISTINCT', 'ELSE', 'END', 'EXCEPT', 'EXISTS', 'FILTER', 'FROM', 'FULL',
  'GROUP', 'HAVING', 'ILIKE', 'IN', 'INNER', 'INTERSECT', 'INTERVAL', 'IS', 'JOIN', 'LEFT', 'LIKE', 'LIMIT', 'NOT', 'NULL', 'OFFSET', 'ON', 'OR', 'ORDER',
  'OUTER', 'OVER', 'PARTITION', 'QUALIFY', 'RIGHT', 'SELECT', 'THEN', 'UNION', 'USING', 'WHEN', 'WHERE', 'WINDOW', 'WITH',
])

function isKeyword(word: string): boolean {
  return KEYWORDS.has(word.toUpperCase())
}

function errorToken(engine: HintEngine, sql: string, message: string): {text: string, offset: number, token: string} | null {
  if (engine !== 'duckdb') return null
  const token = /syntax error at or near "(\w+)"/.exec(message)?.[1]
  if (token === undefined) return null
  const text = sql.trim()
  const offset = errorOffset(text, message)
  if (offset === null || text.slice(offset, offset + token.length).toLowerCase() !== token.toLowerCase()) return null
  return {text, offset, token: text.slice(offset, offset + token.length)}
}

function spacedColumnHint(engine: HintEngine, sql: string, message: string, columns: string[]): QueryErrorHint | null {
  const error = errorToken(engine, sql, message)
  if (error === null) return null
  const before = /(?<![\w"'`.])((?:\w+\s+){1,3})$/.exec(error.text.slice(0, error.offset))?.[1].trim().split(/\s+/) ?? []
  const after = /^(?:\s+\w+(?![\w"'`.(])){0,3}/.exec(error.text.slice(error.offset + error.token.length))![0].trim().split(/\s+/).filter(Boolean)
  for (let size = before.length + 1 + after.length; size >= 2; size--) {
    for (let start = Math.max(0, before.length + 1 - size); start <= before.length && start + size <= before.length + 1 + after.length; start++) {
      const words = [...before, error.token, ...after].slice(start, start + size)
      const column = columns.find((candidate) => normalize(candidate) === normalize(words.join('')))
      if (column !== undefined) return {kind: 'spaced-column', text: `There's no column ${words.join(' ')}. Did you mean ${displayColumn(engine, column)}?`}
    }
  }
  const previous = before.at(-1)
  if (previous === undefined || isKeyword(previous) || isKeyword(error.token)) return null
  const compared = /(?:=|<>|!=|<=|>=|<|>|\blike|\bilike)\s*(\w+)\s+$/i.test(error.text.slice(0, error.offset))
  const stop = after.findIndex(isKeyword)
  const rest = stop === -1 ? after : after.slice(0, stop)
  const name = [previous, error.token, ...(compared ? rest : [])].join(' ')
  return compared
    ? {kind: 'unquoted-text', text: `To compare with the text ${name}, put it in single quotes: '${name.replaceAll("'", "''")}'.`}
    : {kind: 'spaced-column', text: `To refer to a column with spaces, put the name in double quotes: ${quoteColumn(engine, name)}.`}
}

function literalColumnHint(engine: HintEngine, sql: string, message: string, columns: string[]): string | null {
  if (engine !== 'duckdb') return null
  if (!/ORDER BY non-integer literal has no effect/.test(message)) return null
  const text = sql.trim()
  const offset = errorOffset(text, message)
  if (offset === null) return null
  const literal = /^'((?:[^']|'')*)'/.exec(text.slice(offset))?.[1].replaceAll("''", "'")
  if (literal === undefined) return null
  const column = columns.find((candidate) => candidate.toLowerCase() === literal.toLowerCase())
    ?? columns.find((candidate) => normalize(candidate) === normalize(literal))
    ?? literal
  return `'${literal.replaceAll("'", "''")}' is text, not a column, because it's in single quotes. To sort by the column, use ${quoteColumn(engine, column)}.`
}

const CLAUSE_ORDER = ['WITH', 'SELECT', 'FROM', 'WHERE', 'GROUP BY', 'HAVING', 'QUALIFY', 'ORDER BY', 'LIMIT']
const CLAUSE_WORDS: Record<string, string> = {WITH: 'WITH', SELECT: 'SELECT', FROM: 'FROM', WHERE: 'WHERE', GROUP: 'GROUP BY', HAVING: 'HAVING', QUALIFY: 'QUALIFY', ORDER: 'ORDER BY', LIMIT: 'LIMIT'}
const NO_ALIAS_CLAUSES = new Set(['WHERE', 'GROUP BY', 'HAVING', 'QUALIFY', 'ORDER BY'])
const SQL_TOKEN = /'(?:[^']|'')*'?|"(?:[^"]|"")*"?|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|[()]|[A-Za-z_]\w*/g

function errorOffset(sql: string, message: string): number | null {
  const match = /\nLINE (\d+): (\.\.\.)?([^\n]*)\n( *)\^/.exec(message)
  if (match === null) return null
  const lines = sql.split('\n')
  const index = Number(match[1]) - 1
  const line = lines[index]
  if (line === undefined) return null
  const column = match[4].length - `LINE ${match[1]}: `.length - (match[2]?.length ?? 0)
  const start = match[2] ? line.indexOf(match[3].replace(/\.\.\.$/, '')) : 0
  if (start < 0 || column < 0) return null
  return lines.slice(0, index).reduce((sum, previous) => sum + previous.length + 1, 0) + start + column
}

function clausesBefore(sql: string, offset: number): {clauses: string[], previous: string | null} {
  const stack: string[][] = [[]]
  let previous: string | null = null
  for (const [token] of sql.slice(0, offset).matchAll(SQL_TOKEN)) {
    if (token.startsWith('--') || token.startsWith('/*')) continue
    const word = token.toUpperCase()
    if (token === '(') stack.push([])
    else if (token === ')') { if (stack.length > 1) stack.pop() }
    else if (word === 'UNION' || word === 'INTERSECT' || word === 'EXCEPT') stack[stack.length - 1] = []
    else if (CLAUSE_WORDS[word] && !(word === 'FROM' && previous === 'DISTINCT')) stack[stack.length - 1].push(CLAUSE_WORDS[word])
    previous = /^\w+$/.test(token) ? word : token
  }
  return {clauses: stack[stack.length - 1], previous}
}

function clauseHint(engine: HintEngine, sql: string, message: string): QueryErrorHint | null {
  if (engine !== 'duckdb') return null
  const token = /syntax error at or near "([^"]+)"/.exec(message)?.[1]
  if (token === undefined) return null
  const text = sql.trim()
  const offset = errorOffset(text, message)
  if (offset === null || text.slice(offset, offset + token.length).toLowerCase() !== token.toLowerCase()) return null
  const {clauses, previous} = clausesBefore(text, offset)
  if (clauses.length === 0) return null
  const keyword = CLAUSE_WORDS[token.toUpperCase()]
  if (previous === 'WITH' && clauses.length > 1) {
    return {kind: 'clause-order', text: 'WITH has to be at the start of the query, before SELECT. If this is a second query, run it in its own tab.'}
  }
  if (keyword === 'SELECT' || keyword === 'WITH') {
    return {kind: 'clause-order', text: `This ${keyword} starts a second query. Run each query in its own tab, or put the inner query in parentheses to use it as a subquery.`}
  }
  if (keyword !== undefined) {
    if (clauses.includes(keyword)) {
      return {kind: 'clause-order', text: keyword === 'WHERE'
        ? 'A query has only one WHERE. To add another condition, use AND instead of a second WHERE.'
        : `This query has a second ${keyword}. If it's another query, run it in its own tab.`}
    }
    const later = clauses.find((clause) => CLAUSE_ORDER.indexOf(clause) > CLAUSE_ORDER.indexOf(keyword))
    if (later !== undefined) {
      return {kind: 'clause-order', text: `${keyword} has to come before ${later}. The clauses go in this order: SELECT, FROM, WHERE, GROUP BY, HAVING, ORDER BY, LIMIT.`}
    }
    return null
  }
  const clause = clauses[clauses.length - 1]
  if (NO_ALIAS_CLAUSES.has(clause) && (token.toUpperCase() === 'AS' || (previous === ')' && /^\w+$/.test(token)))) {
    return {kind: 'alias-outside-select', text: `Column names (AS name) only work in the SELECT list, not in ${clause}. To show this as a column, move it into the SELECT list.`}
  }
  return null
}

function pythonHint(engine: HintEngine, sql: string, message: string): string | null {
  if (engine !== 'duckdb' && engine !== 'postgresql') return null
  if (!/syntax error at or near/.test(message)) return null
  return /^\s*(?:import\s+\w+|from\s+[\w.]+\s+import\s|\w+\s*=\s*\w+\.\w+\()/m.test(sql) ? 'This looks like Python code. The query editor only runs SQL.' : null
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

function selectAliases(sql: string): string[] {
  return [...sql.matchAll(/\bas\s+(?:"((?:[^"]|"")+)"|(\w+))/gi)].map((match) => match[1]?.replaceAll('""', '"') ?? match[2])
}

function textAsNumberHint(engine: HintEngine, sql: string, message: string, tableColumns: string[]): string | null {
  if (!TEXT_AS_NUMBER_PATTERNS[engine].some((pattern) => pattern.test(message))) return null
  const columns = [...new Set([...tableColumns, ...selectAliases(sql)])]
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

function groupByHint(engine: HintEngine, sql: string, message: string): string | null {
  if (engine !== 'duckdb') return null
  const name = /column "((?:[^"]|"")+)" must appear in the GROUP BY clause or must be part of an aggregate function/.exec(message)?.[1].replaceAll('""', '"')
  if (name === undefined) return null
  const column = displayColumn(engine, name)
  const lists = [...sql.matchAll(/\bgroup\s+by\s+([\s\S]+?)\s*(?=\b(?:having|qualify|window|order\s+by|limit|offset)\b|\)|;|$)/gi)].map((match) => match[1].replace(/\s+/g, ' '))
  if (lists.length === 0) {
    return `Add GROUP BY ALL to get one row per ${column}. It groups by every column in the SELECT list that isn't an aggregate, and goes after FROM and WHERE.`
  }
  if (lists.length > 1) return `Add ${column} to the GROUP BY list, or wrap it in an aggregate like max(${column}).`
  return `Add ${column} to GROUP BY: GROUP BY ${lists[0]}, ${column}. Or, to keep the current groups, wrap it in an aggregate like max(${column}).`
}

function missingFromHint(engine: HintEngine, message: string, tables: HintTable[]): string | null {
  if (engine !== 'duckdb') return null
  const name = /Referenced column "((?:[^"]|"")+)" was not found because the FROM clause is missing/.exec(message)?.[1].replaceAll('""', '"')
  if (name === undefined) return null
  const column = displayColumn(engine, name)
  const matches = tables.filter((table) => table.columns.some((candidate) => candidate.toLowerCase() === name.toLowerCase())).map((table) => displayColumn(engine, table.name))
  if (matches.length === 1) return `This query has no FROM. Add FROM ${matches[0]} after the SELECT list to read ${column} from it.`
  if (matches.length > 1) return `This query has no FROM. Add FROM and the table to read ${column} from after the SELECT list, like FROM ${matches.slice(0, 3).join(' or FROM ')}.`
  return `This query has no FROM. Add FROM and the table to read ${column} from after the SELECT list.`
}

function extraCommaHint(engine: HintEngine, sql: string, message: string): string | null {
  if (engine !== 'duckdb' || !/syntax error at or near ","/.test(message)) return null
  const text = sql.trim()
  const offset = errorOffset(text, message)
  if (offset === null || text[offset] !== ',') return null
  const before = text.slice(0, offset).trimEnd()
  if (before.endsWith(',')) return 'There are two commas in a row. Remove one, or add the missing column between them.'
  const keyword = /\b(select|distinct)$/i.exec(before)?.[1]
  return keyword === undefined ? null : `Remove the comma after ${keyword.toUpperCase()}. The first column goes right after it.`
}

export type HintKind = 'one-query' | 'missing-column' | 'text-as-number' | 'python' | 'clause-order' | 'alias-outside-select' | 'spaced-alias' | 'missing-comma' | 'spaced-column' | 'unquoted-text' | 'text-as-column' | 'group-by' | 'missing-from' | 'extra-comma' | 'cross-source'
export type QueryErrorHint = {kind: HintKind, text: string}

function hinted(kind: HintKind, text: string | null): QueryErrorHint | null {
  return text === null ? null : {kind, text}
}

export function queryErrorHint(engine: HintEngine, sql: string, message: string, tables: HintTable[]): QueryErrorHint | null {
  const columns = referencedColumns(sql, tables)
  return hinted('one-query', multipleStatementsHint(engine, sql, message))
    ?? hinted('missing-column', missingColumnHint(engine, sql, message, columns))
    ?? hinted('text-as-number', textAsNumberHint(engine, sql, message, columns))
    ?? hinted('text-as-column', literalColumnHint(engine, sql, message, columns))
    ?? hinted('group-by', groupByHint(engine, sql, message))
    ?? hinted('missing-from', missingFromHint(engine, message, tables))
    ?? hinted('extra-comma', extraCommaHint(engine, sql, message))
    ?? hinted('python', pythonHint(engine, sql, message))
    ?? clauseHint(engine, sql, message)
    ?? hinted('spaced-alias', spacedAliasHint(engine, sql, message))
    ?? hinted('missing-comma', missingCommaHint(engine, sql, message))
    ?? spacedColumnHint(engine, sql, message, columns)
}
