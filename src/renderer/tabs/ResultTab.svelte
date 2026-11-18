<script lang="ts">
import VirtualTable, {type Item} from "svelte-virtual-table-by-tanin";
import {onDestroy} from "svelte";
import {fade} from "svelte/transition";
import type {Filter, QueryResult, Sort, SortDirection} from "../../common/types";
import ColumnFilterDialog from "../ColumnFilterDialog.svelte";
import CellEditDialog from "../CellEditDialog.svelte";
import TransferDialog from "../TransferDialog.svelte";
import SourceChip from "../SourceChip.svelte";
import {isMockResult, requeryMockResult} from "../databaseStore.svelte";

export let result: QueryResult
export let database: string | null = null
export let onchange: (result: QueryResult) => void

let transferMode: 'export' | 'download' | null = null

interface SelectionRange {
  start: number
  end: number
}

interface Selection {
  selectedRowRange: SelectionRange | null
  selectedColRange: SelectionRange | null
}

let selection: Selection | null = null

let loading = false
let editing = false

$: if (result.type !== 'csv') editing = false

let editingCell: {row: number, col: number} | null = null

async function updateCell(row: number, col: number, value: string | null) {
  await window.electron.updateCell(result.name, result.columns[col].name, result.rows[row].rowId, value)
  await requery(result.filters, result.sorts)
}
let errorMessage: string | null = null

