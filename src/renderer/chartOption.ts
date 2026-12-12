import type { EChartsCoreOption } from 'echarts/core';
import { chartColumns, isNumericColumn, type ChartConfig, type ChartValue } from '../common/chart';
import type { StatsColumn } from '../common/types';

export type ChartTheme = { text: string; muted: string; grid: string; background: string };

export const CHART_PALETTE = ['#7aa2f7', '#73c0b0', '#c3a6f0', '#e0c36b', '#e58fa8', '#9ccc65', '#6cc4e8', '#a3adb8'];

const MAX_SERIES = 20;
const MAX_PIE_SLICES = 50;
const PIE_SLICE_LIMIT = 200;
const LARGE_SERIES = 2000;
const SYMBOL_LIMIT = 200;
const ANIMATION_LIMIT = 5000;

export type BuiltChart = { option: EChartsCoreOption | null; notes: string[]; summary: string; blocked?: string };

type Point = [string | number, number | null];
type Series = { name: string; data: Point[] };

function label(value: ChartValue): string {
  return value === null ? '(null)' : String(value);
}

function axisKind(config: ChartConfig, columns: StatsColumn[]): 'category' | 'time' | 'value' {
  const tpe = columns.find((column) => column.name === config.x)?.tpe;
  if (tpe === 'timestamp') return 'time';
  if (tpe !== undefined && isNumericColumn(tpe) && config.type !== 'bar') return 'value';
  return 'category';
}

function hasRepeats(data: Point[]): boolean {
  const seen = new Set<string | number>();
  for (const [x] of data) {
    if (seen.has(x)) return true;
    seen.add(x);
  }
  return false;
}

function buildPie(config: ChartConfig, rows: ChartValue[][], theme: ChartTheme): BuiltChart {
  const names = chartColumns(config);
  const xIndex = config.x === null ? -1 : names.indexOf(config.x);
  const yIndex = names.indexOf(config.y[0]);
  const data = rows
    .map((row, index) => ({ name: xIndex === -1 ? String(index + 1) : label(row[xIndex]), value: row[yIndex] }))
    .filter((slice): slice is { name: string; value: number } => typeof slice.value === 'number');
  if (data.length > PIE_SLICE_LIMIT) {
    return {
      option: null,
      notes: [],
      summary: '',
      blocked: `A pie chart can show up to ${PIE_SLICE_LIMIT} slices, and this one has ${data.length.toLocaleString()}. Group the rows in the query, for example with GROUP BY and LIMIT, or pick another chart type.`,
    };
  }
  const notes = data.length > MAX_PIE_SLICES ? [`${data.length.toLocaleString()} slices are hard to read. A bar chart, or fewer rows with GROUP BY and LIMIT, may work better.`] : [];
  return {
    option: {
      color: CHART_PALETTE,
      animation: data.length <= ANIMATION_LIMIT,
      textStyle: { color: theme.text, fontFamily: 'inherit' },
      tooltip: { trigger: 'item', valueFormatter: (value: number) => value.toLocaleString() },
      series: [
        {
          type: 'pie',
          name: config.y[0],
          radius: ['35%', '70%'],
          data,
          label: { color: theme.text },
          labelLine: { lineStyle: { color: theme.muted } },
          itemStyle: { borderColor: theme.background, borderWidth: 1 },
        },
      ],
    },
    notes,
    summary: `pie:${config.y[0]}=${data.length}`,
  };
}

function groupSeries(config: ChartConfig, rows: ChartValue[][], kind: 'category' | 'time' | 'value'): { series: Series[]; dropped: number } {
  const names = chartColumns(config);
  const xIndex = config.x === null ? -1 : names.indexOf(config.x);
  const xOf = (row: ChartValue[], index: number): string | number | null => {
    if (xIndex === -1) return String(index + 1);
    const value = row[xIndex];
    return kind === 'category' ? label(value) : value;
  };
  const pointsOf = (selected: { row: ChartValue[]; index: number }[], yIndex: number): Point[] => {
    const points: Point[] = [];
    for (const { row, index } of selected) {
      const x = xOf(row, index);
      if (x === null) continue;
      const y = row[yIndex];
      points.push([x, typeof y === 'number' ? y : null]);
    }
    return points;
  };
  const indexed = rows.map((row, index) => ({ row, index }));

  if (config.splitBy === null) {
    return { series: config.y.map((name) => ({ name, data: pointsOf(indexed, names.indexOf(name)) })), dropped: 0 };
  }
  const splitIndex = names.indexOf(config.splitBy);
  const groups = new Map<string, { row: ChartValue[]; index: number }[]>();
  for (const entry of indexed) {
    const key = label(entry.row[splitIndex]);
    const group = groups.get(key);
    if (group) group.push(entry);
    else groups.set(key, [entry]);
  }
  const yIndex = names.indexOf(config.y[0]);
  const series = [...groups].slice(0, MAX_SERIES).map(([name, group]) => ({ name, data: pointsOf(group, yIndex) }));
  return { series, dropped: Math.max(0, groups.size - MAX_SERIES) };
}

