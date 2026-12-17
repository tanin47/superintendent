How to develop
==============

1. Run `docker compose up -d --wait` to start Postgres, MySQL, SQL Server and ClickHouse with the dev and test databases.
2. Run `npm install`
3. Run `npm start` to start the app in the dev mode where the frontend is hot-reloaded. The backend isn't tho.
4. Run `npm run wdio` to run the app tests


Local databases
---------------

`docker-compose.yml` runs the databases on non-default ports, so they don't collide with other databases on your machine. The tests use these ports by default.

| Database | Host | Port | Dev database / user / password | Test database / user / password | Admin user / password |
|---|---|---|---|---|---|
| PostgreSQL 16 | `localhost` | 55432 | `super_dev` / `super_dev_user` / `dev` | `super_test` / `super_test_user` / `test` | `postgres` / `postgres` |
| MySQL 8.4 | `localhost` | 53306 | `super_dev` / `super_dev_user` / `dev` | `super_test` / `super_test_user` / `test` | `root` / `root` |
| SQL Server 2022 | `localhost` | 51433 | `super_dev` / `super_dev_user` / `dev` | `super_test` / `super_test_user` / `test` | `sa` / `Super_admin1` |
| ClickHouse 25.10 (HTTP) | `localhost` | 58123 | `super_dev` / `super_dev_user` / `dev` | `super_test` / `super_test_user` / `test` | `super_test_user` / `test` |

Connection URLs, which you can paste into the URL field of the Add database dialog:

PostgreSQL dev:

```
postgres://super_dev_user:dev@localhost:55432/super_dev?sslmode=disable
```

PostgreSQL test:

```
postgres://super_test_user:test@localhost:55432/super_test?sslmode=disable
```

MySQL dev:

```
mysql://super_dev_user:dev@localhost:53306/super_dev
```

MySQL test:

```
mysql://super_test_user:test@localhost:53306/super_test
```

SQL Server dev:

```
sqlserver://super_dev_user:dev@localhost:51433/super_dev
```

SQL Server test:

```
sqlserver://super_test_user:test@localhost:51433/super_test
```

ClickHouse dev:

```
http://super_dev_user:dev@localhost:58123/super_dev
```

ClickHouse test:

```
http://super_test_user:test@localhost:58123/super_test
```

The users and databases are created from `setup/postgres.sql`, `setup/mysql.sql` and `setup/clickhouse.sql` the first time the containers start. Then `setup/dev_data/*.sql` fills each dev database with the same sample data for manual testing: `customers` (200 rows), `products` (20), `orders` (5,000) and `column_types`, which has one column per common type of that database, including edge values and a row of NULLs. The test databases stay empty. SQL Server has no init scripts, so its health check runs `setup/sqlserver.sql` and `setup/dev_data/sqlserver.sql`, which are safe to run again. The SQL Server image is x64 only. On Apple Silicon, turn on "Use Rosetta for x86_64/amd64 emulation on Apple Silicon" in Docker Desktop → Settings → General, or SQL Server crashes on start. Run `docker compose down -v` to delete the containers and their data. The next `up` starts fresh.

To run the tests against databases on other ports, set `POSTGRES_PORT`, `MYSQL_PORT`, `SQLSERVER_PORT` or `CLICKHOUSE_PORT`. CI does this to use the standard ports. Set `SKIP_SQLSERVER=1` to skip the SQL Server tests. CI runs them only on Linux, since SQL Server doesn't run on the Mac runners and installing it on Windows is slow.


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

To try the sandboxed app locally without waiting for notarization, run `SIGN=1 NOTARIZE=0 npx electron-forge package --platform=mas --arch=arm64` and open `out/Superintendent-mas-arm64/Superintendent.app`.


How to build the Windows app
----------------------------

Build on Windows. DuckDB's native bindings come from `npm install` for the platform it runs on, so the app can't be cross-built from a Mac or Linux.

The arm64 app is cross-built on x64 Windows. Install its DuckDB bindings first with `npm install --no-save --force @duckdb/node-bindings-win32-arm64@<version>`, using the version of `@duckdb/node-bindings`, then use `--arch=arm64` below. Its installer is named `Superintendent-<version>-arm64-Setup.exe`. Only that installer is uploaded to the release: update.electronjs.org reads one `RELEASES` file per release, which belongs to x64, so the arm64 app doesn't auto-update and reminds users to download new versions instead, like the Linux packages.

The installer is signed with an SSL.com code signing certificate through [CodeSignTool](https://www.ssl.com/guide/esigner-codesigntool-command-guide/), called from `scripts/windows-sign.cjs`.

Unsigned build:

1. Run `npx electron-forge make --platform=win32 --arch=x64 --targets squirrel`.
2. The installer is at `out/make/squirrel.windows/x64/Superintendent-<version>-Setup.exe`, next to the `*-full.nupkg` and `RELEASES` files that auto-update reads.

Signed build:

1. Download CodeSignTool and unzip it.
2. Set `SIGN=1`, `CODESIGN_TOOL_DIR` (the unzipped folder), `SSL_COM_USERNAME`, `SSL_COM_PASSWORD` and `SSL_COM_TOTP_SECRET`.
3. Run the same `make` command. Check the signature with `Get-AuthenticodeSignature out/make/squirrel.windows/x64/*-Setup.exe`. Its status should be `Valid`.


How to build the Linux app
--------------------------

Build on Linux, for the same reason as Windows: x64 on an x64 machine and arm64 on an arm64 machine. The packages aren't signed.

1. Install the packaging tools: `sudo apt-get install -y rpm fakeroot dpkg` on Debian or Ubuntu.
2. Run `npx electron-forge make --platform=linux --arch=x64 --targets @electron-forge/maker-deb,@electron-forge/maker-rpm`, or `--arch=arm64`.
3. The packages are under `out/make/deb/` and `out/make/rpm/`, named like `superintendent_<version>_amd64.deb` and `superintendent-<version>-1.x86_64.rpm`.
4. Install one to try it: `sudo apt install ./out/make/deb/*/*.deb` on Debian or Ubuntu, or `sudo dnf install ./out/make/rpm/*/*.rpm` on Fedora.

The deb and rpm packages don't auto-update, so their users download new versions from the GitHub release.

The snap repackages the deb, so build the deb first. Then run `snapcraft` in the project folder; it reads `snap/snapcraft.yaml` and writes `superintendent_<version>_amd64.snap`. Install it to try it: `sudo snap install --classic --dangerous ./superintendent_*.snap`. The Snap Store updates the snap, so the app doesn't remind snap users about new versions.


How to release a new version
----------------------------

1. Bump the version in `package.json` and merge.
2. Create a release on GitHub with the tag `vX.Y.Z`.
3. The Release GitHub Action is triggered automatically. It builds the signed and notarized Mac DMGs and zips, the signed Windows installers for x64 and arm64, and the Linux deb and rpm packages for x64 and arm64, and uploads them all to the release. It also builds the snaps for x64 and arm64 and publishes them to the stable channel of the Snap Store.
4. Trigger the "Publish to TestFlight (Mac)" workflow on `vX.Y.Z`. It uses 100 + the workflow run number as the build number (`CFBundleVersion`), so each upload is higher than the last. Re-running a run that already uploaded reuses its build number, so start a new run instead.
