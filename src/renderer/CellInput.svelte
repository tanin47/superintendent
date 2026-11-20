<script lang="ts" module>
  import type { QueryColumn } from '../common/types';

  export function initialInputText(column: QueryColumn): string {
    return column.tpe === 'boolean' ? 'true' : '';
  }

  export function isInputValid(column: QueryColumn, text: string): boolean {
    return column.tpe === 'varchar' || text.trim() !== '';
  }

  export function toInputValue(column: QueryColumn, text: string): string {
    return column.tpe === 'varchar' ? text : text.trim();
  }
</script>

<script lang="ts">
  let {
    column,
    text = $bindable(),
    disabled = false,
    textareaClass = 'h-32',
  }: {
    column: QueryColumn;
    text: string;
    disabled?: boolean;
    textareaClass?: string;
  } = $props();

  const isNumber = $derived(column.tpe === 'bigint' || column.tpe === 'double');
  const isTimestamp = $derived(column.tpe === 'timestamp');
</script>

{#if column.tpe === 'boolean'}
  <select class="select select-sm w-full" bind:value={text} {disabled}>
    <option value="true">true</option>
    <option value="false">false</option>
  </select>
{:else if column.tpe === 'varchar'}
  <textarea class="textarea textarea-sm w-full font-mono {textareaClass}" bind:value={text} {disabled}></textarea>
{:else}
  <input
    class="input input-sm w-full"
    type={isTimestamp ? 'datetime-local' : 'number'}
    step={isTimestamp ? 1 : isNumber ? 'any' : undefined}
    value={text}
    oninput={(event) => (text = event.currentTarget.value)}
    {disabled}
  />
{/if}
