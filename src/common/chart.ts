import type {ColumnType, StatsColumn} from './types'
import type {PivotConfig} from './pivot'

export const CHART_TYPES = ['bar', 'line', 'area', 'scatter', 'pie'] as const

export type ChartType = typeof CHART_TYPES[number]

export interface ChartConfig {
  type: ChartType
  x: string | null
  y: string[]
  splitBy: string | null
  stacked: boolean
  logScale: boolean
}

export type ResultView = 'table' | 'chart'

export interface SavedChart {
  database: string | null
  name: string
  view: ResultView
  config: ChartConfig | null
  pivot?: PivotConfig
}

export const CHART_MAX_POINTS = 50_000

export type ChartValue = number | string | null

export interface ChartRows {
  rows: ChartValue[][]
  truncated: boolean
}

export function isNumericColumn(tpe: ColumnType): boolean {
  return tpe === 'bigint' || tpe === 'double'
}

const MAX_GUESSED_SERIES = 3

export function guessChart(columns: StatsColumn[]): ChartConfig {
  const numeric = columns.filter((column) => isNumericColumn(column.tpe)).map((column) => column.name)
  const time = columns.find((column) => column.tpe === 'timestamp')?.name ?? null
  const text = columns.find((column) => column.tpe === 'varchar' || column.tpe === 'boolean')?.name ?? null
  const base = {splitBy: null, stacked: false, logScale: false}
  if (time !== null && numeric.length > 0) return {...base, type: 'line', x: time, y: numeric.slice(0, MAX_GUESSED_SERIES)}
  if (text !== null && numeric.length > 0) return {...base, type: 'bar', x: text, y: numeric.slice(0, MAX_GUESSED_SERIES)}
  if (numeric.length >= 2) return {...base, type: 'scatter', x: numeric[0], y: [numeric[1]]}
  return {...base, type: 'bar', x: null, y: numeric.slice(0, 1)}
}

export function fitChart(config: ChartConfig | null, columns: StatsColumn[]): ChartConfig {
  const guess = guessChart(columns)
  if (config === null) return guess
  const has = (name: string | null): boolean => name !== null && columns.some((column) => column.name === name)
  const isNumeric = (name: string): boolean => columns.some((column) => column.name === name && isNumericColumn(column.tpe))
  const y = config.y.filter(isNumeric)
  if (y.length === 0 && guess.y.length > 0) return guess
  const x = has(config.x) ? config.x : null
  const splitBy = config.type !== 'pie' && has(config.splitBy) && config.splitBy !== x && !y.includes(config.splitBy!) ? config.splitBy : null
  return {
    type: CHART_TYPES.includes(config.type) ? config.type : guess.type,
    x,
    y: config.type === 'pie' || splitBy !== null ? y.slice(0, 1) : y,
    splitBy,
    stacked: config.stacked === true,
    logScale: config.logScale === true,
  }
}

export function chartColumns(config: ChartConfig): string[] {
  return [...new Set([config.x, ...config.y, config.splitBy].filter((name): name is string => name !== null))]
}

// Timestamps without a zone are read as UTC, and charts show them in UTC, so they read the same as in the table.
export function parseTimestamp(text: string): number | null {
  let normalized = text.trim().replace(' ', 'T')
  if (/[+-]\d\d$/.test(normalized)) normalized += ':00'
  if (/T/.test(normalized) && !/(Z|[+-]\d\d:?\d\d)$/i.test(normalized)) normalized += 'Z'
  const time = Date.parse(normalized)
  return Number.isNaN(time) ? null : time
}

export function toChartValue(value: unknown, tpe: ColumnType): ChartValue {
  if (value === null || value === undefined) return null
  if (isNumericColumn(tpe)) {
    const number = typeof value === 'number' ? value : Number(value)
    return Number.isFinite(number) ? number : null
  }
  if (tpe === 'timestamp') {
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.getTime()
    return typeof value === 'number' ? value : parseTimestamp(String(value))
  }
  if (tpe === 'boolean') return value === true || value === 't' || value === 'true' ? 'true' : 'false'
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'object') return JSON.stringify(value, (_key, item) => typeof item === 'bigint' ? item.toString() : item)
  return String(value)
}
