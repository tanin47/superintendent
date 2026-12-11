import type { Configuration } from 'webpack';

import { rules } from './webpack.rules';
import { sentryPlugins } from './webpack.sentry';

export const rendererConfig = (_env: unknown, args: Record<string, unknown>): Configuration => {
  const production = args.mode === 'production'
  return {
    module: {
      rules: [
        {
          test: /\.svelte$/,
          use: {
            loader: 'svelte-loader',
            options: {
              compilerOptions: {
                dev: !production,
              },
              emitCss: false,
              onwarn: (warning: { code: any; }, handler: any) => {
                const {code} = warning
                if (code.startsWith('a11y')) return
                if (code === 'css-unused-selector') return
                if (code === 'export_let_unused') return

                // Throw exception on warning. This is because unrecognized variable is also a warning.
                throw warning
              }
            },
          },
        },
        {
          test: /\.svelte\.ts$/,
          use:  {
            loader: 'svelte-loader',
            options: {
              compilerOptions: {
                dev: !production,
              },
              emitCss: false,
            },
          },
        },
        {
          test: /assets[\\/]phosphor[\\/].*\.css$/,
          use: [
            'style-loader',
            {
              loader: 'css-loader',
              // Only the woff2 font is bundled (inlined, see the woff2 rule below). The other
              // formats are fallbacks the browser never fetches, so leave their URLs untouched.
              options: { sourceMap: !production, url: { filter: (url: string) => url.endsWith('.woff2') } },
            },
          ],
        },
        {
          test: /\.png$/,
          type: 'asset/inline',
        },
        {
          test: /\.woff2$/,
          type: 'asset/inline',
        },
        {
          test: /\.css$/,
          exclude: /assets[\\/]phosphor[\\/]/,
          use: [
            'style-loader',
            { loader: 'css-loader', options: { sourceMap: !production } },
            {
              loader: 'postcss-loader',
              options: {
                postcssOptions: {
                  plugins: ['@tailwindcss/postcss'],
                },
              },
            },
          ],
        },
        {
          // @replit/codemirror-emacs registers its key bindings in calls marked /*@__PURE__*/,
          // which minification would drop. Strip the annotations so the bindings survive.
          test: /node_modules[\\/]@replit[\\/]codemirror-emacs[\\/].*\.js$/,
          loader: 'esbuild-loader',
          options: { target: 'es2022', ignoreAnnotations: true },
        },
        {
          test: /node_modules[\\/]svelte[\\/].*\.mjs$/,
          resolve: { fullySpecified: false },
        },
        ...rules,
      ],
    },
    resolve: {
      extensions: ['.mjs', '.js', '.ts', '.svelte', '.json'],
      mainFields: ['svelte', 'browser', '...'],
      conditionNames: ['svelte', 'browser', '...'],
    },
    devtool: production ? 'hidden-source-map' : 'cheap-module-source-map',
    plugins: production ? sentryPlugins() : [],
  }
};
