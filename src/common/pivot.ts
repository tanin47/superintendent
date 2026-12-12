import {isNumericColumn, parseTimestamp, toChartValue, type ChartConfig, type ChartValue} from './chart'
import type {ColumnType, StatsColumn} from './types'

export const PIVOT_AGGREGATES = ['sum', 'count', 'count_distinct', 'avg', 'max', 'min'] as const

export type PivotAggregate = typeof PIVOT_AGGREGATES[number]

export const PIVOT_BUCKETS = ['day', 'week', 'month', 'quarter', 'year'] as const

export type PivotBucket = typeof PIVOT_BUCKETS[number]

export interface PivotField {
  column: string
  bucket: PivotBucket | null
}

export interface PivotValue {
  column: string | null
  aggregate: PivotAggregate
}

export interface PivotConfig {
  enabled: boolean
  rows: PivotField[]
  column: PivotField | null
  value: PivotValue
}

export type PivotMeasureKind = 'count' | 'count_column' | 'sum' | 'min' | 'max' | 'count_distinct'

export interface PivotMeasure {
  kind: PivotMeasureKind
  column: string | null
  tpe: ColumnType | null
}

export interface PivotDimension {
  column: string
  tpe: ColumnType
  bucket: PivotBucket | null
}

export interface PivotQuery {
  dimensions: PivotDimension[]
  measures: PivotMeasure[]
  limit: number
}

export interface PivotGroups {
  rows: ChartValue[][]
  truncated: boolean
}

export const PIVOT_MAX_GROUPS = 10_000
export const PIVOT_MAX_COLUMNS = 50

export const AGGREGATE_LABELS: Record<PivotAggregate, string> = {
  count: 'Count',
  sum: 'Sum',
  avg: 'Average',
  min: 'Min',
  max: 'Max',
  count_distinct: 'Count distinct',
}

export const BUCKET_LABELS: Record<PivotBucket, string> = {
  day: 'Day',
  week: 'Week',
  month: 'Month',
  quarter: 'Quarter',
  year: 'Year',
}

export function needsNumber(aggregate: PivotAggregate): boolean {
  return aggregate === 'sum' || aggregate === 'avg' || aggregate === 'min' || aggregate === 'max'
}

export function valueLabel(value: PivotValue): string {
  return value.column === null ? AGGREGATE_LABELS[value.aggregate] : `${AGGREGATE_LABELS[value.aggregate]} of ${value.column}`
}

export function fieldLabel(field: PivotField): string {
  return field.bucket === null ? field.column : `${field.column} (${field.bucket})`
}

export function guessPivot(columns: StatsColumn[]): PivotConfig {
  const text = columns.find((column) => column.tpe === 'varchar' || column.tpe === 'boolean')
  const time = columns.find((column) => column.tpe === 'timestamp')
  const numeric = columns.find((column) => isNumericColumn(column.tpe))
  const rows: PivotField[] = text ? [{column: text.name, bucket: null}] : time ? [{column: time.name, bucket: null}] : []
  const value: PivotValue = numeric ? {column: numeric.name, aggregate: 'sum'} : {column: null, aggregate: 'count'}
  return {enabled: true, rows, column: null, value}
}

export function fitPivot(config: PivotConfig | null | undefined, columns: StatsColumn[]): PivotConfig {
  if (!config) return {...guessPivot(columns), enabled: false}
  const typeOf = (name: string | null): ColumnType | undefined => columns.find((column) => column.name === name)?.tpe
  const fitField = (field: PivotField | null): PivotField | null => {
    if (field === null) return null
    const tpe = typeOf(field.column)
    if (tpe === undefined) return null
    return {column: field.column, bucket: tpe === 'timestamp' && PIVOT_BUCKETS.includes(field.bucket!) ? field.bucket : null}
  }
  const seen = new Set<string>()
  const rows: PivotField[] = []
  for (const field of config.rows ?? []) {
    const fitted = fitField(field)
    if (fitted !== null && !seen.has(fitted.column)) {
      seen.add(fitted.column)
      rows.push({column: fitted.column, bucket: null})
    }
  }
  const column = fitField(config.column ?? null)
  return {
    enabled: config.enabled === true,
    rows,
    column: column !== null && seen.has(column.column) ? null : column,
    value: fitValue(config.value, typeOf),
  }
}

