import type { ModuleOptions } from 'webpack';

export const rules: Required<ModuleOptions>['rules'] = [
  {
    // esbuild only strips types; run `npm run typecheck` (tsc) for type checking
    test: /\.tsx?$/,
    exclude: /(node_modules|\.webpack)/,
    loader: 'esbuild-loader',
    options: {
      target: 'es2022',
    },
  },
];
