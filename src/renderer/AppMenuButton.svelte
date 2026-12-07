<script lang="ts">
  import logo from './assets/logo.png';

  let { showName = false }: { showName?: boolean } = $props();

  function openMenu(event: MouseEvent): void {
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
    window.electron.showAppMenu(Math.round(rect.left), Math.round(rect.bottom));
  }
</script>

<button class="btn btn-ghost btn-xs -ml-1 min-w-0 shrink justify-start gap-1.5 px-1" onclick={openMenu} data-testid="app-menu">
  <img src={logo} alt="" class="size-5 shrink-0" draggable="false" />
  {#if showName}
    <span class="truncate text-xs font-semibold opacity-70">Superintendent</span>
  {/if}
</button>
