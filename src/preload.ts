import { contextBridge, ipcRenderer } from 'electron';

const versions = {
  node: (): string => process.versions.node,
  chrome: (): string => process.versions.chrome,
  electron: (): string => process.versions.electron,
  ping: (): Promise<string> => ipcRenderer.invoke('ping'),
  // we can also expose variables, not just functions
};

const electron = {
  getPreloadPath: (): string => ipcRenderer.sendSync('get-preload-path'),
};

contextBridge.exposeInMainWorld('versions', versions);
contextBridge.exposeInMainWorld('electron', electron);

export type VersionsApi = typeof versions;
export type ElectronApi = typeof electron;
