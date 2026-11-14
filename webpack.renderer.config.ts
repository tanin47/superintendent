import type { Configuration } from 'webpack';

import { rules } from './webpack.rules';

export const rendererConfig: Configuration = {
  module: {
    rules: [
      {
        test: /\.svelte$/,
        use: {
          loader: 'svelte-loader',
          options: {
            compilerOptions: {
              dev: true,
            },
            emitCss: false,
          },
        },
      },
      {
        test: /\.svelte\.ts$/,
        use:  {
          loader: 'svelte-loader',
          options: {
            compilerOptions: {
              dev: true,
            },
            emitCss: false,
          },
        },
      },
      {
        test: /\.css$/,
        use: [
          'style-loader',
          'css-loader',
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
  mode: 'development',
  devtool: 'cheap-module-source-map',
};