function fitValue(value: PivotValue | null | undefined, typeOf: (name: string | null) => ColumnType | undefined): PivotValue {
  const fallback: PivotValue = {column: null, aggregate: 'count'}
  if (!value || !PIVOT_AGGREGATES.includes(value.aggregate) || value.aggregate === 'count') return fallback
  const tpe = typeOf(value.column)
  if (tpe === undefined || (needsNumber(value.aggregate) && !isNumericColumn(tpe))) return fallback
  return {column: value.column, aggregate: value.aggregate}
}

function measureKey(measure: Pick<PivotMeasure, 'kind' | 'column'>): string {
  return `${measure.kind}\u0000${measure.column ?? ''}`
}

function measuresOf(value: PivotValue): Pick<PivotMeasure, 'kind' | 'column'>[] {
  switch (value.aggregate) {
    case 'count': return [{kind: 'count', column: null}]
    case 'avg': return [{kind: 'sum', column: value.column}, {kind: 'count_column', column: value.column}]
    default: return [{kind: value.aggregate, column: value.column}]
  }
}

export function pivotDimensions(config: PivotConfig): PivotField[] {
  return config.column === null ? config.rows : [...config.rows, config.column]
}

export function buildPivotQuery(config: PivotConfig, columns: StatsColumn[], limit: number): PivotQuery {
  const typeOf = (name: string): ColumnType => columns.find((column) => column.name === name)!.tpe
  const measures: PivotMeasure[] = []
  for (const measure of measuresOf(config.value)) {
    if (!measures.some((existing) => measureKey(existing) === measureKey(measure))) {
      measures.push({...measure, tpe: measure.column === null ? null : typeOf(measure.column)})
    }
  }
  return {
    dimensions: pivotDimensions(config).map((field) => ({column: field.column, tpe: typeOf(field.column), bucket: field.bucket})),
    measures,
    limit,
  }
}

export interface PivotDialect {
  quote: (name: string) => string
  bucket: (column: string, bucket: PivotBucket) => string
  timestampText: (column: string) => string
  measure?: (measure: PivotMeasure, column: string) => string | null
}

function defaultMeasure(measure: PivotMeasure, column: string): string {
  switch (measure.kind) {
    case 'count': return 'COUNT(*)'
    case 'count_column': return `COUNT(${column})`
    case 'sum': return `SUM(${column})`
    case 'min': return `MIN(${column})`
    case 'max': return `MAX(${column})`
    case 'count_distinct': return `COUNT(DISTINCT ${column})`
  }
}

export interface PivotSql {
  select: string
  groupBy: string
  orderBy: string
}

export function buildPivotSql(query: PivotQuery, dialect: PivotDialect): PivotSql {
  const dimensions = query.dimensions.map((dimension) => {
    const column = dialect.quote(dimension.column)
    if (dimension.bucket !== null) return dialect.bucket(column, dimension.bucket)
    return dimension.tpe === 'timestamp' ? dialect.timestampText(column) : column
  })
  const measures = query.measures.map((measure) => {
    const quoted = measure.column === null ? '' : dialect.quote(measure.column)
    const column = measure.kind === 'count_distinct' || measure.column === null ? quoted : `COALESCE(${quoted}, 0)`
    return dialect.measure?.(measure, column) ?? defaultMeasure(measure, column)
  })
  const select = [
    ...dimensions.map((expression, index) => `${expression} AS ${dialect.quote(`d${index}`)}`),
    ...measures.map((expression, index) => `${expression} AS ${dialect.quote(`m${index}`)}`),
  ].join(', ')
  return {
    select,
    groupBy: dimensions.length === 0 ? '' : ` GROUP BY ${dimensions.join(', ')}`,
    orderBy: dimensions.length === 0 ? '' : ` ORDER BY ${dimensions.map((_, index) => dialect.quote(`d${index}`)).join(', ')}`,
  }
}

