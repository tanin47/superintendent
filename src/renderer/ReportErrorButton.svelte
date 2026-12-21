<script lang="ts">
  import { openErrorReport } from './errorReportStore.svelte';

  let { source, error, class: className = 'btn btn-ghost btn-xs' }: { source: string; error: string; class?: string } = $props();
</script>

<button type="button" class="{className} shrink-0" onclick={() => openErrorReport(source, error)} data-testid="report-error">
  <i class="ph ph-paper-plane-tilt text-sm"></i>Report
</button>
