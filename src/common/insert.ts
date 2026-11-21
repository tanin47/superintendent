import type {InsertValues} from './types'

export function buildInsertValues(
  values: InsertValues,
  now: string,
  placeholder: (index: number) => string = (index) => `$${index}`,
): {columns: string[], expressions: string[], params: (string | null)[]} {
  const columns = Object.keys(values)
  const params: (string | null)[] = []
  const expressions = columns.map((column) => {
    const value = values[column]
    if (value !== null && typeof value === 'object') return now
    params.push(value)
    return placeholder(params.length)
  })
  return {columns, expressions, params}
}
