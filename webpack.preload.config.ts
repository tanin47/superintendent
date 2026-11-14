import type { Compiler, Configuration } from 'webpack';

import { rules } from './webpack.rules';

// The dev server injects its HMR client (which imports `events`) into the
// preload bundle. Forge marks `events` as an external for sandboxed preloads,
// so it is emitted as `require("events")`, which the sandboxed preload's
// `require` can't load. Rewrite the request to `events/` before the externals
// check runs, so webpack bundles the npm `events` package instead.
class BundleEventsPlugin {
  apply(compiler: Compiler): void {
    compiler.hooks.normalModuleFactory.tap('BundleEventsPlugin', (nmf) => {
      nmf.hooks.factorize.tap({ name: 'BundleEventsPlugin', stage: -100 }, (data) => {
        if (data.request !== 'events') return undefined;
        data.request = 'events/';
        for (const dep of data.dependencies) {
          const d = dep as { request?: string };
          if (d.request === 'events') d.request = 'events/';
        }
        return undefined;
      });
    });
  }
}

export const preloadConfig: Configuration = {
  module: { rules },
  resolve: {
    extensions: ['.js', '.ts', '.json'],
  },
  plugins: [new BundleEventsPlugin()],
};
