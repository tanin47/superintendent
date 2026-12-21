<script lang="ts">
  import { onMount } from 'svelte';
  import { reportError } from '../errorReporting';
  import { crosshairCursor, drawSelection, dropCursor, EditorView, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers, rectangularSelection } from '@codemirror/view';
  import { Compartment, EditorState, Prec } from '@codemirror/state';
  import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
  import { highlightSelectionMatches, searchKeymap } from '@codemirror/search';
  import { vim } from '@replit/codemirror-vim';
  import { emacs } from '@replit/codemirror-emacs';
  import { PostgreSQL, schemaCompletionSource, SQLDialect } from '@codemirror/lang-sql';
  import { acceptCompletion, autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, type Completion, type CompletionSource } from '@codemirror/autocomplete';
  import { bracketMatching, defaultHighlightStyle, HighlightStyle, indentOnInput, LanguageSupport, syntaxHighlighting, syntaxTree } from '@codemirror/language';
  import { tags } from '@lezer/highlight';
  import { type Tab } from '../tabStore.svelte';
  import { queries } from '../queryStore.svelte';
  import { runTabQuery } from '../queryRunner';
  import { formatSql } from '../sqlFormat';
  import { csvTables } from '../tableStore.svelte';
  import { databases, ENGINES, findDatabase } from '../databaseStore.svelte';
  import SourceChip from '../SourceChip.svelte';
  import QueryNameDialog from '../QueryNameDialog.svelte';
  import { cycleKeymap, preferences } from '../preferencesStore.svelte';
  import { shortcutLabel } from '../shortcuts';
  import HistoryList from '../HistoryList.svelte';
  import ConfirmDialog from '../ConfirmDialog.svelte';
  import QueryErrorDialog from '../QueryErrorDialog.svelte';
  import ReportErrorButton from '../ReportErrorButton.svelte';
  import { removeHistory, tabHistory, tabHistoryScope } from '../historyStore.svelte';
  import type { HistoryEntry } from '../../common/types';

  const editorSetup = [
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightSpecialChars(),
    history(),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
    bracketMatching(),
    closeBrackets(),
    autocompletion(),
    rectangularSelection(),
    crosshairCursor(),
    highlightActiveLine(),
    highlightSelectionMatches(),
    keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...completionKeymap]),
  ];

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

  const DuckDB = SQLDialect.define({
    ...PostgreSQL.spec,
    keywords: `${PostgreSQL.spec.keywords} qualify pivot unpivot pivot_wider pivot_longer summarize describe attach detach install load positional asof anti semi macro`,
    types: `${PostgreSQL.spec.types} tinyint utinyint usmallint uinteger ubigint hugeint uhugeint varint blob uuid json struct map list union`,
  });

  function currentSchema(): Record<string, string[]> {
    const schema: Record<string, string[]> = {};
    if (tab.database !== null) {
      for (const table of findDatabase(tab.database)?.tables ?? []) {
        schema[table.name] = table.columns.map((column) => column.name);
      }
      return schema;
    }
    for (const table of [...csvTables, ...queries]) {
      schema[table.name] = [...table.columns];
    }
    return schema;
  }

  const schemaCompletion: CompletionSource = async (context) => {
    const result = await schemaCompletionSource({ dialect: DuckDB, schema: currentSchema() })(context);
    const word = context.matchBefore(/\w+/);
    // The SQL tokenizer splits `5m_` into the number `5` and the identifier `m_`, so extend the
    // replaced range back to the start of the word.
    if (result === null || word === null || word.from >= result.from || result.to !== undefined) return result;
    return { ...result, from: word.from };
  };

  const NON_CODE_NODES = new Set(['String', 'QuotedIdentifier', 'LineComment', 'BlockComment']);

  function quoteIfNeeded(name: string): string {
    return /^[a-z_][a-z0-9_]*$/.test(name) ? name : `"${name.replaceAll('"', '""')}"`;
  }

  function columnOptions(): Map<string, string[]> {
    const tablesByColumn = new Map<string, string[]>();
    for (const [table, columns] of Object.entries(currentSchema())) {
      for (const column of columns) {
        tablesByColumn.set(column, [...(tablesByColumn.get(column) ?? []), table]);
      }
    }
    return tablesByColumn;
  }

  const quotedColumnCompletion: CompletionSource = (context) => {
    const node = syntaxTree(context.state).resolveInner(context.pos, -1);
    if (node.name !== 'QuotedIdentifier' || context.state.sliceDoc(node.from, node.from + 1) !== '"') return null;
    if (context.state.sliceDoc(node.from - 1, node.from) === '.') return null;
    const text = context.state.sliceDoc(node.from, node.to);
    const closed = text.length > 1 && text.endsWith('"') && !text.includes('\n');
    if (closed && context.pos === node.to) return null;
    const options: Completion[] = [...columnOptions()].map(([column, tables]) => ({
      label: `"${column}"`,
      displayLabel: column,
      apply: `"${column.replaceAll('"', '""')}"`,
      type: 'property',
      detail: tables.join(', '),
    }));
    return { from: node.from, to: closed ? node.to : context.pos, options, validFor: /^"[^"\n]*"?$/ };
  };

  const columnCompletion: CompletionSource = (context) => {
    const word = context.matchBefore(/\w*/);
    if (word === null || (word.from === word.to && !context.explicit)) return null;
    if (context.state.sliceDoc(word.from - 1, word.from) === '.') return null;
    if (NON_CODE_NODES.has(syntaxTree(context.state).resolveInner(context.pos, -1).name)) return null;

    const options: Completion[] = [...columnOptions()].map(([column, tables]) => ({
      label: column,
      apply: quoteIfNeeded(column),
      type: 'property',
      detail: tables.join(', '),
    }));
    return { from: word.from, options, validFor: /^\w*$/ };
  };

  const muted = (percent: number): string => `color-mix(in oklch, var(--color-base-content) ${percent}%, transparent)`;

  const highlightStyle = HighlightStyle.define([
    { tag: tags.keyword, color: 'var(--color-primary)' },
    { tag: [tags.typeName, tags.standard(tags.name)], color: 'var(--color-accent)' },
    { tag: tags.string, color: 'var(--color-success)' },
    { tag: tags.special(tags.string), color: 'var(--color-info)' },
    { tag: [tags.number, tags.bool, tags.null], color: 'var(--color-warning)' },
    { tag: [tags.lineComment, tags.blockComment], color: muted(45), fontStyle: 'italic' },
    { tag: [tags.operator, tags.punctuation, tags.paren, tags.squareBracket, tags.brace], color: muted(70) },
    { tag: tags.special(tags.name), color: 'var(--color-secondary)' },
  ]);

  let container: HTMLDivElement;
  let view: EditorView;
  let now = $state(0);

  $effect(() => {
    if (!tab.running) return;
    now = Date.now();
    const timer = setInterval(() => (now = Date.now()), 100);
    return () => clearInterval(timer);
  });

  let naming = $state(false);
  let lastName = $state('');

  async function run(): Promise<void> {
    const sql = view.state.doc.toString();
    if (tab.running || naming || sql.trim() === '') return;
    if (tab.queryName === null) {
      naming = true;
      return;
    }
    await runTabQuery(tab, sql).catch(() => undefined);
  }

  async function runNamed(name: string | null): Promise<void> {
    naming = false;
    lastName = name ?? '';
    await runTabQuery(tab, view.state.doc.toString(), true, name).catch(() => undefined);
  }

  function switchSource(database: string | null): void {
    (document.activeElement as HTMLElement | null)?.blur();
    if (database === tab.database) return;
    tab.database = database;
    tab.error = null;
    tab.errorHint = null;
    tab.executedSql = '';
    if (tab.queryName !== null) {
      tab.queryName = null;
      tab.title = 'New query';
    }
  }

  const runs = $derived(tabHistory(tab));
  let clearingHistory = $state(false);
  let viewingError = $state(false);
  let errorLine = $state<HTMLPreElement>();
  let errorLineWidth = $state(0);
  let errorClipped = $state(false);
  const errorSummary = $derived(tab.errorHint ?? tab.error?.split('\n')[0] ?? '');

  $effect(() => {
    void errorLineWidth;
    errorClipped = errorLine !== undefined && (errorSummary !== tab.error || errorLine.scrollWidth > errorLine.clientWidth);
  });
  let historyPanel: HTMLDivElement;

  function restoreFromHistory(entry: HistoryEntry): void {
    historyPanel.hidePopover();
    if (view.state.doc.toString() !== entry.sql) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: entry.sql } });
    }
    view.focus();
  }

  function clearHistory(): void {
    clearingHistory = false;
    const scope = tabHistoryScope(tab);
    if (scope !== null) removeHistory(scope);
    if (tab.historyIds.length > 0) removeHistory({ ids: tab.historyIds });
    tab.historyIds = [];
  }

  function formatEditor(): void {
    const sql = view.state.doc.toString();
    if (sql.trim() === '') return;
    try {
      const formatted = formatSql(sql, tab.database);
      tab.error = null;
      tab.errorHint = null;
      if (formatted !== sql) {
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: formatted } });
      }
    } catch (error) {
      reportError('Failed to format the SQL', error);
      tab.error = error instanceof Error ? error.message : String(error);
      tab.errorHint = null;
    }
    view.focus();
  }

  $effect(() => {
    const sql = tab.sql;
    if (view && view.state.doc.toString() !== sql) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: sql } });
    }
  });

  const syncSql = EditorView.updateListener.of((update) => {
    if (update.docChanged) tab.sql = update.state.doc.toString();
  });

  const keymapMode = new Compartment();
  const keymapExtensions = { normal: () => [], vim, emacs };
  const keymapLabels = { normal: 'Normal', vim: 'Vim', emacs: 'Emacs' };
  const keymapExtension = () => keymapExtensions[preferences.keymap]();

  function focusIfRequested(): void {
    if (!tab.focusEditor || !view) return;
    tab.focusEditor = false;
    view.focus();
  }

  $effect(focusIfRequested);

  $effect(() => {
    const extension = keymapExtension();
    view?.dispatch({ effects: keymapMode.reconfigure(extension) });
  });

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
        {
          key: 'Tab',
          run: (target) => {
            acceptCompletion(target);
            return true;
          },
          shift: () => true,
        },
        {
          key: 'Alt-Enter',
          run: () => {
            formatEditor();
            return true;
          },
        },
      ]),
    );
    view = new EditorView({ parent: container, doc: tab.sql, extensions: [keymapMode.of(keymapExtension()), runKeymap, editorSetup, new LanguageSupport(DuckDB.language), DuckDB.language.data.of({ autocomplete: schemaCompletion }), DuckDB.language.data.of({ autocomplete: columnCompletion }), DuckDB.language.data.of({ autocomplete: quotedColumnCompletion }), syntaxHighlighting(highlightStyle), theme, syncSql] });
    focusIfRequested();
    return () => view.destroy();
  });
