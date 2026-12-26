# Developing Memento

How to build Memento from source and how a release is made. For what Memento is, see the [README](../README.md).

## Build from source

You need Windows or a Mac with Apple silicon, Node 24 and pnpm 12. Run these from the repo root, in PowerShell on Windows or Terminal on a Mac: the commands are the same. Each platform builds its own app; nothing is cross-built.

| Command | What it does |
|---|---|
| `pnpm install` | Installs the dependencies. |
| `pnpm dev` | Builds the back end, then runs the app with hot reload. Development builds use `<repo>\.dev-data`, never your real data. |
| `pnpm test` | Runs the unit and integration tests. They never call the real `claude`. |
| `pnpm lint` / `pnpm typecheck` | Biome and TypeScript checks. |
| `pnpm build` | Builds the back end and the app. |
| `pnpm --filter @kepler/desktop test:e2e` | Playwright tests of the built app (run `pnpm build` first). |
| `pnpm dist` | On Windows: builds the Windows installer into `apps/desktop/release/`. |
| `pnpm dist:mac` | On a Mac: builds `Memento-<version>-mac-arm64.dmg` and `.zip` into `apps/desktop/release/`, signed ad hoc. |

On a Mac you also need Apple's command line tools (`xcode-select --install`) with the macOS 26 SDK or later; the Xcode app isn't needed. `pnpm dev` and `pnpm build` use them to build the glass behind the windows from `apps/desktop/native/mac`. The app still runs from macOS 13. End-to-end tests keep a Mac's menus and alerts off your screen and answer them in the test (`test/e2e/native-ui.ts`).

The installed app downloads its local search model (about 130 MB) by itself. Development builds and tests never do, and the app has no download button. To get it into `.dev-data`, run `node packages\backend\dist\kepler.js model install`, or start the dev app with `KEPLER_AUTO_MODELS=1`.

### Making a GitHub release

1. Check GitHub Releases, tags and the commits on release branches. Compare the candidate with the last shipped build, including fixes shipped outside main. Move only confirmed changes into a dated section of [CHANGELOG.md](../CHANGELOG.md). Leave unfinished work under Unreleased.
2. Confirm the version with the maintainer. Use a dotted beta suffix (`-beta.N`). After `0.1.0-beta-4.1`, increase the base version as well. For example, `0.1.1-beta.1` sorts higher while `0.1.0-beta.5` sorts lower. Hyphenated suffixes like `-beta-5` create a separate channel that installed betas skip. The one-off `0.1.0-beta.4.1` compatibility entry serves the original Beta 4.1 files to Beta 4. Keep both entries available. Run `pnpm --filter @kepler/desktop exec vitest run test/release-feed.test.ts` before tagging to check discovery on both platforms. The desktop package version, changelog section and tag must agree. Run lint, typecheck, tests and the Windows package checks. Use a separate data folder for upgrade testing.
3. To test without publishing, run **Release** manually on a branch. This produces Windows x64 and macOS arm64 artifacts.
4. **Pushing a matching version tag publishes immediately.** Only push after publication is approved. The workflow creates a GitHub release with the Windows x64 installer, the Apple silicon DMG and ZIP, SHA-256 checksums, blockmaps, latest.yml and latest-mac.yml. A version with a suffix is marked as a prerelease. Check the manifest filename, size and SHA-512 against the actual installer. Keep update metadata with the release.

The [architecture](architecture/README.md) explains how the pieces fit together. The [feature list](app/core%20functionalities.md) lists every control and MCP tool.

## Compatibility

Memento keeps the existing `~/Kepler` data folder, `kepler` CLI, `@kepler/*` packages and `KEPLER_*` variables. A database newer than the app supports opens read-only. Verify upgrades on a backup and never lower the schema version to bypass that protection.

## Repo layout

- `packages/backend`: everything that isn't UI. The database, search, the job queue, the MCP server and the `kepler` command.
- `apps/desktop`: the Electron app. The main process, the preload script, the React renderer and, for a Mac, a small Swift module.

