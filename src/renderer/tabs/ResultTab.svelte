<script lang="ts">
import ReportErrorButton from '../ReportErrorButton.svelte';
import VirtualTable, {type Item} from "svelte-virtual-table-by-tanin";
import {reportError} from "../errorReporting";
import {onDestroy, tick} from "svelte";
import {fade} from "svelte/transition";
import type {ColumnStats, CopySelection, Filter, InsertValues, QueryColumn, QueryResult, QueryRow, QueryRowId, Sort, SortDirection} from "../../common/types";
import ColumnFilterDialog from "../ColumnFilterDialog.svelte";
import CellEditDialog from "../CellEditDialog.svelte";
import CellTextDialog from "../CellTextDialog.svelte";
import DeleteRowDialog from "../DeleteRowDialog.svelte";
import InsertRowDialog from "../InsertRowDialog.svelte";
import TransferDialog from "../TransferDialog.svelte";
import CopyDialog from "../CopyDialog.svelte";
import SourceChip from "../SourceChip.svelte";
import SelectionStats from "../SelectionStats.svelte";
import ChartView from "../ChartView.svelte";
import PivotView from "../PivotView.svelte";
import {savedPivotConfig, setPivotConfig, setResultView} from "../chartStore.svelte";
import type {ResultView} from "../../common/chart";
import {fitPivot, guessPivot} from "../../common/pivot";
import {deleteStoreRow, ENGINES, findDatabase, insertStoreRow, isDatabaseTable, isMockResult, loadMoreStoreResult, requeryStoreResult, updateStoreCell} from "../databaseStore.svelte";
import {markDirty} from "../projectStore.svelte";
import {sourceOf, track} from "../tracking";
import type {SelectionRange, TabSelection as Selection} from "../tabStore.svelte";

export let result: QueryResult
export let database: string | null = null
export let onchange: (result: QueryResult) => void
export let active = true
export let selection: Selection | null = null
export let revealSelection = false
export let view: ResultView = 'table'
export let pivoted = false

function switchView(next: ResultView) {
  if (next === view) return
  if (next === 'chart') editing = false
  setResultView(database, result.name, next)
  track('result_view', {source: sourceOf(database), view: next})
}

function setPivoted(enabled: boolean) {
  const columns = result.columns.map((column) => ({name: column.name, tpe: column.tpe}))
  const saved = savedPivotConfig(database, result.name)
  const current = saved === null ? guessPivot(columns) : fitPivot(saved, columns)
  if (enabled) {
    editing = false
    selection = null
    selectionAnchor = null
  }
  setPivotConfig(database, result.name, {...current, enabled})
  track('pivot', {source: sourceOf(database), enabled})
}

function drill(filters: Filter[]) {
  setPivoted(false)
  setResultView(database, result.name, 'table')
  const names = new Set(filters.map((filter) => filter.name))
  void requery([...result.filters.filter((filter) => !names.has(filter.name)), ...filters], result.sorts)
}

let transferMode: 'export' | 'download' | null = null
let pivotView: PivotView | undefined
let pivotRows: string[][] | null = null
let pivotStats: ColumnStats | null = null

function startExport() {
  pivotRows = pivoted ? pivotView?.csvRows() ?? null : null
  if (pivoted && pivotRows === null) return
  transferMode = 'export'
}

let loading = false
let editing = false

function toggleEditing() {
  editing = !editing
  if (editing) {
    selection = null
    selectionAnchor = null
  }
}

let engineLabel: string | null = null
$: {
  const engine = findDatabase(database)?.engine
  engineLabel = engine !== undefined && !ENGINES[engine].editable ? ENGINES[engine].label : null
}

let isEditableTable = false
let canEdit = false
$: isEditableTable = isDatabaseTable(database, result.name)
$: canEdit = engineLabel === null && (isEditableTable ? result.keyColumns != null : result.type === 'csv' && !isMockResult(database, result.name))
$: if (!canEdit) editing = false

let isQueryResult = false
$: isQueryResult = !isEditableTable && result.type === 'query' && !isMockResult(database, result.name)

let editDisabledMessage: string | undefined
$: editDisabledMessage = canEdit ? undefined : engineLabel !== null ? `Editing isn't supported for ${engineLabel}.` : isQueryResult ? QUERY_RESULT_MESSAGE : NO_KEY_MESSAGE

const NO_KEY_MESSAGE = 'This table has no primary key or unique index on NOT NULL columns, so its rows can\'t be identified for editing.'
const QUERY_RESULT_MESSAGE = 'A query result can\'t be edited. Open the table from the left panel to edit its rows.'

let editingCell: {row: number, col: number} | null = null

let rows: QueryRow[] = []
$: rows = result.insertedRows ? [...result.insertedRows, ...result.rows] : result.rows
let pinnedCount = 0
$: pinnedCount = result.insertedRows?.length ?? 0

function sameRowId(a: QueryRowId | null, b: QueryRowId | null): boolean {
  return a !== null && b !== null && JSON.stringify(a) === JSON.stringify(b)
}

