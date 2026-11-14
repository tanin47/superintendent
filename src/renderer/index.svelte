<script module lang="ts">
  import { mount } from 'svelte';
  import './app.css';
  import Index from './index.svelte';

  // This file is the webpack entry, so it mounts itself via a self-import. Module-script code
  // runs before the component's template is initialized, so mounting is deferred until the
  // whole module has evaluated (deferred scripts run before DOMContentLoaded).
  document.addEventListener('DOMContentLoaded', () => {
    mount(Index, { target: document.getElementById('app')! });
  });
</script>

<script lang="ts">
  let name = $state('world');
</script>

<div class="p-8 flex flex-col gap-4">
  <h1 class="text-3xl font-bold text-primary">Hello {name}!</h1>
  <input class="input input-bordered" bind:value={name} />
  <button class="btn btn-primary w-fit" onclick={() => (name = 'world')}>Reset</button>
</div>
