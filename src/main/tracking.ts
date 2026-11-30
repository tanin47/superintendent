import {initialize, trackEvent} from '@aptabase/electron/main';

declare const APTABASE_APP_KEY: string;

export type TrackingProps = Record<string, string | number | boolean>;

const enabled = APTABASE_APP_KEY !== '';

export function initializeTracking(): void {
  if (!enabled) return;
  initialize(APTABASE_APP_KEY).catch((error) => console.error('Failed to initialize tracking', error));
}

export function track(eventName: string, props?: TrackingProps): void {
  if (!enabled) return;
  trackEvent(eventName, props).catch((error) => console.error('Failed to track an event', error));
}
