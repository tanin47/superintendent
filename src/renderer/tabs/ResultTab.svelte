<script lang="ts">
import VirtualTable, {type Item} from "svelte-virtual-table-by-tanin";

let count: number = 6000

interface Column {
  name: string;
}

let scrollLeft: number = 0;
let scrollTop: number = 0;

const columns: Column[] = [
  {name: 'Username'},
  {name: 'Address'},
  {name: 'Email'},
  {name: 'Random number'}
]

const items: Item[] = Array.from({length: count}, (_, i) => ({
  rowHeight: getRowHeight(i),
  values: [
    `User ${i + 1}`,
    `Address ${i + 1}, Street ${i + 1}, City ${i + 1}`,
    `user${i + 1}@email.com`,
    `${i + 13284098324}`.padStart(10, '0')
  ]
}));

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

function getRowHeight(rowIndex: number) {
  // Simulate variable heights
  if ((rowIndex % 10) === 0) {
    return 28 * 2;
  } else {
    return 28;
  }
}

let MIN_NUMBER_COLUMN_WIDTH = 24; // 2 characters
let numberColumnWidth: number = MIN_NUMBER_COLUMN_WIDTH;
let columnWidths: number[] = columns.map((c) => getColumnWidth(c.name.length))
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
  on:mousemove={handleResize}
  on:mouseup={stopResize}
/>

<div class="font-mono text-xs hidden" bind:this={dummyElem}></div>

<div class="relative flex h-full w-full flex-col [--grid-line:color-mix(in_oklch,currentColor_10%,transparent)]">
  <div class="flex h-7 shrink-0 items-center gap-2 border-b border-(--grid-line) px-3 text-xs">
    <i class="ph ph-rows text-sm opacity-60"></i>
    <span class="tabular-nums opacity-70">
      {items.length.toLocaleString()} rows
    </span>
    <button class="btn btn-ghost btn-xs ml-auto -mr-2">
      <i class="ph ph-download-simple text-sm"></i>Export
    </button>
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
    <div slot="header" class="flex items-stretch text-xs font-semibold" style:width="{totalWidth}px">
      <div
        class="border-r border-b border-(--grid-line) bg-(--tab-bar) px-2 py-1.5 whitespace-pre sticky left-0 z-10"
        style:width="{numberColumnWidth}px"
        style:min-width="{numberColumnWidth}px"
        style:max-width="{numberColumnWidth}px"
      >
        &nbsp;
        <div
          class="absolute top-0 bottom-0 -right-0.75 w-1.5 cursor-col-resize z-50"
          onmousedown={() => {startResizeNumberColumn()}}
        ></div>
      </div>
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      {#each columns as column, colIndex (colIndex)}
        <div
          class="border-r border-b border-(--grid-line) bg-(--tab-bar) px-2 py-1.5 relative"
          style:width="{columnWidths[colIndex]}px"
          style:min-width="{columnWidths[colIndex]}px"
          style:max-width="{columnWidths[colIndex]}px"
        >
          <div class="truncate whitespace-pre w-full">{column.name}</div>
          <div
            class="absolute top-0 bottom-0 -right-0.75 w-1.5 cursor-col-resize z-50"
            onmousedown={() => {startResize(colIndex)}}
          ></div>
        </div>
      {/each}
    </div>
    <div class="group flex h-full items-stretch text-xs" style:width="{totalWidth}px">
      <div
        class="flex items-center justify-end truncate border-r border-b border-(--grid-line) px-2 whitespace-pre tabular-nums sticky left-0 z-10 bg-(--tab-bar) "
        style:width="{numberColumnWidth}px"
        style:min-width="{numberColumnWidth}px"
        style:max-width="{numberColumnWidth}px"
      >
        <span class="truncate opacity-50">
          {index + 1}
        </span>
      </div>
      {#each columns as column, colIndex (colIndex)}
        <div
          class="flex items-center truncate border-r border-b border-(--grid-line) px-2 whitespace-pre tabular-nums group-hover:bg-[color-mix(in_oklch,currentColor_6%,var(--tab-surface))]"
          style:width="{columnWidths[colIndex]}px"
          style:min-width="{columnWidths[colIndex]}px"
          style:max-width="{columnWidths[colIndex]}px"
        >
          <span class="truncate">
            {item.values[colIndex]}
          </span>
        </div>
      {/each}
    </div>
  </VirtualTable>
</div>
