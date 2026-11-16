
export const ColumnTypes = ['varchar', 'double', 'bigint', 'timestamp', 'boolean']
export type ColumnType = typeof ColumnTypes[number]

export interface QueryColumn {
  name: string
  maxCharWidthCount: number
  tpe: ColumnType
}

export interface QueryRow {
  rowId: string
  values: Array<string | number | Date>
}

export type QueryResultType = 'csv' | 'query'

export type SortDirection = 'asc' | 'desc'

export interface Sort {
  name: string
  direction: SortDirection
}

export type FilterOp = 'is_not_null' | 'is_null' | 'eq' | 'gt' | 'lt' | 'gte' | 'lte'

export interface Filter {
  name: string
  op: FilterOp
  value: string | null
}

export interface QueryResult {
  name: string
  sql: string
  columns: QueryColumn[]
  rows: QueryRow[]
  count: number
  type: QueryResultType
  filters: Filter[]
  sorts: Sort[]
}
