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

The installed app downloads its local models (search, about 130 MB, and conflict detection, about 355 MB) by itself. Development builds and tests never do, and the app has no download button. To get them into `.dev-data`, run `node packages\backend\dist\kepler.js model install`, or start the dev app with `KEPLER_AUTO_MODELS=1`.

### Making a GitHub release

1. Check GitHub Releases, tags and the commits on release branches. Compare the candidate with the last shipped build, including fixes shipped outside main. Move only confirmed changes into a dated section of [CHANGELOG.md](../CHANGELOG.md). Leave unfinished work under Unreleased.
2. Confirm the version with the maintainer. The desktop package version, changelog section and tag must agree. Run lint, typecheck, tests and the Windows package checks. Use a separate data folder for upgrade testing.
3. To test without publishing, run **Release** manually on a branch. This produces a workflow artifact. The macOS job is disabled.
4. **Pushing a matching version tag publishes immediately.** Only push after publication is approved. The workflow creates a GitHub release with the Windows x64 installer, its SHA-256 checksum, blockmap and latest.yml. A version with a suffix is marked as a prerelease. Check the manifest filename, size and SHA-512 against the actual installer. Keep update metadata with the release.

The [architecture](architecture/README.md) explains how the pieces fit together. The [feature list](app/core%20functionalities.md) lists every control and MCP tool.

## Compatibility

Memento keeps the existing `~/Kepler` data folder, `kepler` CLI, `@kepler/*` packages and `KEPLER_*` variables. A database newer than the app supports opens read-only. Verify upgrades on a backup and never lower the schema version to bypass that protection.

## Repo layout

- `packages/backend`: everything that isn't UI. The database, search, the job queue, the MCP server and the `kepler` command.
- `apps/desktop`: the Electron app. The main process, the preload script and the React renderer.

