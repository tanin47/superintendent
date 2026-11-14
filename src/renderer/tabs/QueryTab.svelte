<script lang="ts">
  import { onMount } from 'svelte';
  import { basicSetup } from 'codemirror';
  import { EditorView } from '@codemirror/view';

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

  onMount(() => {
    const view = new EditorView({ parent: container, extensions: [basicSetup, theme] });
    return () => view.destroy();
  });
</script>

<div class="flex h-full w-full flex-col">
  <div class="flex shrink-0 items-center gap-1 border-b border-base-300 px-2 py-1">
    <button class="btn btn-ghost btn-xs"><i class="ph ph-play text-sm"></i>Run</button>
    <button class="btn btn-ghost btn-xs"><i class="ph ph-magic-wand text-sm"></i>Format</button>
  </div>
  <div bind:this={container} class="min-h-0 flex-1"></div>
</div>