</script>

<div class="flex h-full w-full flex-col" data-testid="query-tab">
  <div class="relative z-10 flex shrink-0 items-center gap-1 border-b border-base-300 px-2 py-1">
    <div class="dropdown shrink-0">
      <div tabindex="0" role="button" class="btn btn-ghost btn-xs gap-1 font-normal" title="Where this query runs">
        <SourceChip database={tab.database} />
        <i class="ph ph-caret-down text-xs opacity-60"></i>
      </div>
      <ul tabindex="-1" class="dropdown-content menu menu-sm z-10 mt-1 w-56 rounded-box bg-base-200 p-1 shadow">
        <li class="menu-title text-xs">Run on</li>
        <li>
          <button class:menu-active={tab.database === null} onclick={() => switchSource(null)}>
            <SourceChip database={null} />
          </button>
        </li>
        {#each databases as database (database.name)}
          <li>
            <button class:menu-active={tab.database === database.name} onclick={() => switchSource(database.name)}>
              <SourceChip database={database.name} />
              <span class="ml-auto text-xs opacity-50">{ENGINES[database.engine].label}</span>
            </button>
          </li>
        {/each}
        {#if tab.queryName !== null}
          <li class="mt-1 px-3 pb-1 text-xs opacity-50">Switching runs a copy. "{tab.queryName}" stays where it is.</li>
        {/if}
      </ul>
    </div>
    <div class="mx-1 h-4 w-px bg-base-content/15"></div>
    {#if tab.running && tab.database !== null}
      <div class="tooltip tooltip-bottom" data-tip="Cancel this query">
        <button class="group btn btn-ghost btn-xs hover:text-error" onclick={() => tab.controller?.abort()} data-testid="cancel-query">
          <span class="inline-flex size-4 items-center justify-center">
            <span class="loading loading-spinner loading-xs group-hover:hidden"></span>
            <i class="ph ph-stop hidden text-sm group-hover:inline"></i>
          </span>
          Run
        </button>
      </div>
    {:else}
      <div class="tooltip tooltip-bottom" data-tip="Run ({shortcutLabel('Mod', 'Enter')})">
        <button class="btn btn-ghost btn-xs" onclick={run} disabled={tab.running}>
          <span class="inline-flex size-4 items-center justify-center">
            {#if tab.running}
              <span class="loading loading-spinner loading-xs"></span>
            {:else}
              <i class="ph ph-play text-sm"></i>
            {/if}
          </span>
          Run
        </button>
      </div>
    {/if}
    <div class="tooltip tooltip-bottom" data-tip="Format ({shortcutLabel('Alt', 'Enter')})">
      <button class="btn btn-ghost btn-xs" onclick={formatEditor}><i class="ph ph-magic-wand text-sm"></i>Format</button>
    </div>
    <button class="btn btn-ghost btn-xs" popovertarget="tab-history-{tab.id}" style:anchor-name="--tab-history-{tab.id}" data-testid="tab-history">
      <i class="ph ph-clock-counter-clockwise text-sm"></i>History
    </button>
    <div
      bind:this={historyPanel}
      popover
      id="tab-history-{tab.id}"
      style:position-anchor="--tab-history-{tab.id}"
      class="dropdown mt-1 h-[min(28rem,60vh)] w-[min(32rem,80vw)] flex-col gap-2 rounded-box bg-base-200 p-2 shadow open:flex"
      data-testid="tab-history-panel"
    >
      <p class="px-1 text-xs opacity-60">Runs of {tab.queryName === null ? 'this tab' : `"${tab.queryName}"`}. Click one to put its SQL in the editor.</p>
      <HistoryList entries={runs} showSource={false} onpick={restoreFromHistory} onremove={(entry) => removeHistory({ ids: [entry.id] })} />
      <div class="flex shrink-0 justify-end">
        <button
          class="btn btn-ghost btn-xs"
          disabled={runs.length === 0}
          onclick={() => {
            historyPanel.hidePopover();
            clearingHistory = true;
          }}
          data-testid="tab-history-clear"
        >
          <i class="ph ph-trash text-sm"></i>Clear history for this query
        </button>
      </div>
    </div>
    {#if tab.running && tab.database !== null}
      <span class="px-1 text-xs tabular-nums opacity-60">{(Math.max(0, now - tab.startedAt) / 1000).toFixed(1)}s</span>
    {/if}
    {#if tab.dirty}
      <div class="tooltip tooltip-bottom" data-tip={tab.executedSql === '' ? "This SQL hasn't run yet." : 'The SQL changed since it last ran. Run it to update the result.'}>
        <span class="flex items-center gap-1 px-1 text-xs opacity-60" data-testid="query-dirty">
          <span class="size-1.5 rounded-full bg-base-content/70"></span>{tab.executedSql === '' ? 'Not run' : 'Edited'}
        </span>
      </div>
    {/if}
    <div class="tooltip tooltip-bottom tooltip-end ml-auto" data-tip="Keybindings in every query editor. Click to switch between Normal, Vim and Emacs.">
      <button
        class="btn btn-ghost btn-xs h-5 gap-1 px-1.5 text-[0.6875rem] font-normal {preferences.keymap !== 'normal' ? 'btn-active text-success' : ''}"
        onclick={() => {
          cycleKeymap();
          view.focus();
        }}
      >
        <i class="ph ph-keyboard text-xs"></i>{keymapLabels[preferences.keymap]}
      </button>
    </div>
  </div>
  {#if tab.error}
    <div class="flex shrink-0 items-center gap-2 border-y border-error/40 bg-error/20 px-2 py-1 text-xs text-error">
      <i class="ph ph-warning-circle shrink-0 text-base"></i>
      <pre bind:this={errorLine} bind:clientWidth={errorLineWidth} class="min-w-0 flex-1 truncate font-mono text-error select-text">{errorSummary}</pre>
      {#if errorClipped}
        <button class="btn btn-xs btn-outline btn-error shrink-0" onclick={() => (viewingError = true)} data-testid="query-error-more">
          <i class="ph ph-arrows-out-simple text-sm"></i>View full error
        </button>
      {/if}
      <ReportErrorButton source="Query tab" error={tab.error} class="btn btn-xs btn-ghost" />
    </div>
  {/if}
  <div bind:this={container} class="isolate min-h-0 flex-1"></div>
</div>

{#if clearingHistory}
  <ConfirmDialog
    title="Clear this query's history?"
    message={`This removes ${runs.length.toLocaleString()} ${runs.length === 1 ? 'run' : 'runs'} of ${tab.queryName === null ? 'this tab' : `"${tab.queryName}"`} from the history. This can't be undone.`}
    confirmLabel="Clear history"
    onconfirm={clearHistory}
    onclose={() => (clearingHistory = false)}
  />
{/if}

{#if viewingError && tab.error}
  <QueryErrorDialog source="Query tab" error={tab.error} onclose={() => (viewingError = false)} />
{/if}

{#if naming}
  <QueryNameDialog
    database={tab.database}
    name={lastName}
    onrun={(name) => void runNamed(name)}
    onclose={() => (naming = false)}
  />
{/if}
