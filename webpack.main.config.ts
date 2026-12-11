import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { DefinePlugin, IgnorePlugin } from 'webpack';
import type { Compiler, Configuration } from 'webpack';

import { rules } from './webpack.rules';
import { sentryPlugins } from './webpack.sentry';

if (fs.existsSync(path.resolve(__dirname, '.env'))) process.loadEnvFile(path.resolve(__dirname, '.env'));

const duckdbScopeDir = path.resolve(__dirname, 'node_modules', '@duckdb');
const nativeDir = 'native_modules';

const installedDuckdbBindings = (): string[] =>
  fs.existsSync(duckdbScopeDir)
    ? fs.readdirSync(duckdbScopeDir).filter((name) => name.startsWith('node-bindings-'))
    : [];

// @duckdb/node-bindings requires its platform package's duckdb.node, which links
// libduckdb via @loader_path. Ship each installed platform package's binaries
// next to the bundle and rewrite the require to point at them.
class DuckdbNativePlugin {
  apply(compiler: Compiler): void {
    const { RawSource } = compiler.webpack.sources;
    compiler.hooks.thisCompilation.tap('DuckdbNativePlugin', (compilation) => {
      compilation.hooks.processAssets.tap(
        { name: 'DuckdbNativePlugin', stage: compiler.webpack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL },
        () => {
          for (const pkg of installedDuckdbBindings()) {
            const pkgDir = path.join(duckdbScopeDir, pkg);
            for (const file of fs.readdirSync(pkgDir)) {
              if (!/\.(node|dylib|so|dll)$/.test(file)) continue;
              compilation.emitAsset(
                `${nativeDir}/${pkg}/${file}`,
                new RawSource(fs.readFileSync(path.join(pkgDir, file))),
              );
            }
          }
        },
      );
    });
  }
}

const appScriptsSource = path.resolve(__dirname, 'native', 'appScripts.m');
const appScriptsBinary = path.resolve(__dirname, 'native', 'build', 'appScripts.dylib');

// The Mac App Store build runs the agent CLIs through a script in the Application Scripts folder, which only
// NSUserUnixTask can start outside the sandbox. This compiles the small addon that calls it, for both Mac archs.
// It isn't named .node because Forge's universal build looks for every .node file in node_modules and fails.
class AppScriptsNativePlugin {
  apply(compiler: Compiler): void {
    if (process.platform !== 'darwin') return;
    const { RawSource } = compiler.webpack.sources;
    const build = (): void => {
      if (fs.existsSync(appScriptsBinary) && fs.statSync(appScriptsBinary).mtimeMs >= fs.statSync(appScriptsSource).mtimeMs) return;
      fs.mkdirSync(path.dirname(appScriptsBinary), { recursive: true });
      const result = spawnSync('clang', [
        '-fobjc-arc', '-Wall', '-Werror', '-O2', '-bundle', '-undefined', 'dynamic_lookup',
        '-arch', 'arm64', '-arch', 'x86_64', '-mmacosx-version-min=12.0', '-framework', 'Foundation',
        appScriptsSource, '-o', appScriptsBinary,
      ], { encoding: 'utf8' });
      if (result.status !== 0) throw new Error(`Building ${appScriptsSource} failed: ${result.stderr || result.error}`);
    };
    compiler.hooks.beforeRun.tap('AppScriptsNativePlugin', build);
    compiler.hooks.watchRun.tap('AppScriptsNativePlugin', build);
    compiler.hooks.thisCompilation.tap('AppScriptsNativePlugin', (compilation) => {
      compilation.hooks.processAssets.tap(
        { name: 'AppScriptsNativePlugin', stage: compiler.webpack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL },
        () => compilation.emitAsset(`${nativeDir}/appScripts.dylib`, new RawSource(fs.readFileSync(appScriptsBinary))),
      );
    });
  }
}

export const mainConfig: Configuration = {
  entry: {
    index: './src/main/index.ts',
    database: './src/database/index.ts',
    sqliteWorker: './src/database/sqliteWorker.ts',
  },
  output: {
    filename: '[name].cjs',
  },
  module: { rules },
  resolve: {
    extensions: ['.js', '.ts', '.json'],
  },
  externals: [
    ({ request }, callback) => {
      if (request === 'pg-native') return callback(undefined, 'commonjs pg-native');
      const match = request?.match(/^@duckdb\/(node-bindings-[^/]+)\/(.+\.node)$/);
      if (match) return callback(undefined, `commonjs ./${nativeDir}/${match[1]}/${match[2]}`);
      callback();
    },
  ],
  plugins: [
    new DefinePlugin({
      APTABASE_APP_KEY: JSON.stringify(process.env.APTABASE_APP_KEY ?? ''),
      SENTRY_ENVIRONMENT: JSON.stringify(process.env.SENTRY_ENVIRONMENT ?? 'development'),
    }),
    new DuckdbNativePlugin(),
    new AppScriptsNativePlugin(),
    new IgnorePlugin({ resourceRegExp: /\.node$/, contextRegExp: /node_modules[\\/]@duckdb$/ }),
    ...sentryPlugins(),
  ],
};
