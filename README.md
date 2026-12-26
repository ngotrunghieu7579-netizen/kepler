<div align="center">
  <img src="apps/desktop/build/icon.png" width="88" height="88" alt="">
  <h1>Memento</h1>
  <p><strong>One local memory for your coding agents.</strong></p>
  <p>Keep project decisions, supporting evidence and unfinished work available across sessions.</p>
  <p><a href="https://github.com/ngotrunghieu7579-netizen/memento/releases">GitHub Releases</a> · <a href="#get-started">Get started</a> · <a href="#supported-agents">Supported agents</a> · <a href="docs/development.md">Build from source</a></p>
</div>

![Memento in dark mode showing three projects, seven days of activity and the latest sessions](docs/images/memento-projects.png)

Suppose you chose SQLite last week. Today a different agent suggests adding a database server. Ask it to check the project's decisions in Memento. It can retrieve the original reasoning, follow the linked evidence and see whether the decision has changed.

Memento is a desktop app for Windows and Apple silicon Macs and a local [Model Context Protocol](https://modelcontextprotocol.io/) (MCP) server. The app and your connected agents read and write the same library. You can inspect what was saved, correct it and restore earlier versions.

> [!IMPORTANT]
> **Coming from Kepler?** Install Memento manually. Earlier Kepler betas and Memento betas 1 and 2 do not offer it in update checks. This is the same project under a new name. Keep your existing library in `%USERPROFILE%\Kepler`. The command and MCP server name remain `kepler`.

## Get started

1. **Install Memento.**
   - **Windows 11 x64** — [Download Memento 0.1.0 Beta 4.1](https://github.com/ngotrunghieu7579-netizen/memento/releases/download/v0.1.0-beta-4.1/Memento-Setup-0.1.0-beta-4.1.exe). The installer is unsigned. Compare its SHA-256 checksum with the [release checksum](https://github.com/ngotrunghieu7579-netizen/memento/releases/download/v0.1.0-beta-4.1/Memento-Setup-0.1.0-beta-4.1.exe.sha256) before running it.
   - **Mac with Apple silicon** — [Download the Beta 4.1 DMG](https://github.com/ngotrunghieu7579-netizen/memento/releases/download/v0.1.0-beta-4.1/Memento-0.1.0-beta-4.1-mac-arm64.dmg). Verify the [SHA-256 checksum](https://github.com/ngotrunghieu7579-netizen/memento/releases/download/v0.1.0-beta-4.1/Memento-0.1.0-beta-4.1-mac-arm64.dmg.sha256) and drag Memento to Applications. The app is signed ad hoc and has not been notarized by Apple. macOS may block it from opening.
2. **Connect an agent.** Open **Settings → Connected agents**. Review the proposed configuration changes and connect the client you use. Restart the client if prompted.
3. **Save a decision.** In a project chat, ask your agent to save a memory in Memento. For example, “Remember that we chose SQLite because the app needs to work offline.”
4. **Check it in a new session.** Ask “What database did we choose and why? Check Memento.” You can also press **Ctrl+K** in the app and search for `SQLite`.

## Inside a project

Star a project to keep it in Favorites. Its overview brings together recent sessions, project knowledge and linked resources. Expand the project in the sidebar to jump straight to a document, a handoff or a session.

![Memento project overview with a recent session, linked resources and project knowledge](docs/images/memento-workspace.png)

### Follow a decision back to its source

Browse **Knowledge** by section. Each section reads as one page, and the number after a sentence leads to the memory behind it. **More → All memories** lists and searches the originals. [How project knowledge works](docs/app/project-knowledge.md). Select a memory to see who saved it, when it changed and what it connects to. History distinguishes wording edits from changes to the decision itself. A memory can point to a session, commit, pull request, document or file.

![Light mode showing a reduced-motion decision, its topic, author and related memories](docs/images/memento-memories.png)

- **Conflicting memories** stay visible until you decide which one is right. [How conflict review works](docs/app/conflicting-memories.md)
- **Handoffs** give the next agent a starting point. Record what is done, what remains and how to verify the result. Preview the handoff before saving.
- **Skills** lets you inspect installed instructions and compare versions across agents. Optional **Skill sync** copies personal skill folders between Claude Code, Codex and `.agents`, on demand or automatically while Memento is open.

### Adjust the workspace

Open **Settings → Appearance** to choose Light, Dark or System and adjust pointer cursors. Hold **Ctrl** and scroll to resize the interface from 80% to 150%. **Ctrl+0** restores 100%.

<details>
<summary>View Appearance settings in light mode</summary>

![Appearance settings with a theme selector, interface size controls and pointer cursor switch](docs/images/memento-appearance.png)

</details>

## Supported agents

| Client | What the connection provides |
| --- | --- |
| Claude (Claude Code) | Shared memory tools, a project briefing at session start and background summaries after capture |
| Claude (Claude Desktop) | Shared memory tools and chat summaries saved through MCP |
| Codex | Shared memory tools and session history with detected commits and pull requests |
| Cursor, GitHub Copilot, Gemini CLI, Antigravity and Zed | Access to the shared memory tools through MCP |

Automatic capture varies by client. You can disconnect individual clients in Settings. [Explore the tools and permissions](docs/app/core%20functionalities.md)

## Data and privacy

Memento keeps your library on your computer. It requires no separate Memento account. Keyword search works without a model. Optional semantic search downloads a model and then runs locally.

AI jobs use one provider and one model, chosen in **Settings → AI**: Claude Code on your subscription (the default), or Anthropic, OpenAI or Google with your own API key. Claude Code and an Anthropic key both send to Anthropic. A key is kept only in the operating system's credential store and sent only to its own company. If the provider fails, the work waits. Memento never sends it to another company instead. When you change provider, later summaries and skill checks go to the new one. Conflict checks and sorting turn off until you turn them on again.

| Feature | What can leave your computer |
| --- | --- |
| Session summaries | The condensed transcript of each finished session goes to your provider, with the session's id, client, title, start time, folder path, project name and any titles already saved from it. When a session continues, the earlier summary and the end of the earlier part go too. New sessions are summarized automatically. Older ones when you ask or open them. |
| Conflict checks (off until you turn them on) | Saved memories go to your provider: each new or changed memory with the closest ones, which can come from other projects. Up to 4,000 characters of each memory are sent, with its title, kind, date and project name. Turning this on also checks what is already saved. New memories from a summary are compared with close ones in their own project before they are saved. |
| Sorting (same switch) | Unsorted memories (title and first 600 characters), the project's section names and paths, and a few example titles go to your provider. |
| Skill checks (on by default) | For skills the local model is unsure about, your provider receives the skill's name and the first 8,000 characters of its file. At most 30 a day. `skills.haikuReview: false` in `config.json` turns this off. |
| Connection test | A fixed test message, only when you click **Test**. |
| Handoff status | GitHub receives the repository owner, name and PR number. You can disable these checks in Handoff permissions. |
| Updates and usage | Update checks contact GitHub. Optional daily reporting sends the app version and platform. Reporting is off by default. |

## Development and support

Use Node 24 and pnpm 12. From the repository root, run `pnpm install` and `pnpm dev`. Development builds use a separate data directory. See the [development guide](docs/development.md) for testing and packaging.

[Report a bug](https://github.com/ngotrunghieu7579-netizen/memento/issues) · [Report a security issue privately](https://github.com/ngotrunghieu7579-netizen/memento/security) · [Change history](CHANGELOG.md) · [Contribution policy](CONTRIBUTING.md) · [AGPL-3.0](LICENSE)

Memento is independent of Anthropic and OpenAI. Geist and Geist Mono are distributed under the SIL Open Font License. Planet textures by [Solar System Scope](https://www.solarsystemscope.com/textures/) are licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Screenshots show sample data.
