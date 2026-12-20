<div align="center">

<img src="apps/desktop/build/icon.png" alt="Kepler" width="120" height="120">

# Kepler

**One shared, local memory for all your AI coding agents.**<br>
Teach Claude Code, Claude Desktop and Codex something once. They all remember it.

[![Latest release](https://img.shields.io/github/v/release/ngotrunghieu7579-netizen/kepler?include_prereleases&label=release)](https://github.com/ngotrunghieu7579-netizen/kepler/releases)
[![Licence: AGPL-3.0](https://img.shields.io/badge/licence-AGPL--3.0-blue)](LICENSE)
[![Windows 11](https://img.shields.io/badge/Windows%2011-supported-brightgreen)](#status)
[![macOS](https://img.shields.io/badge/macOS-experimental-orange)](#status)
[![Issues](https://img.shields.io/github/issues/ngotrunghieu7579-netizen/kepler)](https://github.com/ngotrunghieu7579-netizen/kepler/issues)

[**Download**](https://github.com/ngotrunghieu7579-netizen/kepler/releases/latest) ·
[Website](https://kepler-website.vercel.app/) ·
[GitHub](https://github.com/ngotrunghieu7579-netizen/kepler) ·
[Changelog](CHANGELOG.md) ·
[Report an issue](https://github.com/ngotrunghieu7579-netizen/kepler/issues)

<img src="docs/images/galaxy.png" alt="The personal cloud and three project stars, with recent memories on the left" width="900">

</div>

## Welcome

Hi, and thanks for stopping by. Kepler is a small desktop app that gives your AI tools a memory they share.

Plan something with Claude Desktop on Monday. On Tuesday, Claude Code opens in your repo and already knows the gist of that chat. Everything stays on your own computer, you can see and edit every memory, and nothing needs an API key.

Kepler is an early beta, built in the open by one person. Feedback, bug reports and ideas are very welcome.

**On this page:** [Why](#why-kepler) · [What you get](#what-you-get) · [Quick start](#quick-start-about-two-minutes) · [Supported agents](#supported-agents) · [Privacy](#privacy) · [Status](#status) · [FAQ](#faq) · [Links](#links-and-community)

## Why Kepler

Every AI tool starts from zero. What you worked out in one chat is unknown to the next one, so you explain the same things again and again: how your project is laid out, what you decided last week, how you like things done.

Kepler fixes that with one memory on your own computer. Your agents save what matters, look it up when they need it, and pick up where the last session stopped.

## How it works

```mermaid
flowchart LR
  A["Claude Code"] --> M
  B["Claude Desktop"] --> M
  C["Codex and other agents"] --> M
  M["Kepler MCP server"] <--> S[("Local store<br/>~/Kepler")]
  S <--> D["Kepler desktop app<br/>see it, search it, edit it"]
```

Kepler is a desktop app plus an MCP server. (MCP is the standard way for an AI tool to use outside tools.) The server and the app read and write the same store on your computer. It holds what Kepler knows about you, a set of memories and Markdown documents for each project, summaries of your sessions and chats, your skills and your unfinished work.

## What you get

| | |
|---|---|
| **A galaxy of your memory** | See everything you know as stars, planets and moons, and click through to read it. |
| **Memories that remember how they changed** | Every edit is kept. Evidence, such as a PR or a commit, stays attached. |
| **Disagreements flagged, never hidden** | If two memories say different things, you decide which is right. |
| **Handoffs** | Save unfinished work in one agent and let another pick it up. |
| **Skills library** | Browse and compare the skills installed in all your agents. |
| **Search everywhere** | Press Ctrl+K to search by keyword or by meaning. |
| **Full history** | Nothing is overwritten without a trace. Restore any earlier version. |

### Your memory as a galaxy

In the [space view](docs/specs/2026-12-14-knowledge-galaxy-design.md), the cloud in the centre holds your personal memories. Each project is a star. Planets group memories by topic, and each memory is a moon. Loose memories wait in the asteroid belt until you or an agent file them.

Drag to rotate, scroll or pinch to zoom, click a star to look at its topics and click a moon to read the memory. Press Esc to step back. Open **Topics** to group memories, or **All memories** to browse a whole project. With the local search model installed, **Find similar** suggests groups for you to review. Nothing moves until you say so.

<img src="docs/images/topics.png" alt="The Rendering topic with two memories and their links to other topics" width="820">

### Memories that remember how they changed

Kepler keeps the story behind each memory, not just its latest wording.

- **Revisions and evolutions.** A small rewording is a revision. A change in the answer is an evolution, saved with its reason. History shows the evolutions as a timeline.
- **Evidence.** Agents can attach PRs, commits, files, links, documents, skills and other memories to a memory. In the reading panel, **Connections** shows each one as it was when recorded and as it is now. Links are never fetched without asking.
- **Where it came from.** When Kepler can tell for certain, a version records the session that produced it and the skills that session used.
- **Dependencies.** A memory can depend on another. When that one changes, briefings and search say "dependency changed".

Agents can read all of this with `memory_trace`. [Details](docs/app/core%20functionalities.md)

### Disagreements are flagged, not hidden

When two memories contradict each other, such as "this project uses Postgres" and "this project uses SQLite", Kepler does not pick a winner. Agents are told to show you both and ask which is right, and you can review the pair in the app. Turn on **Settings → Conflict detection** and a small model on your computer also checks new and edited memories for you. It is off until you enable it. [How it works](docs/app/conflicting-memories.md)

### Handoffs: pick up unfinished work anywhere

Running out of context, switching agents, or stopping for the day? Save a handoff with the goal, progress, decisions, open questions and next steps. Another agent, or you on another day, can claim it and carry on. Choose **Copy prompt** and paste it into any connected agent. History keeps earlier revisions. You choose which projects and files each agent may touch under **Settings → Handoff permissions**. [The full contract](docs/specs/2026-12-15-handoffs-design.md)

### Skills

Open **Skills** to search the skills installed across your agents, see which agents have each one, and compare versions line by line. The library keeps its own history. Optional **Skill sync** copies personal skill folders between Claude Code, Codex and `.agents`. Use **Sync now** or enable automatic sync while Memento is open. A check beside the logos means the files match in all three folders. Conflicts, removed files, links and private files are skipped. Project, system and plugin skills stay separate. [How the library works](docs/specs/2026-12-14-skill-library-design.md)

### Search and list, from the keyboard

**Ctrl+K** searches everything at once: memories, projects, sessions and documents. It matches keywords and meaning, using a small model that runs on your computer. The **List** shows every memory with filters by project and kind, and gives a keyboard-only route to the reader.

### Claude can use all of it

- **Memory your agents can use.** Through MCP tools, an agent can save, search, edit, link, merge and archive memories, and read and write project documents. Anything you can do to your memory in the app, an agent can do too. The exceptions are deleting forever and changing the app's setup, which only you can do.
- **Claude Code is automatic.** When a session starts, a hook gives Claude a briefing on your project. When it ends, the transcript is kept and summarized in the background.
- **Claude Desktop and Codex** save their summaries through the same tools.

## Quick start (about two minutes)

1. **Download** `Kepler-Setup-<version>.exe` from [Releases](https://github.com/ngotrunghieu7579-netizen/kepler/releases/latest) and run it. On a Mac, see the [Mac notes](#status).
2. **Connect.** On first run, Kepler welcomes you and offers to connect your AI apps. Choose **See what changes** first if you like: it shows exactly what Kepler will write into each config file, and every file is backed up first.
3. **Use your agents as usual.** In Claude Desktop, click **Restart Claude Desktop** when Kepler offers it. New Claude Code sessions pick Kepler up by themselves. In one that is already open, run `/mcp` to reconnect.

Then try it: tell Claude something worth remembering, such as "we decided to use SQLite for this project, because it ships in one file". Open Kepler and find the new moon in your galaxy. Start a fresh session and ask what you decided.

A five-stop **Show me around** tour is offered after setup, and in the Ctrl+K palette any time.

## Supported agents

| Agent | How it uses Kepler |
|---|---|
| **Claude Code** | Fully automatic: a briefing at session start, the transcript kept and summarized at the end. |
| **Claude Desktop** | Reads and saves through the MCP tools, including a summary of each chat. |
| **Codex** | The same tools, and its sessions record the commits and PRs they made. |
| **Cursor, GitHub Copilot, Gemini CLI, Antigravity, Zed** | One-click connect from **Settings → Connected agents**. They use the same memory tools. |

Every connection can be removed again from Settings. Kepler keeps your other servers and comments in each settings file.

## Privacy

Kepler keeps your library in `~/Kepler` (`%USERPROFILE%\Kepler` on Windows). Session summaries are written by `claude -p` on your own Claude subscription. Kepler has no API key and no account.

These features can use the network:

- the session transcript goes to Claude when a summary is written;
- the search model and the optional conflict models are downloaded once from Hugging Face when you choose to. They then run on your computer;
- skill text goes to Claude for uncertain categories, only when Haiku review is on ([skill review settings](docs/specs/2026-12-14-skill-library-design.md));
- GitHub PR status checks for handoffs send the repository owner, name and PR number to GitHub. You can turn them off under **Handoff permissions**;
- update checks: the installed app asks this repo's GitHub Releases for a new version at start and every 4 hours. That request carries nothing from your memory;
- the usage count, which is **off unless you turn it on** (**Settings → Updates → Share an anonymous daily usage count**). Once a day it sends the app version and "windows" or "mac" to the Kepler website, so active installs can be counted. No ID, nothing about you or your memory.

## Status

Early beta. Things will change, and some corners are rough.

| Platform | Status |
|---|---|
| Windows 11 (x64) | Supported. The installer is not signed yet, so Windows SmartScreen will warn when you run it: choose **More info**, then **Run anyway**. |
| macOS (Apple silicon) | **Experimental.** Signed ad hoc, not notarized, and not yet tried on a real Mac. The latest release has no Mac build; the last one is [0.1.0-beta.3.1.2](https://github.com/ngotrunghieu7579-netizen/kepler/releases/tag/v0.1.0-beta.3.1.2). |
| macOS (Intel), Linux | Not supported yet. |

**Mac first open:** download `Kepler-<version>-mac-arm64.dmg`, open it and drag Kepler into **Applications**, then open it from there: Claude's config files name that path, so don't run Kepler from the disk image. macOS says it can't check the app: right-click Kepler in Applications and choose **Open**, or try once and then choose **Open Anyway** in System Settings → Privacy & Security. Restart Claude Desktop from Kepler asks once for permission to control Claude. On a Mac, Kepler tells you when a new version is out and **Download** opens its release page; install it the same way.

**Updates (Windows):** Kepler checks for a new version by itself and downloads it in the background. A pop-up says "Kepler X is ready. Restart to update" once it has downloaded. Nothing installs until you click **Restart**. Settings → Updates has **Check for updates**. A beta build also takes beta releases; a stable build takes stable releases only. After an update, restart Claude Desktop and run `/mcp` to reconnect Kepler in any Claude Code session that was open.

## FAQ

**Do I need an API key or an account?** No. Summaries use the `claude` command on your own Claude subscription. Kepler has no sign-in.

**Where is my data?** In a folder on your computer, `~/Kepler`. You can open it, back it up and delete it.

**Can an agent delete my memories?** No. Agents can archive, and everything is kept in history. Deleting forever is only possible in the app, and it asks first.

**Is Kepler an Anthropic or OpenAI product?** No. It is an independent project that works with their tools.

**Something broke. What do I do?** Open an [issue](https://github.com/ngotrunghieu7579-netizen/kepler/issues) with your Windows version, the Kepler version and which agent you use.

## Links and community

- **Website:** [kepler-website.vercel.app](https://kepler-website.vercel.app/)
- **Source code:** [github.com/ngotrunghieu7579-netizen/kepler](https://github.com/ngotrunghieu7579-netizen/kepler)
- **Downloads and release notes:** [Releases](https://github.com/ngotrunghieu7579-netizen/kepler/releases)
- **What changed:** [CHANGELOG.md](CHANGELOG.md)
- **Bugs, ideas and questions:** [Issues](https://github.com/ngotrunghieu7579-netizen/kepler/issues)
- **Every feature and tool:** [core functionalities](docs/app/core%20functionalities.md)
- **How it is built:** [architecture](docs/architecture/README.md)
- **Security problems:** please don't open a public issue. Use the **Report a vulnerability** button on the repo's [Security tab](https://github.com/ngotrunghieu7579-netizen/kepler/security).

## Contributing and building

Issues are welcome, and pull requests are not accepted yet (see [CONTRIBUTING.md](CONTRIBUTING.md) for why). To build Kepler from source or make a release, see [docs/development.md](docs/development.md).

## Licence

Kepler is licensed under the [GNU Affero General Public License v3.0](LICENSE).

Credits for what ships with the app:

- **Planet textures** from Solar System Scope, under CC BY 4.0.
- **Chakra Petch** and **Martian Mono** fonts, under the SIL Open Font License. The licence texts are in `apps/desktop/src/renderer/public/licenses/`.

These credits are also shown in the app, under Settings → About.

Kepler is not affiliated with Anthropic or OpenAI.
