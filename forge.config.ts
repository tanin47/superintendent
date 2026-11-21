import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ForgeConfig } from '@electron-forge/shared-types';
import { MakerSquirrel } from '@electron-forge/maker-squirrel';
import { MakerZIP } from '@electron-forge/maker-zip';
import { MakerDMG } from '@electron-forge/maker-dmg';
import { MakerDeb } from '@electron-forge/maker-deb';
import { MakerRpm } from '@electron-forge/maker-rpm';
import { AutoUnpackNativesPlugin } from '@electron-forge/plugin-auto-unpack-natives';
import { WebpackPlugin } from '@electron-forge/plugin-webpack';
import { FusesPlugin } from '@electron-forge/plugin-fuses';
import { FuseV1Options, FuseVersion } from '@electron/fuses';

import { mainConfig } from './webpack.main.config';
import { rendererConfig } from './webpack.renderer.config';
import { preloadConfig } from './webpack.preload.config';

const sign = process.env.SIGN === '1';

const isMainApp = (filePath: string) => filePath.endsWith('.app') && !filePath.includes('.app/');

const config: ForgeConfig = {
  packagerConfig: {
    appBundleId: 'tanin.superintendent',
    extendInfo: {
      ElectronTeamID: 'S6482XAL5E',
      CFBundleDocumentTypes: [
        {
          CFBundleTypeName: 'Superintendent Workspace',
          CFBundleTypeExtensions: ['superdb'],
          CFBundleTypeIconFile: 'electron.icns',
          CFBundleTypeRole: 'Editor',
          LSHandlerRank: 'Owner',
        },
        {
          CFBundleTypeName: 'Data File',
          LSItemContentTypes: ['public.data'],
          CFBundleTypeRole: 'Viewer',
          LSHandlerRank: 'Alternate',
        },
      ],
    },
    icon: 'assets/icon',
    asar: {
      unpack: '**/.webpack/main/native_modules/**',
    },
    ...(sign && {
      osxSign: {
        identity: 'Developer ID Application: Tanin Na Nakorn (S6482XAL5E)',
        preAutoEntitlements: false,
        optionsForFile: (filePath) => ({
          entitlements: isMainApp(filePath) ? 'assets/entitlements.mac.plist' : 'assets/entitlements.mac.inherit.plist',
          hardenedRuntime: true,
        }),
      },
      ...(process.env.NOTARIZE !== '0' && { osxNotarize: { keychainProfile: 'superintendent-notary' } }),
    }),
  },
  rebuildConfig: {},
  hooks: {
    packageAfterPrune: async (_forgeConfig, buildPath, _electronVersion, platform, arch) => {
      const bindingPlatform = platform === 'mas' ? 'darwin' : platform;
      const nativeDir = path.join(buildPath, '.webpack', 'main', 'native_modules');
      if (!fs.existsSync(nativeDir)) return;
      for (const name of fs.readdirSync(nativeDir)) {
        if (name.startsWith('node-bindings-') && !name.startsWith(`node-bindings-${bindingPlatform}-${arch}`)) {
          fs.rmSync(path.join(nativeDir, name), { recursive: true, force: true });
        }
      }
    },
    // Packaging edits Info.plist after the fuses plugin ad-hoc signs the app, which invalidates
    // the signature. Re-sign ad-hoc unless osxSign does real signing.
    postPackage: async (forgeConfig, { platform, outputPaths }) => {
      if ((platform !== 'darwin' && platform !== 'mas') || forgeConfig.packagerConfig.osxSign) return;
      for (const outputPath of outputPaths) {
        for (const name of fs.readdirSync(outputPath).filter((name) => name.endsWith('.app'))) {
          const result = spawnSync('codesign', ['--sign', '-', '--force', '--deep', path.join(outputPath, name)]);
          if (result.status !== 0) throw new Error(`Ad-hoc signing ${name} failed: ${result.stderr}`);
        }
      }
    },
  },
  makers: [
    new MakerSquirrel({}),
    new MakerZIP({}, ['darwin']),
    new MakerDMG({ format: 'ULFO', icon: 'assets/icon.icns' }),
    new MakerDeb({}),
    new MakerRpm({}),
  ],
  plugins: [
    new AutoUnpackNativesPlugin({}),
    new WebpackPlugin({
      mainConfig,
      renderer: {
        config: rendererConfig,
        entryPoints: [
          {
            name: 'main_window',
            html: './src/renderer/index.html',
            js: './src/renderer/index.svelte',
            preload: {
              js: './src/preload.ts',
              config: preloadConfig,
            },
          },
        ],
      },
    }),
    // Fuses are used to enable/disable various Electron functionality
    // at package time, before code signing the application
    new FusesPlugin({
      version: FuseVersion.V1,
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableCookieEncryption]: true,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
    }),
  ],
};

export default config;