function toMeasureValue(value: unknown): number | null {
  if (value === null || value === undefined) return null
  const number = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(number) ? number : null
}

export function toPivotGroups(rows: unknown[][], query: PivotQuery): PivotGroups {
  const width = query.dimensions.length
  return {
    rows: rows.slice(0, query.limit).map((row) => [
      ...query.dimensions.map((dimension, index) => toChartValue(row[index], dimension.tpe)),
      ...query.measures.map((_, index) => toMeasureValue(row[width + index])),
    ]),
    truncated: rows.length > query.limit,
  }
}

const DAY_MS = 86_400_000

export function bucketTime(time: number, bucket: PivotBucket): number {
  const date = new Date(time)
  const year = date.getUTCFullYear()
  const month = date.getUTCMonth()
  switch (bucket) {
    case 'day': return Date.UTC(year, month, date.getUTCDate())
    case 'week': return Date.UTC(year, month, date.getUTCDate()) - ((date.getUTCDay() + 6) % 7) * DAY_MS
    case 'month': return Date.UTC(year, month, 1)
    case 'quarter': return Date.UTC(year, month - (month % 3), 1)
    case 'year': return Date.UTC(year, 0, 1)
  }
}

function dimensionValue(value: unknown, dimension: PivotDimension): ChartValue {
  const chartValue = toChartValue(value, dimension.tpe)
  if (dimension.bucket === null || chartValue === null) return chartValue
  const time = typeof chartValue === 'number' ? chartValue : parseTimestamp(String(chartValue))
  return time === null ? null : bucketTime(time, dimension.bucket)
}

type Accumulator = {count: number, sum: number | null, min: number | null, max: number | null, distinct: Set<string>}

function newAccumulator(): Accumulator {
  return {count: 0, sum: null, min: null, max: null, distinct: new Set()}
}

export function aggregateRows(rows: unknown[][], columnNames: string[], query: PivotQuery): PivotGroups {
  const dimensionIndexes = query.dimensions.map((dimension) => columnNames.indexOf(dimension.column))
  const measureIndexes = query.measures.map((measure) => (measure.column === null ? -1 : columnNames.indexOf(measure.column)))
  const groups = new Map<string, {key: ChartValue[], accumulators: Accumulator[], rows: number}>()
  for (const row of rows) {
    const key = query.dimensions.map((dimension, index) => dimensionValue(row[dimensionIndexes[index]], dimension))
    const id = JSON.stringify(key)
    let group = groups.get(id)
    if (!group) {
      group = {key, accumulators: query.measures.map(newAccumulator), rows: 0}
      groups.set(id, group)
    }
    group.rows++
    query.measures.forEach((measure, index) => {
      if (measure.kind === 'count') return
      const value = row[measureIndexes[index]]
      if (measure.kind === 'count_distinct' && (value === null || value === undefined)) return
      const raw = value ?? 0
      const accumulator = group.accumulators[index]
      if (measure.kind === 'count_distinct') {
        accumulator.distinct.add(raw instanceof Date ? raw.toISOString() : String(raw))
        return
      }
      accumulator.count++
      const number = toMeasureValue(raw)
      if (number === null) return
      accumulator.sum = (accumulator.sum ?? 0) + number
      accumulator.min = accumulator.min === null ? number : Math.min(accumulator.min, number)
      accumulator.max = accumulator.max === null ? number : Math.max(accumulator.max, number)
    })
  }
  const all = [...groups.values()].map(({key, accumulators, rows: count}) => [
    ...key,
    ...query.measures.map((measure, index) => {
      const accumulator = accumulators[index]
      switch (measure.kind) {
        case 'count': return count
        case 'count_column': return accumulator.count
        case 'sum': return accumulator.sum
        case 'min': return accumulator.min
        case 'max': return accumulator.max
        case 'count_distinct': return accumulator.distinct.size
      }
    }),
  ])
  all.sort((a, b) => compareKeys(a.slice(0, query.dimensions.length), b.slice(0, query.dimensions.length)))
  return {rows: all.slice(0, query.limit), truncated: all.length > query.limit}
}

