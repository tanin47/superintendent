/// <reference types="svelte" />

declare module '*.png' {
  const src: string;
  export default src;
}
import type { ElectronApi, VersionsApi } from '../preload';

declare global {
  interface Window {
    versions: VersionsApi;
    electron: ElectronApi;
  }
}

export {};
