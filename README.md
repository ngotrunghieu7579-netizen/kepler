# Kepler

One shared, local memory for your Claude clients.

Kepler is a desktop app plus an MCP server. Claude Code, Claude Desktop and Codex all read and write the same memory store on your own computer: what Kepler knows about you, a memory and a folder of Markdown documents for each project, and summaries of your sessions and chats.

Plan something in a Claude Desktop chat on Monday. On Tuesday, Claude Code opened in the repo already has the gist of that chat, and can fetch more when it needs it.

## What it does

- **Memory Claude can use.** Through MCP tools, Claude can save, search, edit, link, merge and archive memories, and read and write project documents. Anything you can do to your memory in the app, Claude can do too, apart from deleting forever and changing the app's setup.
- **Claude Code is automatic.** When a session starts, a hook gives Claude a briefing on the project. When it ends, the transcript is kept and summarized in the background.
- **Claude Desktop and Codex** save their summaries through the same tools.
- **Full history.** Every change to a memory or document keeps the version before it. Archiving is how you remove something; only the app can delete forever.
- **Search** works by keyword and by meaning, with a small model that runs on your computer.
- **The space.** The app shows your memory as a small solar system. The sun is what Kepler knows about you, each planet is a project, and each moon is a memory. A list view, Ctrl+K search and a reading panel cover the same ground from the keyboard.

## Status

Early beta. Windows 11 only for now. The installer is not signed yet, so Windows SmartScreen will warn when you run it.

## Privacy

Everything stays on your computer, in `%USERPROFILE%\Kepler`. Summaries are written by `claude -p` on your own Claude subscription. Kepler has no API key and sends none of your data anywhere else. The installed app also asks this repo's GitHub Releases for a new version (at start and every 4 hours) and downloads it; that request carries nothing from your memory. Settings → What leaves this PC lists all of it.

## Install

Download `Kepler-Setup-<version>.exe` from [Releases](../../releases), run it, and on first run click **Connect to Claude**. Before anything changes, **Review the changes** shows exactly what Kepler will write into your Claude Code, Claude Desktop and Codex config. You can disconnect from Settings at any time.

**Updates:** Kepler checks for a new version by itself and downloads it in the background. A pop-up appears as soon as a new version is found, and says "Kepler X is ready. Restart to update" once it has downloaded. Nothing installs until you click **Restart**, and you can dismiss the pop-up. Settings → Updates has **Check for updates**. A beta build also takes beta releases; a stable build takes stable releases only. After an update, restart Claude Desktop, and run `/mcp` to reconnect Kepler in any Claude Code session that was open. New sessions are fine.

## Build from source

You need Windows, Node 24 and pnpm 12. Run these from the repo root in PowerShell.

| Command | What it does |
|---|---|
| `pnpm install` | Installs the dependencies. |
| `pnpm dev` | Builds the back end, then runs the app with hot reload. Development builds use `<repo>\.dev-data`, never your real data. |
| `pnpm test` | Runs the unit and integration tests. They never call the real `claude`. |
| `pnpm lint` / `pnpm typecheck` | Biome and TypeScript checks. |
| `pnpm build` | Builds the back end and the app. |
| `pnpm --filter @kepler/desktop test:e2e` | Playwright tests of the built app (run `pnpm build` first). |
| `pnpm dist` | Builds the Windows installer into `apps/desktop/release/`. |

### Making a release

1. Set `version` in `apps/desktop/package.json`, rename the **Unreleased** section of [CHANGELOG.md](CHANGELOG.md) to that version and date, commit, and push.
2. Push a matching tag, for example `git tag v0.1.0` then `git push origin v0.1.0`.
3. The **Release** workflow lints, typechecks, tests and builds the installer on Windows. It then makes a **draft** release with `Kepler-Setup-<version>.exe`, its `.sha256` checksum, `latest.yml` and the `.blockmap` attached. It stops if the tag and the version don't match, or if `latest.yml` is missing or names another installer. A tag with a suffix (`v0.2.0-beta.1`) becomes a pre-release.
4. Try the installer, then publish the draft on GitHub. Installed copies of Kepler find the update only once it is published, through `latest.yml`. Don't delete `latest.yml` or the `.blockmap` from a release.

For a pre-release tag, use `-alpha.N` or `-beta.N`. A beta build skips other suffixes (such as `-rc.1`) when it looks for updates. electron-builder never uploads anything itself: `pnpm dist` passes `--publish never`.

To build the installer without releasing anything, use **Run workflow** on the Actions tab. The installer is then a downloadable artifact of that run.

The [architecture](docs/architecture/README.md) explains how the pieces fit together. The [feature list](docs/app/core%20functionalities.md) lists every control and MCP tool.

## Repo layout

- `packages/backend`: everything that isn't UI. The database, search, the job queue, the MCP server and the `kepler` command.
- `apps/desktop`: the Electron app. The main process, the preload script and the React renderer.

## Licence

Kepler is licensed under the [GNU Affero General Public License v3.0](LICENSE).

Credits for what ships with the app:

- **Planet textures** from Solar System Scope, under CC BY 4.0.
- **Chakra Petch** and **Martian Mono** fonts, under the SIL Open Font License. The licence texts are in `apps/desktop/src/renderer/public/licenses/`.

These credits are also shown in the app, under Settings → About.

Kepler is not affiliated with Anthropic or OpenAI.