async function updateCell(target: QueryRow, col: number, value: string | null) {
  const base = result
  const rowId = target.rowId
  if (rowId === null) throw new Error(NO_KEY_MESSAGE)
  const column = base.columns[col].name

  const remote = updateStoreCell(database, base.name, column, rowId, value)
  const updated = await (remote ?? window.electron.updateCell(base.name, column, rowId, value))
  track('update_row', {source: sourceOf(database)})
  if (!remote) markDirty()
  if (result !== base) return
  const swap = (list: QueryRow[]) => list.map((existing) => existing === target ? updated : existing)
  onchange({...base, rows: swap(base.rows), insertedRows: base.insertedRows && swap(base.insertedRows)})
}

let insertingRow = false

async function insertRow(values: InsertValues) {
  const base = result
  const remote = insertStoreRow(database, base.name, values)
  const inserted = await (remote ?? window.electron.insertRow(base.name, values))
  if (!remote) markDirty()
  if (result !== base) return
  selection = null
  scrollTop = 0
  onchange({...base, insertedRows: [inserted, ...(base.insertedRows ?? [])]})
}

let deletingRow: {row: QueryRow, number: number} | null = null

async function deleteRow(deleted: QueryRow) {
  const base = result
  if (deleted.rowId === null) throw new Error(NO_KEY_MESSAGE)

  const remote = deleteStoreRow(database, base.name, deleted.rowId)
  await (remote ?? window.electron.deleteRow(base.name, deleted.rowId))
  track('delete_row', {source: sourceOf(database)})
  if (!remote) markDirty()
  if (result !== base) return
  if (base.insertedRows?.includes(deleted)) {
    onchange({...base, insertedRows: base.insertedRows.filter((row) => row !== deleted)})
  } else {
    onchange({...base, rows: base.rows.filter((row) => row !== deleted), count: base.count - 1})
  }
}

let errorMessage: string | null = null

async function requery(filters: Filter[], sorts: Sort[]) {
  loading = true
  errorMessage = null
  try {
    const plainFilters = filters.map(({name, op, value}) => ({name, op, value}))
    const plainSorts = sorts.map(({name, direction}) => ({name, direction}))
    const requeried = await (
      requeryStoreResult(database, result.name, plainFilters, plainSorts) ??
      window.electron.queryTable(result.name, result.type, plainFilters, plainSorts)
    )
    // VirtualTable reports the viewport's current scroll back through onScrolled before restoring initialScrollTop, so the viewport itself must be reset.
    root.querySelector('.virtual-table')?.scrollTo({top: 0})
    scrollTop = 0
    onchange(requeried)
  } catch (error) {
    reportError('Failed to filter or sort the result', error)
    errorMessage = error instanceof Error ? error.message : String(error)
  } finally {
    loading = false
  }
}

let loadingMore = false
let canLoadMore = false
$: canLoadMore = result.hasMore ?? result.rows.length < result.count

async function loadMore() {
  if (loading || loadingMore || !canLoadMore) return
  const base = result
  loadingMore = true
  errorMessage = null
  try {
    const plainFilters = base.filters.map(({name, op, value}) => ({name, op, value}))
    const plainSorts = base.sorts.map(({name, direction}) => ({name, direction}))
    const remote = loadMoreStoreResult(database, base, plainFilters, plainSorts)
    const more = remote
      ? await remote
      : {rows: await window.electron.loadMore(base.name, plainFilters, plainSorts, base.rows.length), hasMore: undefined}
    track('load_more', {source: sourceOf(database), rows: more.rows.length})
    if (result !== base) return
    const insertedRows = base.insertedRows?.filter((pinned) => !more.rows.some((row) => sameRowId(row.rowId, pinned.rowId)))
    onchange({...base, rows: [...base.rows, ...more.rows], hasMore: more.hasMore, insertedRows})
  } catch (error) {
    reportError('Failed to load more rows', error)
    if (result === base) errorMessage = error instanceof Error ? error.message : String(error)
  } finally {
    loadingMore = false
  }
}

function sortDirectionOf(sorts: Sort[], name: string): SortDirection | null {
  return sorts.find((sort) => sort.name === name)?.direction ?? null
}

function cycleSort(col: number) {
  if (loading) return
  const name = result.columns[col].name
  const direction = sortDirectionOf(result.sorts, name)
  let sorts: Sort[]
  if (direction === null) {
    sorts = [...result.sorts, {name, direction: 'asc'}]
  } else if (direction === 'asc') {
    sorts = result.sorts.map((sort) => sort.name === name ? {name, direction: 'desc'} : sort)
  } else {
    sorts = result.sorts.filter((sort) => sort.name !== name)
  }
  track('sort', {source: sourceOf(database), direction: sortDirectionOf(sorts, name) ?? 'none', sorts: sorts.length})
  void requery(result.filters, sorts)
}

let filteringCol: number | null = null

function filterOf(filters: Filter[], name: string): Filter | null {
  return filters.find((filter) => filter.name === name) ?? null
}

function setFilter(filter: Filter | null, name: string) {
  const filters = result.filters.filter((f) => f.name !== name)
  track('filter', {source: sourceOf(database), op: filter?.op ?? 'none', filters: filters.length + (filter === null ? 0 : 1)})
  void requery(filter === null ? filters : [...filters, filter], result.sorts)
}

