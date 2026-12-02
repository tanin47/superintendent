import {app, autoUpdater, BrowserWindow, dialog, type MessageBoxOptions} from 'electron';

const FEED_REPOSITORY = 'tanin47/superintendent';
const STARTUP_DELAY = 10 * 1000;
const CHECK_INTERVAL = 4 * 60 * 60 * 1000;

type UpdateState = 'idle' | 'checking' | 'downloading' | 'downloaded';

let state: UpdateState = 'idle';
let manualCheck = false;
let downloadedVersion = '';
let beforeRestart: () => void = () => undefined;

// The Mac App Store updates its build itself, and Linux packages can't update themselves.
export function updatesSupported(): boolean {
  return (process.platform === 'darwin' || process.platform === 'win32') && !process.mas && app.isPackaged && !app.commandLine.hasSwitch('e2e-machine-file');
}

function showMessage(options: MessageBoxOptions): Promise<Electron.MessageBoxReturnValue> {
  const window = BrowserWindow.getFocusedWindow();
  return window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options);
}

async function promptRestart(): Promise<void> {
  const {response} = await showMessage({
    type: 'info',
    message: `Superintendent ${downloadedVersion} is ready to install`,
    detail: 'Restart now to update, or the update installs the next time Superintendent starts.',
    buttons: ['Restart', 'Later'],
    defaultId: 0,
    cancelId: 1,
  });
  if (response !== 0) return;
  beforeRestart();
  autoUpdater.quitAndInstall();
}

function checkForUpdates(manual: boolean): void {
  if (manual) manualCheck = true;
  if (state !== 'idle') return;
  state = 'checking';
  autoUpdater.checkForUpdates();
}

export function checkForUpdatesFromMenu(): void {
  if (state === 'downloaded') {
    void promptRestart();
  } else if (state === 'downloading') {
    void showMessage({type: 'info', message: 'An update is downloading', detail: 'You\'ll be asked to restart when it\'s ready.'});
  } else {
    checkForUpdates(true);
  }
}

export function initializeUpdater(options: {beforeRestart: () => void}): void {
  if (!updatesSupported()) return;
  beforeRestart = options.beforeRestart;

  try {
    autoUpdater.setFeedURL({url: `https://update.electronjs.org/${FEED_REPOSITORY}/${process.platform}-${process.arch}/${app.getVersion()}`});
  } catch (error) {
    console.error('Failed to set up updates', error);
    return;
  }

  autoUpdater.on('update-available', () => {
    state = 'downloading';
    if (!manualCheck) return;
    manualCheck = false;
    void showMessage({type: 'info', message: 'An update is available', detail: 'It\'s downloading now. You\'ll be asked to restart when it\'s ready.'});
  });
  autoUpdater.on('update-not-available', () => {
    state = 'idle';
    if (!manualCheck) return;
    manualCheck = false;
    void showMessage({type: 'info', message: 'Superintendent is up to date', detail: `Version ${app.getVersion()} is the latest version.`});
  });
  autoUpdater.on('update-downloaded', (_event, _releaseNotes, releaseName) => {
    state = 'downloaded';
    manualCheck = false;
    downloadedVersion = releaseName.replace(/^v/, '');
    void promptRestart();
  });
  autoUpdater.on('error', (error) => {
    console.error('Failed to update', error);
    const reported = manualCheck;
    if (state !== 'downloaded') state = 'idle';
    manualCheck = false;
    if (reported) void showMessage({type: 'warning', message: 'Couldn\'t check for updates', detail: error.message});
  });

  // Squirrel.Windows starts the app with this flag right after installing it, while Update.exe still holds a lock
  // that makes an update check fail.
  if (!process.argv.includes('--squirrel-firstrun')) setTimeout(() => checkForUpdates(false), STARTUP_DELAY);
  setInterval(() => checkForUpdates(false), CHECK_INTERVAL);
}
