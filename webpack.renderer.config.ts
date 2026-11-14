import type { Configuration } from 'webpack';

import { rules } from './webpack.rules';

export const rendererConfig: Configuration = {
  module: { rules },
  resolve: {
    extensions: ['.js', '.ts', '.json'],
  },
  mode: 'development',
  devtool: 'cheap-module-source-map',
};
