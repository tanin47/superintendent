import { sentryWebpackPlugin } from '@sentry/webpack-plugin';
import type { WebpackPluginInstance } from 'webpack';

export const sentryPlugins = (): WebpackPluginInstance[] => {
  if (!process.env.SENTRY_AUTH_TOKEN) return [];
  return [
    sentryWebpackPlugin({
      url: 'https://g.superintendent.app',
      authToken: process.env.SENTRY_AUTH_TOKEN,
      org: process.env.SENTRY_ORG,
      project: process.env.SENTRY_PROJECT,
      telemetry: false,
      release: { inject: false, create: false, finalize: false },
    }),
  ];
};
