<script lang="ts">
  import type { Agent } from '../common/agent';
  import { EFFORT_LABELS, agents, claude, modelLabel, modelName, selectedModel } from './claudeStore.svelte';

  let { agent }: { agent: Agent } = $props();

  let open = $state(false);
  let root: HTMLDivElement;

  const settings = $derived(claude.settings[agent]);
  const modelsError = $derived(agents[agent].modelsError);
  const models = $derived(agents[agent].models ?? []);
  const selected = $derived(selectedModel(agent));
  const effortLevels = $derived(selected?.effortLevels ?? []);
  const effort = $derived(settings.effort !== null && effortLevels.includes(settings.effort) ? settings.effort : null);
  const fastMode = $derived(settings.fastMode && (selected?.supportsFastMode ?? false));
  const name = $derived(selected ? modelName(selected, models) : modelsError === null ? 'Loading…' : 'Default');

  $effect(() => {
    if (selected !== null && settings.effort !== null && !effortLevels.includes(settings.effort)) settings.effort = null;
  });

  function closeOnOutsideClick(event: MouseEvent): void {
    if (open && !root.contains(event.target as Node)) open = false;
  }
</script>

<svelte:window onmousedown={closeOnOutsideClick} onkeydown={(event) => event.key === 'Escape' && (open = false)} />

<div bind:this={root} class="relative flex min-w-0 shrink">
  <button
    class="btn btn-ghost btn-xs min-w-0 shrink gap-1 px-1.5 font-normal"
    class:btn-active={open}
    onclick={() => (open = !open)}
    data-testid="claude-model-button"
  >
    <span class="truncate">{name}</span>
    {#if effort !== null}
      <span class="shrink-0 opacity-60">· {EFFORT_LABELS[effort]?.short ?? effort}</span>
    {/if}
    {#if fastMode}
      <i class="ph ph-lightning shrink-0 text-xs text-warning" data-testid="claude-fast-mode-indicator"></i>
    {/if}
    <i class="ph ph-caret-up shrink-0 text-xs opacity-60"></i>
  </button>

  {#if open}
    <div
      class="absolute right-0 bottom-full z-30 mb-1 flex w-72 flex-col gap-2 rounded-box border border-base-content/10 bg-base-200 p-2 text-sm shadow-lg"
      data-testid="claude-model-menu"
    >
      <div class="px-1 text-xs font-medium opacity-50">Model</div>
      {#if modelsError !== null}
        <p class="px-1 text-xs text-error select-text">{modelsError}</p>
      {/if}
      <ul class="menu menu-sm max-h-64 w-full flex-nowrap overflow-x-hidden overflow-y-auto p-0">
        {#each models as model (model.value)}
          <li class="min-w-0">
            <button
              class="flex w-full min-w-0 items-start gap-2"
              class:menu-active={model.value === selected?.value}
              onclick={() => (settings.model = model.value)}
              data-testid="claude-model-option" data-value={model.value}
            >
              <i class="ph ph-check mt-0.5 text-sm" class:invisible={model.value !== selected?.value}></i>
              <span class="flex min-w-0 flex-1 flex-col">
                <span class="truncate">{modelLabel(model, models)}</span>
                {#if model.description}
                  <span class="truncate text-xs opacity-50">{model.description}</span>
                {/if}
              </span>
            </button>
          </li>
        {/each}
      </ul>

      {#if effortLevels.length > 0}
        <div class="border-t border-base-content/10 pt-2">
          <div class="px-1 pb-1 text-xs font-medium opacity-50">Effort</div>
          <div class="flex w-full gap-0.5 rounded-field bg-base-300 p-0.5">
            <button class="btn btn-ghost btn-xs flex-1 px-0 font-normal opacity-60" class:effort-active={effort === null} onclick={() => (settings.effort = null)} data-testid="claude-effort-option" data-value="default">
              Default
            </button>
            {#each effortLevels as level (level)}
              <button
                class="btn btn-ghost btn-xs flex-1 px-0 font-normal opacity-60"
                class:effort-active={effort === level}
                onclick={() => (settings.effort = level)}
                data-testid="claude-effort-option"
                data-value={level}
              >
                {EFFORT_LABELS[level]?.short ?? level}
              </button>
            {/each}
          </div>
        </div>
      {/if}

      {#if selected?.supportsFastMode}
        <label class="flex items-center gap-2 border-t border-base-content/10 px-1 pt-2">
          <i class="ph ph-lightning text-sm" class:text-warning={settings.fastMode}></i>
          <span class="flex-1">Fast mode</span>
          <input type="checkbox" class="toggle toggle-xs toggle-warning" bind:checked={settings.fastMode} data-testid="claude-fast-mode" />
        </label>
      {/if}
    </div>
  {/if}
</div>

<style>
  .effort-active {
    background-color: var(--color-base-100);
    opacity: 1;
  }
</style>
