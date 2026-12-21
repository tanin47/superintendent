<script lang="ts">
  import ReportErrorButton from './ReportErrorButton.svelte';

  let { source, error, class: className = '', height = 'h-24' }: { source: string; error: string; class?: string; height?: string } = $props();
</script>

<div class="flex flex-col items-end gap-1 {className}">
  <textarea
    class="textarea textarea-xs {height} w-full resize-none overflow-auto whitespace-pre font-mono text-error"
    wrap="off"
    readonly
    value={error}
  ></textarea>
  <ReportErrorButton {source} {error} class="btn btn-ghost btn-xs h-5 min-h-5 px-1.5 text-[0.6875rem] font-normal opacity-70 hover:opacity-100" />
</div>
