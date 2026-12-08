<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { reportError } from './errorReporting';
  import {
    addDatabase,
    DATABASE_HUES,
    databases,
    ENGINES,
    findDatabase,
    nextDatabaseHue,
    testConnection,
    toConnectionConfig,
    updateDatabase,
    type ConnectionConfig,
    type DatabaseEngine,
  } from './databaseStore.svelte';

  let { onclose, editing = null }: { onclose: () => void; editing?: string | null } = $props();

  const ENGINE_ORDER: DatabaseEngine[] = ['postgresql', 'sqlite', 'mysql', 'sqlserver', 'snowflake', 'clickhouse'];

  const POSTGRES_SSL_MODES = [
    { label: 'Disable', value: 'disable' },
    { label: 'Prefer', value: 'prefer' },
    { label: 'Require', value: 'require' },
    { label: 'Verify full', value: 'verify-full' },
  ];

  const initial = initialConfig();
  let engine = $state<DatabaseEngine | null>(initial ? initial.engine : null);
  let config = $state<ConnectionConfig>(initial ?? emptyConfig('postgresql'));
  let url = $state('');
  let urlError = $state<string | null>(null);
  let showPassword = $state(false);
  let testing = $state(false);
  let testMessage = $state<string | null>(null);
  let adding = $state(false);
  let errorMessage = $state<string | null>(null);

  let dialog: HTMLDialogElement;
  let nameInput = $state<HTMLInputElement>();
  let keyInput = $state<HTMLInputElement>();

  const engineInfo = $derived(engine === null ? null : ENGINES[engine]);
  const nameTaken = $derived(databases.some((database) => database.name === config.name.trim() && database.name !== editing));
  const missingRequired = $derived(
    config.engine === 'snowflake'
      ? config.account.trim() === '' || config.user.trim() === '' || config.database.trim() === '' ||
        (config.auth === 'keypair' ? config.privateKey === '' : config.token.trim() === '')
      : config.engine === 'sqlite'
        ? config.file.trim() === ''
        : config.host.trim() === '' || config.port.trim() === '',
  );
  const busy = $derived(testing || adding);
  const canAdd = $derived(!busy && config.name.trim() !== '' && !nameTaken && !missingRequired);

  onMount(() => dialog.showModal());

  function initialConfig(): ConnectionConfig | null {
    const db = editing === null ? undefined : findDatabase(editing);
    return db?.connection ? toConnectionConfig(db) : null;
  }

  function uniqueName(base: string): string {
    let name = base;
    for (let suffix = 2; databases.some((database) => database.name === name); suffix++) name = `${base}_${suffix}`;
    return name;
  }

  function emptyConfig(engine: DatabaseEngine): ConnectionConfig {
    return {
      engine,
      name: uniqueName(engine === 'postgresql' ? 'postgres' : engine),
      hue: nextDatabaseHue(),
      host: engine === 'snowflake' ? '' : 'localhost',
      port: String(ENGINES[engine].port ?? ''),
      database: engine === 'clickhouse' ? 'default' : '',
      user: engine === 'clickhouse' ? 'default' : '',
      password: '',
      ssl: engine === 'postgresql' ? 'prefer' : engine === 'clickhouse' || engine === 'sqlserver' ? 'on' : 'off',
      account: '',
      warehouse: '',
      schema: '',
      role: '',
      auth: 'token',
      token: '',
      privateKey: '',
      privateKeyFile: '',
      passphrase: '',
      file: '',
      bookmark: '',
    };
  }

  function chooseEngine(next: DatabaseEngine): void {
    engine = next;
    config = emptyConfig(next);
    url = '';
    urlError = null;
    testMessage = null;
    errorMessage = null;
    showPassword = false;
    void tick().then(() => nameInput?.select());
  }

  function back(): void {
    if (busy) return;
    engine = null;
  }

  function applyUrl(): void {
    urlError = null;
    if (url.trim() === '') return;
    let parsed: URL;
    try {
      parsed = new URL(url.trim());
    } catch {
      urlError = 'This doesn\'t look like a connection URL.';
      return;
    }
    config.host = parsed.hostname;
    config.database = decodeURIComponent(parsed.pathname.replace(/^\//, '')) || config.database;
    config.user = decodeURIComponent(parsed.username) || config.user;
    config.password = decodeURIComponent(parsed.password) || config.password;
    if (config.engine === 'clickhouse') {
      config.ssl = parsed.protocol === 'http:' ? 'off' : 'on';
      config.port = parsed.port || (config.ssl === 'on' ? '8443' : '8123');
    } else {
      config.port = parsed.port || String(ENGINES[config.engine].port);
    }
    const sslMode = parsed.searchParams.get('sslmode');
    if (config.engine === 'postgresql' && sslMode && POSTGRES_SSL_MODES.some((mode) => mode.value === sslMode)) config.ssl = sslMode;
    if (config.engine === 'mysql' && parsed.searchParams.has('ssl')) config.ssl = parsed.searchParams.get('ssl') === 'false' ? 'off' : 'on';
    if (config.engine === 'sqlserver' && parsed.searchParams.has('encrypt')) config.ssl = parsed.searchParams.get('encrypt') === 'false' ? 'off' : 'on';
  }

  function toggleHttps(event: Event): void {
    const on = (event.currentTarget as HTMLInputElement).checked;
    if (config.port === (on ? '8123' : '8443')) config.port = on ? '8443' : '8123';
    config.ssl = on ? 'on' : 'off';
  }

  async function chooseKey(event: Event): Promise<void> {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    config.privateKey = await file.text();
    config.privateKeyFile = file.name;
  }

  async function chooseFile(): Promise<void> {
    const chosen = await window.electron.chooseSqliteFile();
    if (chosen === null) return;
    config.file = chosen.file;
    config.bookmark = chosen.bookmark ?? '';
    if (editing === null && config.name === uniqueName('sqlite')) config.name = uniqueName(chosen.file.split(/[\\/]/).pop()!.replace(/\.[^.]*$/, '') || 'sqlite');
  }

  async function test(): Promise<void> {
    if (busy || missingRequired) return;
    testing = true;
    testMessage = null;
    errorMessage = null;
    try {
      testMessage = await testConnection($state.snapshot(config));
    } catch (error) {
      reportError('Failed to test the connection', error);
      errorMessage = error instanceof Error ? error.message : String(error);
    } finally {
      testing = false;
    }
  }

  async function add(): Promise<void> {
    if (!canAdd) return;
    adding = true;
    testMessage = null;
    errorMessage = null;
    try {
      const snapshot = { ...$state.snapshot(config), name: config.name.trim() };
      if (editing === null) {
        await addDatabase(snapshot);
      } else {
        await updateDatabase(editing, snapshot);
      }
      adding = false;
      close();
    } catch (error) {
      reportError('Failed to save the database', error);
      errorMessage = error instanceof Error ? error.message : String(error);
      adding = false;
    }
  }

  function close(): void {
    if (busy) return;
    dialog.close();
    onclose();
  }
</script>

{#snippet field(label: string, optional = false)}
  <span class="flex items-center gap-1 opacity-70">
    {label}
    {#if optional}<span class="opacity-60">(optional)</span>{/if}
  </span>
{/snippet}

{#snippet passwordInput(value: string, onchange: (value: string) => void, placeholder = '')}
  <div class="input input-sm flex w-full items-center gap-1 pr-1">
    <input
      class="min-w-0 flex-1"
      type={showPassword ? 'text' : 'password'}
      {value}
      {placeholder}
      oninput={(event) => onchange(event.currentTarget.value)}
      disabled={busy}
    />
    <button
      type="button"
      class="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded opacity-60 hover:opacity-100"
      title={showPassword ? 'Hide' : 'Show'}
      onclick={() => (showPassword = !showPassword)}
    >
      <i class="ph {showPassword ? 'ph-eye-slash' : 'ph-eye'} text-base"></i>
    </button>
  </div>
{/snippet}

<dialog
  bind:this={dialog}
  class="modal"
  oncancel={(event) => {
    event.preventDefault();
    close();
  }}
>
  {#if engine === null || engineInfo === null}
    <div class="modal-box flex max-w-lg flex-col gap-4">
      <h3 class="flex items-center gap-2 text-lg font-semibold">
        <i class="ph ph-plugs-connected text-xl"></i>
        Add database
      </h3>

      <div class="grid grid-cols-2 gap-2">
        {#each ENGINE_ORDER as option (option)}
          {@const supported = ENGINES[option].supported}
          <button
            class="flex items-start gap-3 rounded-box border border-base-content/10 bg-base-200 p-3 text-left {supported
              ? 'cursor-pointer hover:border-info hover:bg-base-300'
              : 'cursor-not-allowed opacity-50'}"
            disabled={!supported}
            onclick={() => chooseEngine(option)}
          >
            <i class="ph {ENGINES[option].icon} mt-0.5 text-2xl {supported ? 'text-info' : ''}"></i>
            <span class="flex min-w-0 flex-1 flex-col gap-0.5">
              <span class="flex items-center gap-2 text-sm font-semibold">
                {ENGINES[option].label}
                {#if !supported}
                  <span class="badge badge-xs badge-ghost font-normal">Coming soon</span>
                {/if}
              </span>
              <span class="text-xs opacity-60">{ENGINES[option].description}</span>
            </span>
          </button>
        {/each}
      </div>

      <div class="modal-action mt-0">
        <button class="btn btn-sm" onclick={close}>Cancel</button>
      </div>
    </div>
  {:else}
    <form
      class="modal-box flex max-w-lg flex-col gap-4"
      onsubmit={(event) => {
        event.preventDefault();
        void add();
      }}
    >
      <h3 class="flex items-center gap-2 text-lg font-semibold">
        {#if editing === null}
          <button
            type="button"
            class="flex size-7 cursor-pointer items-center justify-center rounded opacity-60 hover:bg-base-content/10 hover:opacity-100"
            title="Choose another database"
            onclick={back}
            disabled={busy}
          >
            <i class="ph ph-caret-left text-lg"></i>
          </button>
        {/if}
        <i class="ph {engineInfo.icon} text-xl text-info"></i>
        {editing === null ? 'Add' : 'Edit'} {engineInfo.label}
      </h3>

      <div class="grid grid-cols-[1fr_auto] gap-3 text-xs">
        <label class="flex flex-col gap-1">
          {@render field('Name')}
          <input bind:this={nameInput} class="input input-sm w-full" bind:value={config.name} disabled={busy} />
        </label>
        <div class="flex flex-col gap-1">
          {@render field('Color')}
          <div class="flex h-8 items-center gap-2">
            {#each DATABASE_HUES as hue (hue)}
              <button
                type="button"
                class="bg-source size-4 cursor-pointer rounded-full {config.hue === hue ? 'ring-2 ring-base-content ring-offset-2 ring-offset-base-100' : ''}"
                style:--source-hue={hue}
                title="Color"
                onclick={() => (config.hue = hue)}
              ></button>
            {/each}
          </div>
        </div>
        {#if nameTaken}
          <p class="col-span-2 -mt-2 text-error">A database named "{config.name.trim()}" already exists.</p>
        {/if}
      </div>

      <div class="flex flex-col gap-3 border-t border-base-content/10 pt-4 text-xs">
        {#if engineInfo.urlScheme !== null}
          <label class="flex flex-col gap-1">
            {@render field('Connection URL', true)}
            <input
              class="input input-sm w-full font-mono"
              placeholder="{engineInfo.urlScheme}://user:password@host:{engineInfo.port}/database"
              bind:value={url}
              onchange={applyUrl}
              onpaste={() => setTimeout(applyUrl)}
              disabled={busy}
            />
            {#if urlError}
              <span class="text-error">{urlError}</span>
            {:else}
              <span class="opacity-50">Pasting a URL fills in the fields below.</span>
            {/if}
          </label>
        {/if}

        {#if config.engine === 'snowflake'}
          <label class="flex flex-col gap-1">
            {@render field('Account')}
            <input class="input input-sm w-full font-mono" placeholder="myorg-myaccount" bind:value={config.account} disabled={busy} />
          </label>
          <div class="grid grid-cols-2 gap-3">
            <label class="flex flex-col gap-1">
              {@render field('User')}
              <input class="input input-sm w-full" bind:value={config.user} disabled={busy} />
            </label>
            <label class="flex flex-col gap-1">
              {@render field('Authentication')}
              <select class="select select-sm w-full" bind:value={config.auth} disabled={busy}>
                <option value="token">Access token</option>
                <option value="keypair">Key pair</option>
              </select>
            </label>
          </div>
          {#if config.auth === 'token'}
            <label class="flex flex-col gap-1">
              {@render field('Programmatic access token')}
              {@render passwordInput(config.token, (value) => (config.token = value))}
            </label>
          {:else}
            <div class="grid grid-cols-2 gap-3">
              <div class="flex flex-col gap-1">
                {@render field('Private key')}
                <button type="button" class="btn btn-sm justify-start font-normal" onclick={() => keyInput?.click()} disabled={busy}>
                  <i class="ph ph-key text-base"></i>
                  <span class="min-w-0 truncate">
                    {config.privateKeyFile === '' ? 'Choose file…' : config.privateKeyFile}
                  </span>
                </button>
                <input bind:this={keyInput} type="file" accept=".p8,.pem" hidden onchange={chooseKey} />
              </div>
              <label class="flex flex-col gap-1">
                {@render field('Passphrase', true)}
                {@render passwordInput(config.passphrase, (value) => (config.passphrase = value))}
              </label>
            </div>
          {/if}
          <div class="grid grid-cols-2 gap-3">
            <label class="flex flex-col gap-1">
              {@render field('Warehouse', true)}
              <input class="input input-sm w-full" placeholder="COMPUTE_WH" bind:value={config.warehouse} disabled={busy} />
            </label>
            <label class="flex flex-col gap-1">
              {@render field('Role', true)}
              <input class="input input-sm w-full" placeholder="ANALYST" bind:value={config.role} disabled={busy} />
            </label>
            <label class="flex flex-col gap-1">
              {@render field('Database')}
              <input class="input input-sm w-full" placeholder="ANALYTICS" bind:value={config.database} disabled={busy} />
            </label>
            <label class="flex flex-col gap-1">
              {@render field('Schema', true)}
              <input class="input input-sm w-full" placeholder="PUBLIC" bind:value={config.schema} disabled={busy} />
            </label>
          </div>
        {:else if config.engine === 'sqlite'}
          <div class="flex flex-col gap-1">
            {@render field('File')}
            <div class="flex gap-2">
              <input
                class="input input-sm min-w-0 flex-1 font-mono"
                placeholder="/path/to/database.sqlite"
                bind:value={config.file}
                oninput={() => (config.bookmark = '')}
                disabled={busy}
              />
              <button type="button" class="btn btn-sm" onclick={chooseFile} disabled={busy}>
                <i class="ph ph-folder-open text-base"></i>
                Choose…
              </button>
            </div>
          </div>
        {:else}
          <div class="grid grid-cols-[1fr_6rem] gap-3">
            <label class="flex flex-col gap-1">
              {@render field('Host')}
              <input class="input input-sm w-full font-mono" bind:value={config.host} disabled={busy} />
            </label>
            <label class="flex flex-col gap-1">
              {@render field('Port')}
              <input class="input input-sm w-full font-mono" inputmode="numeric" bind:value={config.port} disabled={busy} />
            </label>
          </div>
          <label class="flex flex-col gap-1">
            {@render field('Database', config.engine !== 'clickhouse')}
            <input class="input input-sm w-full" bind:value={config.database} disabled={busy} />
          </label>
          <div class="grid grid-cols-2 gap-3">
            <label class="flex flex-col gap-1">
              {@render field('User')}
              <input class="input input-sm w-full" bind:value={config.user} disabled={busy} />
            </label>
            <label class="flex flex-col gap-1">
              {@render field('Password')}
              {@render passwordInput(config.password, (value) => (config.password = value))}
            </label>
          </div>
          {#if config.engine === 'postgresql'}
            <label class="flex flex-col gap-1">
              {@render field('SSL')}
              <select class="select select-sm w-full" bind:value={config.ssl} disabled={busy}>
                {#each POSTGRES_SSL_MODES as mode (mode.value)}
                  <option value={mode.value}>{mode.label}</option>
                {/each}
              </select>
            </label>
          {:else if config.engine === 'mysql'}
            <label class="flex items-center gap-2">
              <input
                type="checkbox"
                class="checkbox checkbox-xs"
                checked={config.ssl === 'on'}
                onchange={(event) => (config.ssl = event.currentTarget.checked ? 'on' : 'off')}
                disabled={busy}
              />
              Use SSL
            </label>
          {:else if config.engine === 'sqlserver'}
            <label class="flex items-center gap-2">
              <input
                type="checkbox"
                class="checkbox checkbox-xs"
                checked={config.ssl === 'on'}
                onchange={(event) => (config.ssl = event.currentTarget.checked ? 'on' : 'off')}
                disabled={busy}
              />
              Encrypt connection
            </label>
          {:else}
            <label class="flex items-center gap-2">
              <input type="checkbox" class="checkbox checkbox-xs" checked={config.ssl === 'on'} onchange={toggleHttps} disabled={busy} />
              Use HTTPS
            </label>
          {/if}
        {/if}
      </div>

      {#if testMessage}
        <p class="flex items-center gap-2 text-sm">
          <i class="ph ph-check-circle text-base text-success"></i>
          {testMessage}
        </p>
      {/if}

      {#if errorMessage}
        <textarea
          class="textarea textarea-xs h-24 w-full resize-none overflow-auto whitespace-pre font-mono text-error"
          wrap="off"
          readonly
          value={errorMessage}
        ></textarea>
      {/if}

      <div class="modal-action mt-0 items-center">
        <button type="button" class="btn btn-ghost btn-sm mr-auto" onclick={test} disabled={busy || missingRequired}>
          {#if testing}
            <span class="loading loading-spinner loading-xs"></span>
          {:else}
            <i class="ph ph-plug text-base"></i>
          {/if}
          Test connection
        </button>
        <button type="button" class="btn btn-sm" onclick={close} disabled={busy}>Cancel</button>
        <button type="submit" class="btn btn-sm btn-info" disabled={!canAdd}>
          {#if adding}
            <span class="loading loading-spinner loading-xs"></span>
          {/if}
          {editing === null ? 'Add' : 'Save'}
        </button>
      </div>
    </form>
  {/if}
  <div class="modal-backdrop" onclick={close}></div>
</dialog>
