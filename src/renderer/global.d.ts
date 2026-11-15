/// <reference types="svelte" />
import type { ElectronApi, VersionsApi } from '../preload';

declare global {
  interface Window {
    versions: VersionsApi;
    electron: ElectronApi;
  }
}

export {};