async function requery(filters: Filter[], sorts: Sort[]) {
  loading = true
  errorMessage = null
  try {
    const plainFilters = filters.map(({name, op, value}) => ({name, op, value}))
    const plainSorts = sorts.map(({name, direction}) => ({name, direction}))
    onchange(await (
      requeryMockResult(database, result.name, plainFilters, plainSorts) ??
      window.electron.queryTable(result.name, result.type, plainFilters, plainSorts)
    ))
  } catch (error) {
    console.error(error)
    errorMessage = error instanceof Error ? error.message : String(error)
  } finally {
    loading = false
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
  void requery(result.filters, sorts)
}

let filteringCol: number | null = null

function filterOf(filters: Filter[], name: string): Filter | null {
  return filters.find((filter) => filter.name === name) ?? null
}

function setFilter(filter: Filter | null, name: string) {
  const filters = result.filters.filter((f) => f.name !== name)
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

function selectAll(event: MouseEvent) {
  if (event.button !== 0) return
  event.preventDefault()
  selectionAnchor = null
  selection = {selectedRowRange: null, selectedColRange: null}
}

function startRowSelection(event: MouseEvent, row: number) {
  if (event.button !== 0) return
  event.preventDefault()
  selectionAnchor = {kind: 'rows', row}
  selection = {selectedRowRange: toRange(row, row), selectedColRange: null}
}

function startColSelection(event: MouseEvent, col: number) {
  if (event.button !== 0 || isTextSelectCell(textSelectCell, HEADER_ROW, col)) return
  event.preventDefault()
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

function describeCopy(selection: Selection): string {
  const {selectedRowRange, selectedColRange} = selection
  if (selectedRowRange === null && selectedColRange === null) {
    return `Copied all ${pluralize(result.count, 'row')}`
  } else if (selectedColRange === null) {
    return `Copied ${pluralize(rangeSize(selectedRowRange!), 'row')}`
  } else if (selectedRowRange === null) {
    return `Copied ${pluralize(rangeSize(selectedColRange), 'column')}`
  } else {
    return `Copied ${pluralize(rangeSize(selectedRowRange) * rangeSize(selectedColRange), 'cell')}`
  }
}

function isEditing(): boolean {
  const active = document.activeElement
  return active instanceof HTMLElement && (active.isContentEditable || active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')
}

function handleKeydown(event: KeyboardEvent) {
  if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'c') return
  if (selection === null || textSelectCell !== null || root.offsetParent === null || isEditing()) return

  event.preventDefault()
  copyMessage = describeCopy(selection)
  clearTimeout(copyMessageTimer)
  copyMessageTimer = setTimeout(() => {
    copyMessage = null
  }, COPY_MESSAGE_DURATION_MS)
}

onDestroy(() => clearTimeout(copyMessageTimer))

let scrollLeft: number = 0;
let scrollTop: number = 0;

const ROW_HEIGHT = 28

function formatValue(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (value instanceof Date) return value.toISOString()
  return String(value)
}

let items: Item[] = []
$: items = result.rows.map((row) => ({rowHeight: ROW_HEIGHT, values: row.values.map(formatValue)}))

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
const context = canvas.getContext("2d");

$: if (dummyElem) {
  font = getCanvasFont(dummyElem);
  context!.font = font;
}

function getColumnWidth(textLength: number) {
  let text = ''
  for (let i = 0; i < textLength; i++) {
    text += 'a'
  }

  const metrics = context!.measureText(text);
  // +8 for padding, + 1 for the right border, +12 for filter icon, +4 for gap, +14 for editing icon, +4 for gap
  return metrics.width + 8 + 1 + 12 + 4 + 14 + 4;
}

let startIndex: number = 0;
let endIndex: number = 0;

let MIN_NUMBER_COLUMN_WIDTH = 24; // 2 characters
const MAX_COLUMN_CHAR_WIDTH = 50
let numberColumnWidth: number = MIN_NUMBER_COLUMN_WIDTH;
let columnWidths: number[] = []
let columnWidthsKey: string | null = null
$: {
  const key = result.columns.map((c) => c.name).join('\u0000')
  if (key !== columnWidthsKey) {
    columnWidthsKey = key
    columnWidths = result.columns.map((c) => getColumnWidth(Math.min(Math.max(c.name.length, c.maxCharWidthCount), MAX_COLUMN_CHAR_WIDTH)))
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

<div class="font-mono text-xs hidden" bind:this={dummyElem}></div>

<div bind:this={root} class="relative flex h-full w-full flex-col [--grid-line:color-mix(in_oklch,currentColor_10%,transparent)]" class:result-editing={editing}>
  <div class="flex h-7 shrink-0 items-center gap-2 border-b border-(--grid-line) px-3 text-xs">
    {#if database !== null}
      <SourceChip {database} />
      <span class="opacity-30">|</span>
    {/if}
    <i class="ph ph-rows text-sm opacity-60"></i>
    <span class="tabular-nums opacity-70">
      {pluralize(result.count, 'row')}
    </span>
    {#if result.filters.length > 0}
      <span class="flex min-w-0 items-center gap-1 text-primary">
        <i class="ph ph-funnel shrink-0 text-sm"></i>
        <span class="truncate">Filtered by {result.filters.map((filter) => filter.name).join(', ')}</span>
      </span>
    {/if}
    {#if loading}
      <span class="loading loading-bars loading-xs opacity-70"></span>
    {/if}
    {#if errorMessage}
      <span class="min-w-0 truncate text-error" title={errorMessage}>{errorMessage}</span>
    {/if}
    <div class="ml-auto -mr-2 flex items-center gap-1">
      {#if result.type === 'csv' && !isMockResult(database, result.name)}
        <button
          class="btn btn-xs {editing ? 'btn-warning' : 'btn-ghost'}"
          onclick={() => (editing = !editing)}
        >
          <i class="ph {editing ? 'ph-check' : 'ph-pencil-simple'} text-sm"></i>{editing ? 'Done editing' : 'Edit'}
        </button>
      {/if}
      {#if database !== null}
        <button class="btn btn-ghost btn-xs" onclick={() => (transferMode = 'download')}>
          <i class="ph ph-cloud-arrow-down text-sm"></i>Download to Workspace
        </button>
      {/if}
      <button class="btn btn-ghost btn-xs" onclick={() => (transferMode = 'export')}>
        <i class="ph ph-download-simple text-sm"></i>Export CSV
      </button>
    </div>
  </div>
  <VirtualTable
    let:item
    let:index
    bind:startIndex
    bind:endIndex
    items={items}
    initialScrollLeft={scrollLeft}
    initialScrollTop={scrollTop}
    onBottomReached={() => {
      console.log("onBottomReached")
    }}
    onScrolled={(scrollLeft_, scrollTop_) => {
      scrollLeft = scrollLeft_;
      scrollTop = scrollTop_;
    }}
  >
    <div slot="header" class="flex items-stretch font-mono text-xs font-semibold" style:width="{totalWidth}px">
      <div
        class="border-r border-b border-(--grid-line) bg-(--tab-bar) px-1 py-1.5 whitespace-pre sticky left-0 z-10"
        onmousedown={selectAll}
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
          class="relative flex items-center gap-1 border-r border-b border-(--grid-line) px-2 py-1.5 {isColSelected(selection, colIndex)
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
          <div class="min-w-0 flex-1 truncate whitespace-pre">{column.name}</div>
          <button
            class="flex shrink-0 cursor-pointer items-center"
            onmousedown={(event) => event.stopPropagation()}
            ondblclick={(event) => event.stopPropagation()}
            onclick={() => (filteringCol = colIndex)}
          >
            <i class="ph ph-funnel text-sm {filterOf(result.filters, column.name) ? 'text-primary' : 'opacity-40 hover:opacity-100'}"></i>
          </button>
          <button
            class="flex shrink-0 cursor-pointer items-center"
            onmousedown={(event) => event.stopPropagation()}
            ondblclick={(event) => event.stopPropagation()}
            onclick={() => cycleSort(colIndex)}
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
    <div class="group flex h-full items-stretch font-mono text-xs" style:width="{totalWidth}px">
      <div
        class="sticky left-0 z-10 flex items-center justify-end truncate border-r border-b border-(--grid-line) px-1 whitespace-pre tabular-nums {isRowSelected(selection, index)
          ? 'bg-[color-mix(in_oklch,var(--color-primary)_18%,var(--tab-bar))]'
          : 'bg-(--tab-bar)'}"
        onmousedown={(event) => startRowSelection(event, index)}
        onmouseenter={() => extendToRow(index)}
        style:width="{numberColumnWidth}px"
        style:min-width="{numberColumnWidth}px"
        style:max-width="{numberColumnWidth}px"
      >
        <span class="truncate {isRowSelected(selection, index) ? 'opacity-90' : 'opacity-50'}">
          {index + 1}
        </span>
      </div>
      {#each result.columns as column, colIndex (colIndex)}
        <div
          class="
            flex items-center border-r border-b border-(--grid-line) px-2 tabular-nums
            {isCellSelected(selection, index, colIndex) ? 'bg-[color-mix(in_oklch,var(--color-primary)_22%,var(--tab-surface))]' : 'group-hover:bg-[color-mix(in_oklch,currentColor_6%,var(--tab-surface))]'}
            {isTextSelectCell(textSelectCell, index, colIndex) ? 'select-text cursor-text outline -outline-offset-1 outline-primary' : 'select-none'}
          "
          data-text-select={isTextSelectCell(textSelectCell, index, colIndex) ? '' : undefined}
          onmousedown={(event) => startCellSelection(event, index, colIndex)}
          onmouseenter={() => extendToCell(index, colIndex)}
          ondblclick={(event) => startTextSelect(event, index, colIndex)}
          style:width="{columnWidths[colIndex]}px"
          style:min-width="{columnWidths[colIndex]}px"
          style:max-width="{columnWidths[colIndex]}px"
        >
          <div class="truncate whitespace-pre w-full">
            {#if item.values[colIndex] === null}
              <span class="italic opacity-40">NULL</span>
            {:else}
              {item.values[colIndex]}
            {/if}
          </div>
        </div>
      {/each}
    </div>
  </VirtualTable>
  {#if filteringCol !== null}
    <ColumnFilterDialog
      column={result.columns[filteringCol]}
      filter={filterOf(result.filters, result.columns[filteringCol].name)}
      onapply={(filter) => setFilter(filter, result.columns[filteringCol!].name)}
      onclose={() => (filteringCol = null)}
    />
  {/if}
  {#if editingCell !== null}
    {@const cell = editingCell}
    <CellEditDialog
      column={result.columns[cell.col]}
      value={result.rows[cell.row].values[cell.col]}
      onupdate={(value) => updateCell(cell.row, cell.col, value)}
      onclose={() => (editingCell = null)}
    />
  {/if}
  {#if transferMode !== null}
    <TransferDialog mode={transferMode} {result} {database} onclose={() => (transferMode = null)} />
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
