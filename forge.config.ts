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
const appStore = process.env.APP_STORE === '1';
let targetPlatform = '';
let universal = false;

const isMainApp = (filePath: string) => filePath.endsWith('.app') && !filePath.includes('.app/');

const MAS_BUNDLE_ID = 'tanin.superintendent';
const DIRECT_BUNDLE_ID = 'tanin.superintendent.direct';

const version: string = JSON.parse(fs.readFileSync('package.json', 'utf8')).version;

const windowsSign = { hookModulePath: path.resolve('scripts/windows-sign.cjs') };

// The installers look for an executable named after package.json's name, but the packaged one is named after productName.
const linuxPackageOptions = {
  bin: 'Superintendent',
  icon: 'assets/icon.png',
  homepage: 'https://superintendent.app',
  categories: ['Development' as const, 'Office' as const],
};

const osxNotarize = process.env.APPLE_EMAIL
  ? { appleId: process.env.APPLE_EMAIL, appleIdPassword: process.env.APPLE_APP_SPECIFIC_PASSWORD ?? '', teamId: 'S6482XAL5E' }
  : { keychainProfile: 'superintendent-notary' };

type OsxSignOptions = NonNullable<ForgeConfig['packagerConfig']>['osxSign'];

// osxSign has to be in the static config: the fuses plugin doesn't see options set in prePackage and
// would ad-hoc sign the arm64 slice, which breaks universal builds.
const osxSign: OsxSignOptions = {
  identity: appStore
    ? '3rd Party Mac Developer Application: Tanin Na Nakorn (S6482XAL5E)'
    : 'Developer ID Application: Tanin Na Nakorn (S6482XAL5E)',
  preAutoEntitlements: appStore,
  ...(appStore && { provisioningProfile: 'assets/embedded.provisionprofile' }),
  optionsForFile: (filePath) => ({
    entitlements: targetPlatform === 'mas'
      ? (isMainApp(filePath) ? 'assets/entitlements.mas.plist' : 'assets/entitlements.mas.inherit.plist')
      : 'assets/entitlements.darwin.plist',
    hardenedRuntime: true,
  }),
};

const config: ForgeConfig = {
  packagerConfig: {
    appBundleId: DIRECT_BUNDLE_ID,
    buildVersion: process.env.BUILD_NUMBER,
    extendInfo: {
      ElectronTeamID: 'S6482XAL5E',
      ITSAppUsesNonExemptEncryption: false,
      CFBundleDocumentTypes: [
        {
          CFBundleTypeName: 'Superintendent Workspace',
          CFBundleTypeExtensions: ['super'],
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
    ...(sign && { osxSign, windowsSign }),
    osxUniversal: { x64ArchFiles: '**/.webpack/main/native_modules/{node-bindings-darwin-*/**,appScripts.dylib}' },
    ...(sign && !appStore && process.env.NOTARIZE !== '0' && { osxNotarize }),
  },
  rebuildConfig: {},
  hooks: {
    // The MAS build (sandboxed) and the direct build (not sandboxed) are different apps, so the bundle ID and
    // entitlements follow the target platform.
    prePackage: async (forgeConfig, platform, arch) => {
      targetPlatform = platform;
      universal = arch === 'universal';
      forgeConfig.packagerConfig.appBundleId = platform === 'mas' ? MAS_BUNDLE_ID : DIRECT_BUNDLE_ID;
    },
    packageAfterPrune: async (_forgeConfig, buildPath, _electronVersion, platform, arch) => {
      const bindingPlatform = platform === 'mas' ? 'darwin' : platform;
      const nativeDir = path.join(buildPath, '.webpack', 'main', 'native_modules');
      if (!fs.existsSync(nativeDir)) return;
      for (const name of fs.readdirSync(nativeDir)) {
        const kept = universal ? `node-bindings-${bindingPlatform}-` : `node-bindings-${bindingPlatform}-${arch}`;
        if (name.startsWith('node-bindings-') && !name.startsWith(kept)) {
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
    // Both builds produce a DMG with the same default name, so add the platform to tell them apart.
    postMake: async (_forgeConfig, makeResults) => {
      for (const result of makeResults) {
        const suffix = `-${result.arch}.dmg`;
        result.artifacts = result.artifacts.map((artifact) => {
          if (!artifact.endsWith(suffix)) return artifact;
          const renamed = `${artifact.slice(0, -suffix.length)}-${result.platform}${suffix}`;
          fs.renameSync(artifact, renamed);
          return renamed;
        });
      }
      return makeResults;
    },
  },
  makers: [
    // update.electronjs.org treats an installer without "arm" in its name as x64, so the arm64 one must have it.
    new MakerSquirrel((arch) => ({
      setupIcon: 'assets/icon.ico',
      iconUrl: 'https://raw.githubusercontent.com/tanin47/superintendent/main/assets/icon.ico',
      setupExe: arch === 'arm64' ? `Superintendent-${version}-arm64-Setup.exe` : `Superintendent-${version}-Setup.exe`,
      ...(sign && { windowsSign }),
    })),
    new MakerZIP({}, ['darwin']),
    // A per-arch volume name keeps the arm64 and x64 builds from racing over /Volumes/Superintendent.
    new MakerDMG((arch) => ({ format: 'ULFO', icon: 'assets/icon.icns', title: `Superintendent-${arch}` })),
    new MakerDeb({ options: linuxPackageOptions }),
    new MakerRpm({ options: linuxPackageOptions }),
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