export function compareValues(a: ChartValue, b: ChartValue): number {
  if (a === b) return 0
  if (a === null) return 1
  if (b === null) return -1
  if (typeof a === 'number' && typeof b === 'number') return a - b
  return String(a).localeCompare(String(b), undefined, {numeric: true})
}

function compareKeys(a: ChartValue[], b: ChartValue[]): number {
  for (let index = 0; index < a.length; index++) {
    const result = compareValues(a[index], b[index])
    if (result !== 0) return result
  }
  return 0
}

type Measures = (number | null)[]

export function valueOf(value: PivotValue, query: PivotQuery, measures: Measures | undefined): number | null {
  if (value.aggregate === 'count_distinct') {
    if (measures === undefined) return null
    return measures[query.measures.findIndex((measure) => measure.kind === 'count_distinct' && measure.column === value.column)]
  }
  if (measures === undefined) return 0
  const index = (kind: PivotMeasureKind, column: string | null): number => query.measures.findIndex((measure) => measure.kind === kind && measure.column === column)
  if (value.aggregate === 'count') return measures[index('count', null)] ?? 0
  if (value.aggregate === 'avg') {
    const sum = measures[index('sum', value.column)]
    const count = measures[index('count_column', value.column)]
    return sum === null || count === null || count === 0 ? 0 : sum / count
  }
  return measures[index(value.aggregate, value.column)] ?? 0
}

export interface PivotTable {
  rowKeys: ChartValue[][]
  columnKeys: ChartValue[]
  hiddenColumns: number
  cells: Map<string, Map<string, Measures>>
}

function keyId(key: ChartValue[]): string {
  return JSON.stringify(key)
}

export function cellId(value: ChartValue): string {
  return JSON.stringify(value)
}

export function rowId(key: ChartValue[]): string {
  return keyId(key)
}

export function buildPivotTable(config: PivotConfig, query: PivotQuery, groups: ChartValue[][]): PivotTable {
  const rowCount = config.rows.length
  const hasColumn = config.column !== null
  const width = query.dimensions.length
  const sorted = [...groups].sort((a, b) => compareKeys(a.slice(0, width), b.slice(0, width)))

  const allColumnKeys: ChartValue[] = []
  const seenColumns = new Set<string>()
  if (hasColumn) {
    for (const group of sorted) {
      const id = cellId(group[rowCount])
      if (!seenColumns.has(id)) {
        seenColumns.add(id)
        allColumnKeys.push(group[rowCount])
      }
    }
    allColumnKeys.sort(compareValues)
  }
  const columnKeys = allColumnKeys.slice(0, PIVOT_MAX_COLUMNS)

  const rowKeys: ChartValue[][] = []
  const cells = new Map<string, Map<string, Measures>>()
  for (const group of sorted) {
    const rowKey = group.slice(0, rowCount)
    const id = keyId(rowKey)
    let row = cells.get(id)
    if (!row) {
      row = new Map()
      cells.set(id, row)
      rowKeys.push(rowKey)
    }
    const measures = group.slice(width) as Measures
    const column = hasColumn ? cellId(group[rowCount]) : ''
    row.set(column, measures)
  }
  return {
    rowKeys,
    columnKeys,
    hiddenColumns: allColumnKeys.length - columnKeys.length,
    cells,
  }
}

export interface PivotGridColumn {
  id: string
  label: string
  value: PivotValue
  columnKey: ChartValue | undefined
}