const SORT_ICONS: Record<SortDirection | 'none', string> = {
  none: 'ph-arrows-down-up opacity-40 hover:opacity-100',
  asc: 'ph-sort-ascending text-primary',
  desc: 'ph-sort-descending text-primary',
}

type SelectionAnchor =
  | {kind: 'rows', row: number}
  | {kind: 'cols', col: number}
  | {kind: 'cells', row: number, col: number}

let selectionAnchor: SelectionAnchor | null = null

function toRange(a: number, b: number): SelectionRange {
  return {start: Math.min(a, b), end: Math.max(a, b)}
}

function inRange(range: SelectionRange | null, value: number): boolean {
  return range === null || (range.start <= value && value <= range.end)
}

function isRowSelected(selection: Selection | null, row: number): boolean {
  return selection !== null && inRange(selection.selectedRowRange, row)
}

function isColSelected(selection: Selection | null, col: number): boolean {
  return selection !== null && inRange(selection.selectedColRange, col)
}

function isCellSelected(selection: Selection | null, row: number, col: number): boolean {
  return isRowSelected(selection, row) && isColSelected(selection, col)
}

function isRowHeaderSelected(selection: Selection | null, row: number): boolean {
  return selection !== null && selection.selectedColRange === null && isRowSelected(selection, row)
}

function isColHeaderSelected(selection: Selection | null, col: number): boolean {
  return selection !== null && selection.selectedRowRange === null && isColSelected(selection, col)
}

function focusGrid() {
  root.focus({preventScroll: true})
}

function selectAll(event: MouseEvent) {
  if (event.button !== 0) return
  event.preventDefault()
  focusGrid()
  selectionAnchor = null
  selection = {selectedRowRange: null, selectedColRange: null}
}

function startRowSelection(event: MouseEvent, row: number) {
  if (event.button !== 0) return
  event.preventDefault()
  focusGrid()
  selectionAnchor = {kind: 'rows', row}
  selection = {selectedRowRange: toRange(row, row), selectedColRange: null}
}

function startColSelection(event: MouseEvent, col: number) {
  if (event.button !== 0 || isTextSelectCell(textSelectCell, HEADER_ROW, col)) return
  event.preventDefault()
  focusGrid()
  selectionAnchor = {kind: 'cols', col}
  selection = {selectedRowRange: null, selectedColRange: toRange(col, col)}
}

function startCellSelection(event: MouseEvent, row: number, col: number) {
  if (event.button !== 0 || isTextSelectCell(textSelectCell, row, col)) return
  if (editing) {
    event.preventDefault()
    editingCell = {row, col}
    return
  }
  event.preventDefault()
  focusGrid()
  selectionAnchor = {kind: 'cells', row, col}
  selection = {selectedRowRange: toRange(row, row), selectedColRange: toRange(col, col)}
}

function extendToRow(row: number) {
  if (selectionAnchor?.kind !== 'rows') return
  selection = {selectedRowRange: toRange(selectionAnchor.row, row), selectedColRange: null}
}

function extendToCol(col: number) {
  if (selectionAnchor?.kind !== 'cols') return
  selection = {selectedRowRange: null, selectedColRange: toRange(selectionAnchor.col, col)}
}

function extendToCell(row: number, col: number) {
  if (selectionAnchor?.kind === 'rows') {
    extendToRow(row)
  } else if (selectionAnchor?.kind === 'cols') {
    extendToCol(col)
  } else if (selectionAnchor?.kind === 'cells') {
    selection = {
      selectedRowRange: toRange(selectionAnchor.row, row),
      selectedColRange: toRange(selectionAnchor.col, col),
    }
  }
}

function endSelection() {
  selectionAnchor = null
}

const HEADER_ROW = -1

let textSelectCell: {row: number, col: number} | null = null

function isTextSelectCell(cell: {row: number, col: number} | null, row: number, col: number): boolean {
  return cell !== null && cell.row === row && cell.col === col
}

function startTextSelect(event: MouseEvent, row: number, col: number) {
  if (editing) return
  textSelectCell = {row, col}
  const range = document.createRange()
  range.selectNodeContents(event.currentTarget as HTMLElement)
  const windowSelection = window.getSelection()
  windowSelection?.removeAllRanges()
  windowSelection?.addRange(range)
}

function cancelTextSelect(event: MouseEvent) {
  if (textSelectCell === null) return
  if (event.target instanceof Element && event.target.closest('[data-text-select]')) return

  textSelectCell = null
  window.getSelection()?.removeAllRanges()
}

const COPY_MESSAGE_DURATION_MS = 2000

let root: HTMLDivElement
let copyMessage: string | null = null
let copyMessageTimer: ReturnType<typeof setTimeout> | undefined

function pluralize(count: number, word: string): string {
  return `${count.toLocaleString()} ${word}${count === 1 ? '' : 's'}`
}

function rangeSize(range: SelectionRange): number {
  return range.end - range.start + 1
}

