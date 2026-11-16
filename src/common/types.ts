
export const ColumnTypes = ['varchar', 'double', 'bigint', 'timestamp', 'boolean']
export type ColumnType = typeof ColumnTypes[number]

export interface QueryColumn {
  name: string
  maxCharWidthCount: number
  tpe: ColumnType
}

export type QueryRow = Array<string | number | Date>

export interface QueryResult {
  name: string
  sql: string
  columns: QueryColumn[]
  rows: QueryRow[]
  count: number
}
