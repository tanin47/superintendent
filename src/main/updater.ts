import {app, autoUpdater, BrowserWindow, dialog, net, shell, type MessageBoxOptions} from 'electron';
import {reportError} from './errorReporting';
import {loadUpdateReminder, saveUpdateReminder} from './machineStore';

const FEED_REPOSITORY = 'tanin47/superintendent';
const STARTUP_DELAY = 10 * 1000;
const CHECK_INTERVAL = 4 * 60 * 60 * 1000;
const RELEASES_URL = `https://github.com/${FEED_REPOSITORY}/releases/latest`;
const LATEST_RELEASE_API_URL = `https://api.github.com/repos/${FEED_REPOSITORY}/releases/latest`;
const REMINDER_INTERVAL = 14 * 24 * 60 * 60 * 1000;

type UpdateState = 'idle' | 'checking' | 'downloading' | 'downloaded';

let state: UpdateState = 'idle';
let manualCheck = false;
let downloadedVersion = '';
let beforeRestart: () => void = () => undefined;

// update.electronjs.org reads a single RELEASES file per GitHub release, which belongs to the x64 Windows build,
// so the arm64 Windows build can't update itself.
const isWindowsArm = process.platform === 'win32' && process.arch === 'arm64';

// The Mac App Store and the Snap Store update the app themselves, and deb and rpm packages can't update themselves.
export function updatesSupported(): boolean {
  return (process.platform === 'darwin' || (process.platform === 'win32' && !isWindowsArm)) && !process.mas && app.isPackaged && !app.commandLine.hasSwitch('e2e-machine-file');
}

export function updateRemindersSupported(): boolean {
  return ((process.platform === 'linux' && !process.env.SNAP) || isWindowsArm) && app.isPackaged && !app.commandLine.hasSwitch('e2e-machine-file');
}

function openReleases(): void {
  void shell.openExternal(RELEASES_URL);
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

function parseVersion(version: string): number[] {
  return version.replace(/^v/, '').split(/[.-]/).slice(0, 3).map((part) => Number.parseInt(part, 10) || 0);
}

function isNewerVersion(latest: string, current: string): boolean {
  const a = parseVersion(latest);
  const b = parseVersion(current);
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return false;
}

async function fetchLatestVersion(): Promise<string> {
  const response = await net.fetch(LATEST_RELEASE_API_URL, {headers: {Accept: 'application/vnd.github+json'}});
  if (!response.ok) throw new Error(`GitHub responded with ${response.status}`);
  const {tag_name: tag} = await response.json() as {tag_name?: unknown};
  if (typeof tag !== 'string') throw new Error('The latest release has no tag');
  return tag.replace(/^v/, '');
}

async function promptDownload(version: string): Promise<void> {
  const {response} = await showMessage({
    type: 'info',
    message: `Superintendent ${version} is available`,
    detail: `You're on version ${app.getVersion()}. Superintendent can't update itself on ${isWindowsArm ? 'Windows on Arm' : 'Linux'}, so please download and install the new package.`,
    buttons: ['Download', 'Later'],
    defaultId: 0,
    cancelId: 1,
  });
  if (response === 0) openReleases();
}

async function remindToUpdate(): Promise<void> {
  const latest = await fetchLatestVersion();
  if (!isNewerVersion(latest, app.getVersion())) return;
  const reminder = await loadUpdateReminder();
  const now = Date.now();
  if (reminder?.version === latest && now - reminder.at < REMINDER_INTERVAL) return;
  await saveUpdateReminder({version: latest, at: now});
  await promptDownload(latest);
}

async function checkForUpdatesManually(): Promise<void> {
  let latest: string;
  try {
    latest = await fetchLatestVersion();
  } catch (error) {
    reportError('Failed to check for updates', error);
    await showMessage({type: 'warning', message: 'Couldn\'t check for updates', detail: (error as Error).message});
    return;
  }
  if (isNewerVersion(latest, app.getVersion())) {
    await saveUpdateReminder({version: latest, at: Date.now()});
    await promptDownload(latest);
  } else {
    await showMessage({type: 'info', message: 'Superintendent is up to date', detail: `Version ${app.getVersion()} is the latest version.`});
  }
}

function initializeUpdateReminders(): void {
  const remind = () => void remindToUpdate().catch((error) => reportError('Failed to check for updates', error));
  setTimeout(remind, STARTUP_DELAY);
  setInterval(remind, CHECK_INTERVAL);
}

export function checkForUpdatesFromMenu(): void {
  if (updateRemindersSupported()) {
    void checkForUpdatesManually();
  } else if (state === 'downloaded') {
    void promptRestart();
  } else if (state === 'downloading') {
    void showMessage({type: 'info', message: 'An update is downloading', detail: 'You\'ll be asked to restart when it\'s ready.'});
  } else {
    checkForUpdates(true);
  }
}

const OFFLINE_ERROR_CODES = new Set(['-1001', '-1003', '-1004', '-1005', '-1009', '-1018', '-1020']);

function isOfflineError(error: Error & {code?: unknown; domain?: unknown}): boolean {
  return error.domain === 'NSURLErrorDomain' && OFFLINE_ERROR_CODES.has(String(error.code));
}

function updateErrorTags(error: Error & {code?: unknown; domain?: unknown}): Record<string, string> {
  const tags: Record<string, string> = {};
  if (error.code !== undefined) tags.code = String(error.code);
  if (error.domain !== undefined) tags.domain = String(error.domain);
  return tags;
}

export function initializeUpdater(options: {beforeRestart: () => void}): void {
  if (updateRemindersSupported()) initializeUpdateReminders();
  if (!updatesSupported()) return;
  beforeRestart = options.beforeRestart;

  try {
    autoUpdater.setFeedURL({url: `https://update.electronjs.org/${FEED_REPOSITORY}/${process.platform}-${process.arch}/${app.getVersion()}`});
  } catch (error) {
    reportError('Failed to set up updates', error);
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
    if (isOfflineError(error)) console.error('Failed to update', error);
    else reportError('Failed to update', error, updateErrorTags(error));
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
