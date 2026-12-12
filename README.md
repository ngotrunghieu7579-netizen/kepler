<div align="center">

<img src="apps/desktop/build/icon.png" alt="Kepler" width="120" height="120">

# Kepler

**One shared, local memory for Claude Code, Claude Desktop and Codex.**

[![Latest release](https://img.shields.io/github/v/release/ngotrunghieu7579-netizen/kepler?include_prereleases&label=release)](https://github.com/ngotrunghieu7579-netizen/kepler/releases)
[![Licence: AGPL-3.0](https://img.shields.io/badge/licence-AGPL--3.0-blue)](LICENSE)
[![Windows 11](https://img.shields.io/badge/Windows%2011-supported-brightgreen)](#status)
[![macOS](https://img.shields.io/badge/macOS-experimental-orange)](#status)

[**Download**](https://github.com/ngotrunghieu7579-netizen/kepler/releases) · [Website](https://kepler-website.vercel.app/) · [Feature list](docs/app/core%20functionalities.md) · [Architecture](docs/architecture/README.md)

<br>

<img src="docs/images/space.png" alt="Kepler's space view: a sun labelled About me, orbited by four planets, one for each project, each with its memories as small moons" width="900">

</div>

## Why

Each Claude tool starts from zero. What you worked out in a Claude Desktop chat is unknown to Claude Code, and the other way round.

Kepler gives them one memory on your own computer. Plan something in a Claude Desktop chat on Monday. On Tuesday, Claude Code opened in the repo already has the gist of that chat, and can fetch more when it needs it.

## How it works

```mermaid
flowchart LR
  A["Claude Code"] --> M
  B["Claude Desktop"] --> M
  C["Codex"] --> M
  M["Kepler MCP server"] <--> S[("Local store<br/>~/Kepler")]
  S <--> D["Kepler desktop app<br/>see it, search it, edit it"]
```

Kepler is a desktop app plus an MCP server (MCP is the standard way for Claude to use outside tools). The server and the app read and write the same store on your computer: what Kepler knows about you, a memory and a folder of Markdown documents for each project, and summaries of your sessions and chats.

## What you get

<p align="center">
  <img src="docs/images/space-tour.webp" alt="A short recording: the space view, a glide to the Harbor planet and its list of memories, a memory opened, then back out" width="760">
</p>

### Your memory, as a small solar system

The sun is what Kepler knows about you. Each planet is a project, and each moon is a memory. Open a planet to see its memories grouped by kind: decisions, facts, events, notes.

<p align="center">
  <img src="docs/images/planet.png" alt="The Harbor planet opened, with its decisions and facts listed in a panel on the right" width="820">
</p>

### Search and list, from the keyboard

**Ctrl+K** searches everything at once: memories, projects, sessions and documents. It works by keyword and by meaning, with a small model that runs on your computer. The **List** shows every memory with filters by project and kind, and is the keyboard route for everything the space does.

<p align="center">
  <img src="docs/images/search.png" alt="Ctrl+K search for 'invoice' with matching memories, a session and a document" width="820">
</p>

<p align="center">
  <img src="docs/images/list.png" alt="The list view: places and kinds on the left, memories in the middle, the open memory on the right" width="820">
</p>

### Full history

Every change to a memory or a document keeps the version before it. Compare two versions or restore an old one. Archiving is how you remove something; only the app can delete forever.

<p align="center">
  <img src="docs/images/history.png" alt="The reading panel's history for one memory: three versions, saved by Claude Code and Claude Desktop, each with Compare and Restore" width="820">
</p>

### Claude uses it by itself

- **Memory Claude can use.** Through MCP tools, Claude can save, search, edit, link, merge and archive memories, and read and write project documents. Anything you can do to your memory in the app, Claude can do too, apart from deleting forever and changing the app's setup.
- **Claude Code is automatic.** When a session starts, a hook gives Claude a briefing on the project. When it ends, the transcript is kept and summarized in the background.
- **Claude Desktop and Codex** save their summaries through the same tools.

### One click to connect, and you see what changes first

**Connect to Claude** sets up Claude Code and Claude Desktop; Codex has its own **Connect Codex** button. Before anything changes, **See what changes** shows exactly what Kepler will write into their config files. Every file is backed up first, and you can disconnect from Settings at any time.

<p align="center">
  <img src="docs/images/connect.png" alt="The first-run step Connect to Claude, listing Claude Code, Claude Desktop and Codex with a Connect to Claude button and a See what changes link" width="720">
</p>

## Quick start

1. **Download** `Kepler-Setup-<version>.exe` from [Releases](https://github.com/ngotrunghieu7579-netizen/kepler/releases) and run it. On a Mac, see [the Mac notes](#status) below.
2. **Connect.** On first run, click **Connect to Claude** (and **Connect Codex** if you use it). Check **See what changes** first if you like.
3. **Use Claude as usual.** If you use Claude Desktop, click **Restart Claude Desktop** when Kepler offers it. New Claude Code sessions pick Kepler up by themselves; in one that is already open, run `/mcp` to reconnect.

## Privacy

<img align="right" src="docs/images/leaves.png" alt="Settings, What leaves this PC: summaries, the search model download and update checks" width="420">

Everything stays on your computer, in `~/Kepler` (`%USERPROFILE%\Kepler` on Windows). Summaries are written by `claude -p` on your own Claude subscription. Kepler has no API key and sends none of your data anywhere else.

Three things go out, a fourth only if you turn it on, and **Settings → What leaves this PC** lists them in the app:

- the session transcript, to Claude, when a summary is written;
- the search model, downloaded once from Hugging Face when you choose **Download model**;
- update checks: the installed app asks this repo's GitHub Releases for a new version at start and every 4 hours, and downloads it. That request carries nothing from your memory;
- the usage count, **off unless you turn it on** (**Settings → Updates → Share an anonymous daily usage count**): once a day, the app version and "windows" or "mac", sent to the Kepler website so active installs can be counted. No ID, nothing about you or your memory.

<br clear="right">

## Status

Early beta.

| Platform | Status |
|---|---|
| Windows 11 (x64) | Supported. The installer is not signed yet, so Windows SmartScreen will warn when you run it. |
| macOS (Apple silicon) | **Experimental.** Signed ad hoc, not notarized, so macOS refuses the first open. Updates only notify. Not yet tested on a real Mac. |
| macOS (Intel), Linux | Not supported yet. |

**Mac first open:** download `Kepler-<version>-mac-arm64.dmg`, open it and drag Kepler into **Applications**, then open it from there: Claude's config files name that path, so don't run Kepler from the disk image. macOS says it can't check the app: right-click Kepler in Applications and choose **Open**, or try once and then choose **Open Anyway** in System Settings → Privacy & Security. Restart Claude Desktop from Kepler asks once for permission to control Claude. Kepler on a Mac tells you when a new version is out and **Download** opens its release page; install it the same way.

**Updates (Windows):** Kepler checks for a new version by itself and downloads it in the background. A pop-up appears as soon as one is found, and says "Kepler X is ready. Restart to update" once it has downloaded. Nothing installs until you click **Restart**, and you can dismiss the pop-up. Settings → Updates has **Check for updates**. A beta build also takes beta releases; a stable build takes stable releases only. After an update, restart Claude Desktop, and run `/mcp` to reconnect Kepler in any Claude Code session that was open.

## Contributing and building

Issues are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md). To build Kepler from source or make a release, see [docs/development.md](docs/development.md).

## Licence

Kepler is licensed under the [GNU Affero General Public License v3.0](LICENSE).

Credits for what ships with the app:

- **Planet textures** from Solar System Scope, under CC BY 4.0.
- **Chakra Petch** and **Martian Mono** fonts, under the SIL Open Font License. The licence texts are in `apps/desktop/src/renderer/public/licenses/`.

These credits are also shown in the app, under Settings → About.

Kepler is not affiliated with Anthropic or OpenAI.