function describeSelection(selection: Selection): string {
  const {selectedRowRange, selectedColRange} = selection
  if (selectedRowRange === null && selectedColRange === null) {
    return `all ${pluralize(result.count, 'row')}`
  } else if (selectedColRange === null) {
    return pluralize(rangeSize(selectedRowRange!), 'row')
  } else if (selectedRowRange === null) {
    return pluralize(rangeSize(selectedColRange), 'column')
  } else {
    return pluralize(rangeSize(selectedRowRange) * rangeSize(selectedColRange), 'cell')
  }
}

let copying: {selection: CopySelection, description: string, total: number, cells: number} | null = null

function showCopyMessage(message: string) {
  copyMessage = message
  clearTimeout(copyMessageTimer)
  copyMessageTimer = setTimeout(() => {
    copyMessage = null
  }, COPY_MESSAGE_DURATION_MS)
}

async function copyRowCount() {
  await navigator.clipboard.writeText(String(result.count))
  showCopyMessage('Copied the row count')
}

function isEditing(): boolean {
  const active = document.activeElement
  return active instanceof HTMLElement && (active.isContentEditable || active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')
}

function handleKeydown(event: KeyboardEvent) {
  if (view !== 'table' || pivoted || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'c') return
  if (selection === null || copying !== null || textSelectCell !== null || !root.contains(document.activeElement) || isEditing()) return

  event.preventDefault()
  const {selectedRowRange, selectedColRange} = selection
  const rowCount = selectedRowRange === null ? result.count : rangeSize(selectedRowRange)
  const colCount = selectedColRange === null ? result.columns.length : rangeSize(selectedColRange)
  copying = {
    selection: {
      rows: selectedRowRange,
      cols: selectedColRange,
      includeColumnNames: selectedRowRange === null || selectedColRange === null,
      includeRowNumbers: selectedRowRange !== null && selectedColRange === null,
    },
    description: describeSelection(selection),
    total: rowCount,
    cells: rowCount * colCount,
  }
}

onDestroy(() => clearTimeout(copyMessageTimer))

let scrollLeft: number = 0;
let scrollTop: number = 0;

function sizeBefore(sizes: number[], index: number): number {
  return sizes.slice(0, index).reduce((sum, size) => sum + size, 0)
}

$: if (revealSelection && active && items.length > 0) void tick().then(scrollToSelection)

function scrollToSelection() {
  revealSelection = false
  const scroller = root?.querySelector('.virtual-table')
  if (!scroller || selection === null) return
  let top = scroller.scrollTop
  let left = scroller.scrollLeft
  const rowRange = selection.selectedRowRange
  if (rowRange !== null) {
    const heights = items.map((item) => item.rowHeight)
    const start = sizeBefore(heights, rowRange.start)
    const end = sizeBefore(heights, rowRange.end + 1)
    if (start < top || end > top + scroller.clientHeight * 0.8) top = sizeBefore(heights, Math.max(0, rowRange.start - 2))
  }
  const colRange = selection.selectedColRange
  if (colRange !== null) {
    const start = sizeBefore(columnWidths, colRange.start)
    const end = sizeBefore(columnWidths, colRange.end + 1)
    if (start < left || end > left + scroller.clientWidth - numberColumnWidth) left = start
  }
  scroller.scrollTo({top, left})
}

function formatValue(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (value instanceof Date) return value.toISOString()
  return String(value)
}

const MAX_CELL_CHARS = 100
const MAX_CELL_LINES = 3
const CAPPED_INDICATOR_HEIGHT = 14

interface CellDisplay {
  text: string | null
  hiddenLines: number
}

function toCellDisplay(value: unknown): CellDisplay {
  const text = formatValue(value)
  if (text === null) return {text: null, hiddenLines: 0}
  const lines = text.split('\n')
  const shown = lines.slice(0, MAX_CELL_LINES).join('\n')
  return {
    text: shown.length > MAX_CELL_CHARS ? `${shown.slice(0, MAX_CELL_CHARS)}…` : shown,
    hiddenLines: Math.max(0, lines.length - MAX_CELL_LINES),
  }
}

function isCapped(value: unknown): boolean {
  const text = formatValue(value)
  return text !== null && (text.length > MAX_CELL_CHARS || text.split('\n').length > MAX_CELL_LINES)
}

let fullTextCell: {row: number, col: number} | null = null

function openCell(event: MouseEvent, row: number, col: number) {
  if (!editing && (isCapped(rows[row].values[col]) || isTextSelectCell(textSelectCell, row, col))) {
    textSelectCell = null
    window.getSelection()?.removeAllRanges()
    fullTextCell = {row, col}
    return
  }
  startTextSelect(event, row, col)
}

let cellDisplays: CellDisplay[][] = []
$: cellDisplays = rows.map((row) => row.values.map(toCellDisplay))

let items: Item[] = []
$: items = lineHeight > 0
  ? cellDisplays.map((cells) => ({rowHeight: getRowHeight(cells), values: cells.map((cell) => cell.text)}))
  : []

function getCssStyle(element: HTMLElement, prop: string): string {
  return window.getComputedStyle(element, null).getPropertyValue(prop);
}

function getCanvasFont(el: HTMLElement): string {
  const fontWeight = getCssStyle(el, 'font-weight')!;
  const fontSize = getCssStyle(el, 'font-size')!;
  const fontFamily = getCssStyle(el, 'font-family')!;

  return `${fontWeight} ${fontSize} ${fontFamily}`;
}

let canvas =  document.createElement("canvas")

let dummyElem: HTMLElement | null = null
let font = ''
let lineHeight = 0
const context = canvas.getContext("2d");

$: if (dummyElem) {
  font = getCanvasFont(dummyElem);
  context!.font = font;
  lineHeight = parseFloat(getCssStyle(dummyElem, 'line-height'));
}

const CELL_CHROME_WIDTH = 16 + 1
const HEADER_CHROME_WIDTH = CELL_CHROME_WIDTH + 4 + 14 + 4 + 14

function textWidth(charCount: number): number {
  return context!.measureText('a'.repeat(Math.min(charCount, MAX_COLUMN_CHAR_WIDTH))).width
}

function getColumnWidth(column: QueryColumn): number {
  return Math.max(
    textWidth(column.maxCharWidthCount) + CELL_CHROME_WIDTH,
    textWidth(column.name.length) + HEADER_CHROME_WIDTH,
  )
}

function getCellHeight(text: string) {
  let height = lineHeight;

  for (let i = 0; i < text.length; i++) {
    if (text.charAt(i) === '\n') {
      height += lineHeight;
    }
  }
  return height + 8 + 1; // +8 for padding, + 1 for bottom-border
}

function getRowHeight(cells: CellDisplay[]) {
  let height = 0

  for (const cell of cells) {
    const cellHeight = getCellHeight(cell.text ?? 'a') + (cell.hiddenLines > 0 ? CAPPED_INDICATOR_HEIGHT : 0);
    if (cellHeight > height) {
      height = cellHeight;
    }
  }

  return height;
}

let startIndex: number = 0;
let endIndex: number = 0;

let MIN_NUMBER_COLUMN_WIDTH = 24; // 2 characters
const MAX_COLUMN_CHAR_WIDTH = 25
let numberColumnWidth: number = MIN_NUMBER_COLUMN_WIDTH;
let columnWidths: number[] = []
let columnWidthsKey: string | null = null
$: {
  const key = [font, ...result.columns.map((c) => c.name)].join('\u0000')
  if (font !== '' && key !== columnWidthsKey) {
    columnWidthsKey = key
    columnWidths = result.columns.map(getColumnWidth)
  }
}
let totalWidth = 0
$: totalWidth = columnWidths.reduce((sum, width) => sum + width, numberColumnWidth)

let isResizingColumnIndex: number | 'number_column' | null = null

function startResizeNumberColumn() {
  isResizingColumnIndex = 'number_column';
  document.body.style.userSelect = 'none';
}

function startResize(columnIndex: number) {
  isResizingColumnIndex = columnIndex;
  document.body.style.userSelect = 'none';
}

function stopResize() {
  isResizingColumnIndex = null;
  document.body.style.userSelect = '';
}

function setNumberColumnWidth(value: number) {
  numberColumnWidth = value;
}

function setColumnWidth(index: number, value: number) {
  columnWidths[index] = value;
}

function handleResize(event: MouseEvent) {
  if (isResizingColumnIndex === 'number_column') {
    const newWidth = Math.max(MIN_NUMBER_COLUMN_WIDTH, numberColumnWidth + event.movementX);
    setNumberColumnWidth(newWidth);
    numberColumnWidth = newWidth;
  } else if (isResizingColumnIndex !== null) {
    const newWidth = Math.max(40, columnWidths[isResizingColumnIndex] + event.movementX);
    setColumnWidth(isResizingColumnIndex, newWidth);
    columnWidths[isResizingColumnIndex] = newWidth;
  }
}
</script>

<svelte:window
  on:keydown={handleKeydown}
  on:mousedown={cancelTextSelect}
  on:mousemove={handleResize}
  on:mouseup={() => {
    stopResize()
    endSelection()
  }}
/>

<div class="pointer-events-none invisible absolute font-mono text-xs" bind:this={dummyElem}>a</div>

<div bind:this={root} tabindex="-1" class="relative flex h-full w-full flex-col outline-none [--grid-line:color-mix(in_oklch,currentColor_10%,transparent)]" class:result-editing={editing} data-testid="result-tab">
  <div class="flex h-7 shrink-0 items-center gap-2 overflow-x-clip border-b border-(--grid-line) pr-3 pl-0.5 text-xs whitespace-nowrap">
    <div class="flex shrink-0 items-center rounded-field bg-base-content/5 p-px">
      <div class="tooltip tooltip-bottom tooltip-start z-60" data-tip="Table">
        <button
          class="btn btn-ghost btn-xs btn-square h-5 min-h-5 {view === 'table' ? 'bg-base-content/15' : 'opacity-60'}"
          onclick={() => switchView('table')}
          data-testid="result-view-table"
        >
          <i class="ph ph-table text-sm"></i>
        </button>
      </div>
      <div class="tooltip tooltip-bottom z-60" data-tip="Chart">
        <button
          class="btn btn-ghost btn-xs btn-square h-5 min-h-5 {view === 'chart' ? 'bg-base-content/15' : 'opacity-60'}"
          onclick={() => switchView('chart')}
          data-testid="result-view-chart"
        >
          <i class="ph ph-chart-bar text-sm"></i>
        </button>
      </div>
    </div>
    <div class="tooltip tooltip-bottom z-60" data-tip={pivoted ? 'Turn off pivot' : 'Pivot'}>
      <button
        class="btn btn-ghost btn-xs btn-square h-5 min-h-5 {pivoted ? 'bg-base-content/15' : 'opacity-60'}"
        onclick={() => setPivoted(!pivoted)}
        data-testid="result-pivot"
        data-active={pivoted ? '' : undefined}
      >
        <i class="ph ph-sigma text-sm"></i>
      </button>
    </div>
    {#if database !== null}
      <SourceChip {database} />
      <span class="shrink-0 opacity-30">|</span>
    {/if}
    {#if result.hasMore && result.rows.length >= result.count}
      <span class="min-w-12 shrink-[1000] truncate tabular-nums opacity-70">First {result.rows.length.toLocaleString()} rows</span>
    {:else}
      <button
        class="-mx-1 min-w-12 shrink-[1000] cursor-pointer truncate rounded px-1 tabular-nums opacity-70 hover:bg-base-content/10"
        onclick={() => void copyRowCount()}
        data-testid="result-row-count"
      >
        {pluralize(result.count, 'row')}
        {#if result.rows.length < result.count}
          <span class="opacity-60">· {result.rows.length.toLocaleString()} loaded</span>
        {/if}
      </button>
    {/if}
    {#if result.filters.length > 0}
      <span class="flex min-w-0 items-center gap-1 text-primary">
        <i class="ph ph-funnel shrink-0 text-sm"></i>
        <span class="truncate">Filtered by {result.filters.map((filter) => filter.name).join(', ')}</span>
      </span>
    {/if}
    {#if pinnedCount > 0}
      <span class="flex shrink-0 items-center gap-1 text-warning" data-testid="result-pinned-warning">
        <i class="ph ph-warning text-sm"></i>
        {pluralize(pinnedCount, 'new row')} pinned at the top
        <button class="btn btn-ghost btn-xs" disabled={loading} onclick={() => void requery(result.filters, result.sorts)}>
          <i class="ph ph-arrow-clockwise text-sm"></i>Reload
        </button>
      </span>
    {/if}
    {#if loadingMore}
      <span class="flex shrink-0 items-center gap-1 opacity-70">
        <span class="loading loading-spinner loading-xs"></span>
        Loading more rows…
      </span>
    {/if}
    {#if loading}
      <span class="loading loading-bars loading-xs shrink-0 opacity-70"></span>
    {/if}
    {#if errorMessage}
      <span class="min-w-0 truncate text-error" title={errorMessage}>{errorMessage}</span>
      <ReportErrorButton source="Result tab" error={errorMessage} class="btn btn-ghost btn-xs h-5 min-h-5 px-1.5 text-[0.6875rem] font-normal" />
    {/if}
    <div class="ml-auto -mr-2 flex min-w-0 items-center gap-1">
      {#if view === 'table' && !pivoted}
        <span class="mr-2 flex min-w-0 items-center">
          <SelectionStats {result} {rows} {database} {selection} complete={!canLoadMore} oncopy={showCopyMessage} />
        </span>
      {:else if view === 'table' && pivoted}
        <span class="mr-2 flex min-w-0 items-center">
          <SelectionStats {result} {rows} {database} selection={null} complete={!canLoadMore} computed={pivotStats} oncopy={showCopyMessage} />
        </span>
      {/if}
      {#if editing}
        <div class="tooltip tooltip-bottom z-60" data-tip="Add row">
          <button class="btn btn-ghost btn-xs btn-square" onclick={() => (insertingRow = true)} data-testid="result-add-row">
            <i class="ph ph-plus text-sm"></i>
          </button>
        </div>
      {/if}
      {#if view === 'table' && !pivoted && (isEditableTable || canEdit || isQueryResult)}
        <div class="tooltip tooltip-bottom tooltip-end z-60" data-tip={editDisabledMessage ?? (editing ? 'Done editing' : 'Edit')}>
          <button
            class="btn btn-xs btn-square {editing ? 'btn-warning' : 'btn-ghost'}"
            disabled={!canEdit}
            onclick={toggleEditing}
            data-testid={editing ? 'result-done-editing' : 'result-edit'}
          >
            <i class="ph {editing ? 'ph-check' : 'ph-pencil-simple'} text-sm"></i>
          </button>
        </div>
      {/if}
      {#if database !== null}
        <div class="tooltip tooltip-bottom tooltip-end z-60" data-tip="Download to Workspace">
          <button class="btn btn-ghost btn-xs btn-square" onclick={() => (transferMode = 'download')} data-testid="result-download">
            <i class="ph ph-cloud-arrow-down text-sm"></i>
          </button>
        </div>
      {/if}
      <div class="tooltip tooltip-bottom tooltip-end z-60" data-tip="Export CSV">
        <button class="btn btn-ghost btn-xs btn-square" onclick={startExport} data-testid="result-export-csv">
          <i class="ph ph-download-simple text-sm"></i>
        </button>
      </div>
    </div>
  </div>
  {#if pivoted}
    <PivotView bind:this={pivotView} bind:selectionStats={pivotStats} {result} {database} {rows} {view} complete={!canLoadMore} onmessage={showCopyMessage} ondrill={drill} />
  {:else if view === 'chart'}
    <ChartView {result} {database} {rows} complete={!canLoadMore} onmessage={showCopyMessage} />
  {:else if lineHeight > 0}
    <VirtualTable
      let:item
      let:index
      bind:startIndex
      bind:endIndex
      items={items}
      initialScrollLeft={scrollLeft}
      initialScrollTop={scrollTop}
      onBottomReached={() => void loadMore()}
      onScrolled={(scrollLeft_, scrollTop_) => {
        scrollLeft = scrollLeft_;
        scrollTop = scrollTop_;
      }}
    >
      <div slot="header" class="flex items-stretch font-mono text-xs font-semibold" style:width="{totalWidth}px">
        <div
          class="border-r border-b border-(--grid-line) bg-(--tab-bar) px-1 py-1.5 whitespace-pre sticky left-0 z-10"
          onmousedown={selectAll}
          data-testid="result-select-all"
          style:width="{numberColumnWidth}px"
          style:min-width="{numberColumnWidth}px"
          style:max-width="{numberColumnWidth}px"
        >
          &nbsp;
          <div
            class="absolute top-0 bottom-0 -right-0.75 w-1.5 cursor-col-resize z-50"
            onmousedown={(event) => {
              event.stopPropagation()
              startResizeNumberColumn()
            }}
          ></div>
        </div>
        {#each result.columns as column, colIndex (colIndex)}
          <div
            class="relative flex items-center gap-1 border-r border-b border-(--grid-line) px-2 py-1.5 {isColHeaderSelected(selection, colIndex)
              ? 'bg-[color-mix(in_oklch,var(--color-primary)_18%,var(--tab-bar))]'
              : 'bg-(--tab-bar)'}
              {isTextSelectCell(textSelectCell, HEADER_ROW, colIndex) ? 'select-text cursor-text outline -outline-offset-1 outline-primary' : 'select-none'}"
            data-text-select={isTextSelectCell(textSelectCell, HEADER_ROW, colIndex) ? '' : undefined}
            onmousedown={(event) => startColSelection(event, colIndex)}
            ondblclick={(event) => startTextSelect(event, HEADER_ROW, colIndex)}
            onmouseenter={() => extendToCol(colIndex)}
            style:width="{columnWidths[colIndex]}px"
            style:min-width="{columnWidths[colIndex]}px"
            style:max-width="{columnWidths[colIndex]}px"
          >
            <div class="min-w-0 flex-1 truncate whitespace-pre" data-testid="result-column">{column.name}</div>
            <button
              class="flex shrink-0 cursor-pointer items-center"
              onmousedown={(event) => event.stopPropagation()}
              ondblclick={(event) => event.stopPropagation()}
              onclick={() => (filteringCol = colIndex)}
              data-testid="result-column-filter"
            >
              <i class="ph ph-funnel text-sm {filterOf(result.filters, column.name) ? 'text-primary' : 'opacity-40 hover:opacity-100'}"></i>
            </button>
            <button
              class="flex shrink-0 cursor-pointer items-center"
              onmousedown={(event) => event.stopPropagation()}
              ondblclick={(event) => event.stopPropagation()}
              onclick={() => cycleSort(colIndex)}
              data-testid="result-column-sort"
            >
              <i class="ph {SORT_ICONS[sortDirectionOf(result.sorts, column.name) ?? 'none']} text-sm"></i>
            </button>
            <div
              class="absolute top-0 bottom-0 -right-0.75 w-1.5 cursor-col-resize z-50"
              onmousedown={(event) => {
                event.stopPropagation()
                startResize(colIndex)
              }}
            ></div>
          </div>
        {/each}
      </div>
      <div
        class="group flex h-full items-stretch font-mono text-xs {index < pinnedCount ? 'bg-[color-mix(in_oklch,var(--color-warning)_12%,var(--tab-surface))]' : ''}"
        style:width="{totalWidth}px"
        data-testid="result-row"
      >
        <div
          class="sticky left-0 z-10 flex items-start justify-end truncate border-r border-b border-(--grid-line) px-1 py-1 whitespace-pre tabular-nums {isRowHeaderSelected(selection, index)
            ? 'bg-[color-mix(in_oklch,var(--color-primary)_18%,var(--tab-bar))]'
            : 'bg-(--tab-bar)'}"
          onmousedown={(event) => startRowSelection(event, index)}
          onmouseenter={() => extendToRow(index)}
          data-selected={isRowHeaderSelected(selection, index) ? '' : undefined}
          data-testid="result-row-number"
          style:width="{numberColumnWidth}px"
          style:min-width="{numberColumnWidth}px"
          style:max-width="{numberColumnWidth}px"
        >
          {#if editing}
            <button
              class="hidden cursor-pointer items-center text-error group-hover:flex"
              onmousedown={(event) => event.stopPropagation()}
              onclick={() => (deletingRow = {row: rows[index], number: index + 1})}
              data-testid="result-row-delete"
            >
              <i class="ph ph-trash text-sm"></i>
            </button>
          {/if}
          <span class="truncate {isRowHeaderSelected(selection, index) ? 'opacity-90' : 'opacity-50'} {editing ? 'group-hover:hidden' : ''}">
            {index + 1}
          </span>
        </div>
        {#each result.columns as column, colIndex (colIndex)}
          <div
            class="
              flex items-start border-r border-b border-(--grid-line) px-2 py-1 tabular-nums
              {isCellSelected(selection, index, colIndex) ? 'bg-[color-mix(in_oklch,var(--color-primary)_22%,var(--tab-surface))]' : 'group-hover:bg-[color-mix(in_oklch,currentColor_6%,var(--tab-surface))]'}
              {isTextSelectCell(textSelectCell, index, colIndex) ? 'select-text cursor-text outline -outline-offset-1 outline-primary' : 'select-none'}
            "
            data-text-select={isTextSelectCell(textSelectCell, index, colIndex) ? '' : undefined}
            onmousedown={(event) => startCellSelection(event, index, colIndex)}
            onmouseenter={() => extendToCell(index, colIndex)}
            ondblclick={(event) => openCell(event, index, colIndex)}
            style:width="{columnWidths[colIndex]}px"
            style:min-width="{columnWidths[colIndex]}px"
            style:max-width="{columnWidths[colIndex]}px"
          >
            <div class="w-full min-w-0">
              <div class="truncate whitespace-pre w-full" data-testid="result-cell">
                {#if item.values[colIndex] === null}
                  <span class="italic opacity-40">NULL</span>
                {:else}
                  {item.values[colIndex]}
                {/if}
              </div>
              {#if cellDisplays[index]?.[colIndex]?.hiddenLines}
                {@const hiddenLines = cellDisplays[index][colIndex].hiddenLines}
                <div class="flex h-3.5 items-center gap-0.5 truncate font-sans text-[10px] leading-none opacity-50">
                  <i class="ph ph-dots-three shrink-0 text-xs"></i>
                  {hiddenLines.toLocaleString()} more {hiddenLines === 1 ? 'line' : 'lines'}
                </div>
              {/if}
            </div>
          </div>
        {/each}
      </div>
    </VirtualTable>
  {/if}
  {#if filteringCol !== null}
    <ColumnFilterDialog
      column={result.columns[filteringCol]}
      filter={filterOf(result.filters, result.columns[filteringCol].name)}
      onapply={(filter) => setFilter(filter, result.columns[filteringCol!].name)}
      onclose={() => (filteringCol = null)}
    />
  {/if}
  {#if fullTextCell !== null}
    {@const cell = fullTextCell}
    <CellTextDialog
      columnName={result.columns[cell.col].name}
      text={formatValue(rows[cell.row].values[cell.col]) ?? ''}
      onclose={() => (fullTextCell = null)}
    />
  {/if}
  {#if editingCell !== null}
    {@const cell = editingCell}
    <CellEditDialog
      column={result.columns[cell.col]}
      value={rows[cell.row].values[cell.col]}
      onupdate={(value) => updateCell(rows[cell.row], cell.col, value)}
      onclose={() => (editingCell = null)}
    />
  {/if}
  {#if insertingRow}
    <InsertRowDialog
      columns={result.columns}
      table={result.name}
      {database}
      oninsert={insertRow}
      onclose={() => (insertingRow = false)}
    />
  {/if}
  {#if deletingRow !== null}
    {@const target = deletingRow}
    <DeleteRowDialog
      rowNumber={target.number}
      table={result.name}
      {database}
      ondelete={() => deleteRow(target.row)}
      onclose={() => (deletingRow = null)}
    />
  {/if}
  {#if transferMode !== null}
    <TransferDialog mode={transferMode} {result} {database} pivotRows={transferMode === 'export' ? pivotRows : null} onclose={() => (transferMode = null)} />
  {/if}
  {#if copying !== null}
    {@const target = copying}
    <CopyDialog
      {result}
      {database}
      selection={target.selection}
      description={`Copying ${target.description}`}
      total={target.total}
      cells={target.cells}
      oncopied={() => showCopyMessage(`Copied ${target.description}`)}
      onclose={() => (copying = null)}
    />
  {/if}
  {#if copyMessage}
    <div
      transition:fade={{duration: 150}}
      class="pointer-events-none absolute bottom-3 left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 rounded-box bg-base-300 px-3 py-2 text-xs shadow-lg"
    >
      <i class="ph ph-check-circle text-sm text-success"></i>
      {copyMessage}
    </div>
  {/if}
</div>
