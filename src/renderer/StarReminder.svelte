<script lang="ts">
  import { reportError } from './errorReporting';
  import { track } from './tracking';

  const REPOSITORY_URL = 'https://github.com/tanin47/superintendent';

  let visible = $state(false);

  window.electron.checkStarReminder()
    .then((show) => (visible = show))
    .catch((error) => reportError('Failed to check the star reminder', error));
  $effect(() => window.electron.onStarReminderDismissed(() => (visible = false)));

  function dismiss(starred: boolean): void {
    visible = false;
    track('star_reminder', { starred });
    window.electron.dismissStarReminder().catch((error) => reportError('Failed to dismiss the star reminder', error));
  }
</script>

{#if visible}
  <div class="fixed bottom-10 left-2 z-40 w-96 rounded-box border border-base-content/10 bg-base-100 p-3 text-sm shadow-lg" data-testid="star-reminder">
    <div class="flex items-start gap-2">
      <i class="ph ph-star mt-0.5 text-base text-yellow-400"></i>
      <div class="flex-1">
        <p class="font-medium">Support us by starring our GitHub repo</p>
        <p class="mt-1 opacity-70">If Superintendent has been useful to you, we'd appreciate a GitHub star.</p>
        <a class="btn btn-soft btn-sm mt-2 whitespace-nowrap" href={REPOSITORY_URL} target="_blank" onclick={() => dismiss(true)} data-testid="star-reminder-star">
          Click to go to the GitHub repo
        </a>
      </div>
      <button class="btn btn-ghost btn-xs btn-square -mt-1 -mr-1 opacity-60 hover:opacity-100" onclick={() => dismiss(false)} data-testid="star-reminder-dismiss">
        <i class="ph ph-x text-sm"></i>
      </button>
    </div>
  </div>
{/if}