export function pivotGridColumns(config: PivotConfig, table: PivotTable, formatColumnKey: (value: ChartValue) => string): PivotGridColumn[] {
  const value = config.value
  if (config.column === null) return [{id: valueLabel(value), label: valueLabel(value), value, columnKey: undefined}]
  return table.columnKeys.map((key) => ({id: cellId(key), label: formatColumnKey(key), value, columnKey: key}))
}

export function pivotCellMeasures(table: PivotTable, rowKey: ChartValue[], column: PivotGridColumn): Measures | undefined {
  return table.cells.get(rowId(rowKey))?.get(column.columnKey === undefined ? '' : cellId(column.columnKey))
}

export function pivotCsvRows(
  config: PivotConfig,
  query: PivotQuery,
  table: PivotTable,
  columns: PivotGridColumn[],
  formatRowKey: (value: ChartValue, field: PivotField) => string,
): string[][] {
  const number = (value: number | null): string => value === null ? '' : String(value)
  const header = [...config.rows.map(fieldLabel), ...columns.map((column) => column.label)]
  const body = table.rowKeys.map((rowKey) => [
    ...config.rows.map((field, index) => rowKey[index] === null ? '' : formatRowKey(rowKey[index], field)),
    ...columns.map((column) => number(valueOf(column.value, query, pivotCellMeasures(table, rowKey, column)))),
  ])
  return [header, ...body]
}

export interface PivotChart {
  columns: StatsColumn[]
  rows: ChartValue[][]
  config: ChartConfig
}

const SERIES_COLUMN = 'Series'

export function formatPivotValue(value: ChartValue, tpe: ColumnType | undefined, bucket: PivotBucket | null): string {
  if (value === null) return '(null)'
  if (tpe === 'timestamp' && typeof value === 'number') {
    const iso = new Date(value).toISOString()
    if (bucket === null) return iso.replace('T', ' ').replace(/\.000Z$/, '').replace(/Z$/, '')
    if (bucket === 'year') return iso.slice(0, 4)
    if (bucket === 'quarter') return `${iso.slice(0, 4)} Q${Math.floor(new Date(value).getUTCMonth() / 3) + 1}`
    if (bucket === 'month') return iso.slice(0, 7)
    return iso.slice(0, 10)
  }
  return String(value)
}

export function buildPivotChart(config: PivotConfig, query: PivotQuery, groups: ChartValue[][], chart: Pick<ChartConfig, 'type' | 'stacked' | 'logScale'>): PivotChart {
  const width = query.dimensions.length
  const label = valueLabel(config.value)
  const fields = pivotDimensions(config)
  const valueIn = (group: ChartValue[]): number | null => valueOf(config.value, query, group.slice(width) as Measures)
  const x = fields.length === 0 ? null : fieldLabel(fields[0])
  const xColumn: StatsColumn[] = x === null ? [] : [{name: x, tpe: query.dimensions[0].tpe}]
  const xValue = (group: ChartValue[]): ChartValue[] => (x === null ? [] : [group[0]])
  const base = {type: chart.type, stacked: chart.stacked, logScale: chart.logScale}

  if (fields.length <= 1) {
    return {
      columns: [...xColumn, {name: label, tpe: 'double'}],
      rows: groups.map((group) => [...xValue(group), valueIn(group)]),
      config: {...base, x, y: [label], splitBy: null},
    }
  }

  const rows = groups.map((group) => {
    const series = fields.slice(1).map((field, index) => formatPivotValue(group[index + 1], query.dimensions[index + 1].tpe, field.bucket)).join(' / ')
    return [...xValue(group), valueIn(group), series]
  })
  return {
    columns: [...xColumn, {name: label, tpe: 'double'}, {name: SERIES_COLUMN, tpe: 'varchar'}],
    rows,
    config: {...base, x, y: [label], splitBy: chart.type === 'pie' ? null : SERIES_COLUMN},
  }
}
