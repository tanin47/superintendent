import type {ColumnStats, ColumnType, StatsColumn} from './types'

export function isNumericType(tpe: ColumnType): boolean {
  return tpe === 'bigint' || tpe === 'double'
}

function toText(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value)
}

export function toColumnStats(cells: unknown[], columns: StatsColumn[]): ColumnStats[] {
  return columns.map((_, index) => {
    const [sum, min, max] = cells.slice(index * 3, index * 3 + 3).map(toText)
    return {sum, min, max}
  })
}

export function valueStats(value: unknown): ColumnStats {
  const text = value instanceof Date ? null : toText(value)
  return {sum: text, min: text, max: text}
}

function toBigInts(texts: string[]): bigint[] | null {
  const values: bigint[] = []
  for (const text of texts) {
    if (text.trim() === '') return null
    try {
      values.push(BigInt(text.trim()))
    } catch {
      return null
    }
  }
  return values
}

function toNumbers(texts: string[]): number[] {
  return texts.map((text) => (text.trim() === '' ? NaN : Number(text))).filter((value) => !Number.isNaN(value))
}

// Sums of doubles are shown with 15 significant digits, like spreadsheets do, so 0.1 + 0.2 reads 0.3.
function sumOf(texts: string[], integer: boolean): string | null {
  const integers = integer ? toBigInts(texts) : null
  if (integers !== null) return integers.length === 0 ? null : String(integers.reduce((a, b) => a + b))
  const numbers = toNumbers(texts)
  return numbers.length === 0 ? null : String(Number(numbers.reduce((a, b) => a + b).toPrecision(15)))
}

function extremeOf(texts: string[], integer: boolean, isBetter: (candidate: bigint | number, current: bigint | number) => boolean): string | null {
  const values: (bigint | number)[] = (integer ? toBigInts(texts) : null) ?? toNumbers(texts)
  return values.length === 0 ? null : String(values.reduce((current, candidate) => (isBetter(candidate, current) ? candidate : current)))
}

export function combineStats(stats: ColumnStats[], integer: boolean): ColumnStats {
  const present = stats.filter((stat) => stat.sum !== null && stat.min !== null && stat.max !== null)
  return {
    sum: sumOf(present.map((stat) => stat.sum!), integer),
    min: extremeOf(present.map((stat) => stat.min!), integer, (candidate, current) => candidate < current),
    max: extremeOf(present.map((stat) => stat.max!), integer, (candidate, current) => candidate > current),
  }
}
