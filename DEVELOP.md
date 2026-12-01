How to develop
==============

1. Run `./setup/setup_db.sh` to set up the dev and test database. 
  - Modify the command to use the right user with `-U` if needed. 
2. Run `npm install`
3. Run `npm start` to start the app in the dev mode where the frontend is hot-reloaded. The backend isn't tho.
4. Run `npm run wdio` to run the app tests


How to build the Mac app
------------------------

The app is signed with the Developer ID certificate of Tanin Na Nakorn (S6482XAL5E) and notarized by Apple.

One-time setup:

1. Install the `Developer ID Application: Tanin Na Nakorn (S6482XAL5E)` certificate in the keychain.
2. Create an app-specific password at https://appleid.apple.com (Sign-In and Security → App-Specific Passwords).
3. Store the notarization credentials in the keychain:
   ```
   xcrun notarytool store-credentials superintendent-notary --apple-id <apple-id-email> --team-id S6482XAL5E --password <app-specific-password>
   ```

Build:

There are two editions with different bundle IDs:

| Edition | Command | Bundle ID | Sandbox | AI agent | MCP server |
|---|---|---|---|---|---|
| Mac App Store (`mas`) | `npm run make:mas` | `tanin.superintendent` | Yes | No (the right panel links to the direct version) | Yes |
| Direct (`darwin`) | `npm run make:darwin` | `tanin.superintendent.direct` | No | Yes | Yes |

1. Run `npm run make:mac` to build both, or one of the commands above. Each builds, signs, and notarizes the Apple Silicon and Intel apps.
2. The DMGs are at `out/make/dmg/<arch>/Superintendent-<version>-<platform>-<arch>.dmg`, where `<platform>` is `mas` or `darwin` and `<arch>` is `arm64` or `x64`.
3. Check the notarization with `spctl -a -vvv -t exec out/Superintendent-<platform>-arm64/Superintendent.app`. It should say `source=Notarized Developer ID`.

`npm run package` (used by the tests) doesn't sign, notarize, or sandbox the app.

To see the MAS UI (no AI agent) without building it, run `FAKE_MAS=1 npm start`. It doesn't sandbox the app.

To try the sandboxed app locally without waiting for notarization, run `SIGN=1 NOTARIZE=0 npx electron-forge package --platform=mas --arch=arm64` and open `out/Superintendent-mas-arm64/Superintendent.app`.


How to release a new version
----------------------------

1. Bump the version in `package.json` and merge.
2. Create a release on GitHub with the tag `vX.Y.Z`.
3. The Release GitHub Action is triggered automatically.
4. Trigger the "Publish to TestFlight (Mac)" workflow on `vX.Y.Z`. It uses 100 + the workflow run number as the build number (`CFBundleVersion`), so each upload is higher than the last. Re-running a run that already uploaded reuses its build number, so start a new run instead.
