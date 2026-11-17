<script lang="ts">
  import { onMount } from 'svelte';
  import { basicSetup } from 'codemirror';
  import { EditorView, keymap } from '@codemirror/view';
  import { Prec } from '@codemirror/state';
  import { format } from 'sql-formatter';
  import { bottomTabs, type Tab } from '../tabStore.svelte';
  import { saveQuery } from '../queryStore.svelte';

  let { tab }: { tab: Tab } = $props();

  const theme = EditorView.theme(
    {
      '&': { height: '100%', backgroundColor: 'transparent', color: 'var(--color-base-content)' },
      '&.cm-focused': { outline: 'none' },
      '.cm-scroller': { overflow: 'auto' },
      '.cm-content': { caretColor: 'var(--color-base-content)' },
      '.cm-cursor': { borderLeftColor: 'var(--color-base-content)' },
      '.cm-gutters': { backgroundColor: 'transparent', border: 'none' },
      '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'transparent' },
    },
    { dark: true },
  );

  let container: HTMLDivElement;
  let view: EditorView;
  let running = $state(false);
  let errorMessage = $state<string | null>(null);

  async function run(): Promise<void> {
    const sql = view.state.doc.toString();
    if (running || sql.trim() === '') return;

    running = true;
    errorMessage = null;
    try {
      const result = await window.electron.runQuery(sql, tab.queryName);
      tab.queryName = result.name;
      tab.title = result.name;
      tab.sql = sql;
      saveQuery(result.name, sql);
      bottomTabs.open('result', result.name, result);
    } catch (error) {
      console.error(error);
      errorMessage = error instanceof Error ? error.message : String(error);
    } finally {
      running = false;
    }
  }

  function formatSql(): void {
    const sql = view.state.doc.toString();
    if (sql.trim() === '') return;
    try {
      const formatted = format(sql, { language: 'duckdb' });
      errorMessage = null;
      if (formatted !== sql) {
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: formatted } });
      }
    } catch (error) {
      console.error(error);
      errorMessage = error instanceof Error ? error.message : String(error);
    }
    view.focus();
  }

  onMount(() => {
    const runKeymap = Prec.highest(
      keymap.of([
        {
          key: 'Mod-Enter',
          run: () => {
            void run();
            return true;
          },
        },
      ]),
    );
    view = new EditorView({ parent: container, doc: tab.sql, extensions: [runKeymap, basicSetup, theme] });
    return () => view.destroy();
  });
</script>

<div class="flex h-full w-full flex-col">
  <div class="flex shrink-0 items-center gap-1 border-b border-base-300 px-2 py-1">
    <button class="btn btn-ghost btn-xs" onclick={run} disabled={running}>
      {#if running}
        <span class="loading loading-spinner loading-xs"></span>
      {:else}
        <i class="ph ph-play text-sm"></i>
      {/if}
      Run
    </button>
    <button class="btn btn-ghost btn-xs" onclick={formatSql}><i class="ph ph-magic-wand text-sm"></i>Format</button>
  </div>
  {#if errorMessage}
    <pre class="max-h-24 shrink-0 overflow-auto border-b border-base-300 px-2 py-1 font-mono text-xs whitespace-pre text-error select-text">{errorMessage}</pre>
  {/if}
  <div bind:this={container} class="min-h-0 flex-1"></div>
</div>
