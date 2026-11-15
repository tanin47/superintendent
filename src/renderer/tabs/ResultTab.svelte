<script lang="ts">
import VirtualTable, {type Item} from "svelte-virtual-table-by-tanin";

let count: number = 6000

interface Column {
  name: string;
  width: number;
  align?: 'right';
}

let scrollLeft: number = 0;
let scrollTop: number = 0;

const columns: Column[] = [
  {name: '#', width: 56, align: 'right'},
  {name: 'Username', width: 120},
  {name: 'Address', width: 350},
  {name: 'Email', width: 200},
  {name: 'Random number', width: 140, align: 'right'}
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

let totalWidth: number = columns.reduce((acc, x) => acc + x.width, 0);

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

</script>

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
      {#each columns as column, colIndex (colIndex)}
        <div
          class="truncate border-r border-b border-(--grid-line) bg-(--tab-bar) px-2 py-1.5 whitespace-pre {colIndex === 0 ? 'sticky left-0 z-10' : ''}"
          class:text-right={column.align === 'right'}
          style:width="{column.width}px"
          style:min-width="{column.width}px"
        >{column.name}</div>
      {/each}
    </div>
    <div class="group flex h-full items-stretch text-xs" style:width="{totalWidth}px">
      {#each columns as column, colIndex (colIndex)}
        <div
          class="flex items-center truncate border-r border-b border-(--grid-line) px-2 whitespace-pre tabular-nums {colIndex === 0
            ? 'sticky left-0 z-10 bg-(--tab-bar)'
            : 'group-hover:bg-[color-mix(in_oklch,currentColor_6%,var(--tab-surface))]'}"
          class:justify-end={column.align === 'right'}
          style:width="{column.width}px"
          style:min-width="{column.width}px"
        >
          <span class="truncate" class:opacity-50={colIndex === 0}>
            {#if colIndex === 0}
              {index + 1}
            {:else}
              {item.values[colIndex - 1]}
            {/if}
          </span>
        </div>
      {/each}
    </div>
  </VirtualTable>
</div>
