# Developing Kepler

How to build Kepler from source and how a release is made. For what Kepler is, see the [README](../README.md).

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
| `pnpm dist:mac` | On a Mac: builds `Kepler-<version>-mac-arm64.dmg` and `.zip` into `apps/desktop/release/`, signed ad hoc. |

### Making a release

1. Set `version` in `apps/desktop/package.json`, rename the **Unreleased** section of [CHANGELOG.md](../CHANGELOG.md) to that version and date, commit, and push.
2. Push a matching tag, for example `git tag v0.1.0` then `git push origin v0.1.0`.
3. The **Release** workflow lints, typechecks, tests and builds the installer on Windows and the Mac app on macOS, each on its own runner. It then makes one **draft** release with `Kepler-Setup-<version>.exe`, `Kepler-<version>-mac-arm64.dmg` and `.zip`, their `.sha256` checksums, `latest.yml`, `latest-mac.yml` and the `.blockmap` files attached. It stops if the tag and the version don't match, or if any of those files is missing. A tag with a suffix (`v0.2.0-beta.1`) becomes a pre-release.
4. Try the installer, then publish the draft on GitHub. Installed copies of Kepler find the update only once it is published, through `latest.yml`. Don't delete `latest.yml` or the `.blockmap` from a release.

For a pre-release tag, use `-alpha.N` or `-beta.N`. A beta build skips other suffixes (such as `-rc.1`) when it looks for updates. electron-builder never uploads anything itself: `pnpm dist` passes `--publish never`.

To build the installer without releasing anything, use **Run workflow** on the Actions tab. The installer is then a downloadable artifact of that run.

The [architecture](architecture/README.md) explains how the pieces fit together. The [feature list](app/core%20functionalities.md) lists every control and MCP tool.

## Repo layout

- `packages/backend`: everything that isn't UI. The database, search, the job queue, the MCP server and the `kepler` command.
- `apps/desktop`: the Electron app. The main process, the preload script and the React renderer.