// ECharts stacks series on a time or value axis by array index rather than by x, so series with different x values
// would be stacked onto the wrong points. Every series is given the same x values, with 0 where it has none.
function alignForStack(series: Series[]): Series[] {
  const xs = [...new Set(series.flatMap((entry) => entry.data.map(([x]) => x)))].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return series.map(({ name, data }) => {
    const byX = new Map(data);
    return { name, data: xs.map((x): Point => [x, byX.get(x) ?? 0]) };
  });
}

export function buildChart(config: ChartConfig, columns: StatsColumn[], rows: ChartValue[][], theme: ChartTheme): BuiltChart {
  if (config.type === 'pie') return buildPie(config, rows, theme);

  const kind = axisKind(config, columns);
  const grouped = groupSeries(config, rows, kind);
  const { dropped } = grouped;
  const notes: string[] = [];
  if (dropped > 0) notes.push(`${config.splitBy} has ${(grouped.series.length + dropped).toLocaleString()} values. Showing the first ${MAX_SERIES}.`);
  const repeats = config.x !== null && grouped.series.some((entry) => hasRepeats(entry.data));
  if (repeats) notes.push(`${config.x} repeats, so some points share a spot. Aggregate them with GROUP BY in the query.`);

  const stack = config.stacked && config.type !== 'scatter' ? 'total' : undefined;
  const series = stack !== undefined && kind !== 'category' && !repeats && grouped.series.length > 1 ? alignForStack(grouped.series) : grouped.series;
  const points = series.reduce((sum, entry) => sum + entry.data.length, 0);
  const categories = kind === 'category' ? [...new Set(series.flatMap((entry) => entry.data.map(([x]) => x as string)))] : undefined;
  const axisLine = { lineStyle: { color: theme.grid } };
  const splitLine = { lineStyle: { color: theme.grid } };
  const axisLabel = { color: theme.muted, hideOverlap: true };
  const nameTextStyle = { color: theme.muted };

  return {
    option: {
      color: CHART_PALETTE,
      useUTC: true,
      animation: points <= ANIMATION_LIMIT,
      animationDuration: 300,
      textStyle: { color: theme.text, fontFamily: 'inherit' },
      legend: series.length > 1 ? { type: 'scroll', top: 0, textStyle: { color: theme.text }, pageTextStyle: { color: theme.muted } } : { show: false },
      grid: { left: 12, right: 24, top: series.length > 1 ? 36 : 20, bottom: 12, outerBoundsMode: 'same', outerBoundsContain: 'all' },
      tooltip: {
        trigger: config.type === 'scatter' ? 'item' : 'axis',
        confine: true,
        valueFormatter: (value: number | null) => (value === null ? '(null)' : value.toLocaleString()),
      },
      xAxis: {
        type: kind,
        name: config.x ?? 'Row number',
        nameLocation: 'middle',
        nameMoveOverlap: true,
        nameGap: 12,
        nameTextStyle,
        data: categories,
        scale: kind === 'value',
        axisLine,
        axisTick: { lineStyle: { color: theme.grid } },
        axisLabel,
        splitLine: { show: kind !== 'category', ...splitLine },
      },
      yAxis: {
        type: config.logScale ? 'log' : 'value',
        name: config.splitBy === null && config.y.length > 1 ? undefined : config.y[0],
        nameLocation: 'middle',
        nameRotate: 90,
        nameMoveOverlap: true,
        nameGap: 12,
        nameTextStyle,
        scale: config.type === 'scatter' || (config.type === 'line' && !stack),
        axisLine: { show: false },
        axisLabel,
        splitLine,
      },
      series: series.map(({ name, data }) => {
        const large = data.length > LARGE_SERIES;
        if (config.type === 'scatter') return { type: 'scatter', name, data, large, symbolSize: large ? 3 : 6 };
        if (config.type === 'bar') return { type: 'bar', name, data, stack, large, barMaxWidth: 48 };
        return {
          type: 'line',
          name,
          data,
          stack,
          showSymbol: data.length <= SYMBOL_LIMIT,
          sampling: large ? 'lttb' : undefined,
          areaStyle: config.type === 'area' ? { opacity: 0.25 } : undefined,
        };
      }),
    },
    notes,
    summary: series.map((entry) => `${config.type}:${entry.name}=${entry.data.length}`).join(','),
  };
}
