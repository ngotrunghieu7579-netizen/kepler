<div align="center">
  <img src="apps/desktop/build/icon.png" width="88" height="88" alt="">
  <h1>Memento</h1>
  <p><strong>One workspace for your AI coding agents.</strong></p>
  <p>Share project knowledge, hand off unfinished work and let autonomous maintenance keep your agents up to date.</p>
  <p><a href="https://github.com/ngotrunghieu7579-netizen/memento/releases">Download Memento</a> · <a href="#get-started">Get started</a> · <a href="#documentation">Documentation</a></p>
  <p>macOS on Apple silicon · Windows 11 x64</p>
</div>

![Memento on macOS showing five projects, recent Claude and Codex sessions, and four open handoffs](docs/images/memento-mac.png)

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/agents-dark.png">
    <img src="docs/images/agents-light.png" width="548" alt="">
  </picture>
</p>

<p align="center">Claude Code · Codex · Cursor · GitHub Copilot · Gemini CLI · Claude Desktop · Antigravity · Zed</p>

## Your agents forget. Memento remembers.

Claude upgrades your API on Friday. On Monday, Codex starts building a client against the old version. The reason for the change is buried in a conversation neither agent has open.

Memento gives your agents a shared local library through the [Model Context Protocol](https://modelcontextprotocol.io/) (MCP). They can look up the current version, see why it changed and pick up the work you left unfinished.

## Memory that maintains itself

As your project evolves, yesterday’s correct answer can become today’s bug. Memento checks related memories for duplicates, contradictions and changes. In **Autonomous** mode, it can retire exact duplicates and verified version changes while preserving the originals.

![Two Orbit API memories show an upgrade from 2.3 to 2.4. Memento records the automatic change in Activity and offers Undo.](docs/images/autonomous-maintenance.gif)


Choose how much control to give Memento in **Settings → AI → Library maintenance**.

| Mode | What happens |
| --- | --- |
| Local | Use local review tools without sending memories to an AI provider for maintenance. |
| AI-assisted | Review suggested corrections before applying them. |
| Autonomous | Let Memento handle eligible duplicates and explicit version changes. You decide ambiguous cases. |

<p align="center">
  <img src="docs/images/ai-settings.png" width="640" alt="AI settings with Autonomous maintenance, automatic sorting and a daily call limit">
</p>

Memento checks the evidence behind proposed corrections and flags files or decisions that need another look when their sources change. You can inspect automatic changes in **Activity**, undo a correction and set a daily limit on maintenance calls. **Automatic sorting** has its own switch.

AI-assisted and Autonomous modes send saved memories to your chosen provider. [See what leaves your computer](#data-and-privacy).

## Start with Claude. Finish with Codex.

Open a handoff, choose **Copy prompt** and paste it into another connected agent. The agent retrieves the latest revision and claims the work before updating it.

![Claude hands off the Orbit migration. Codex claims the remaining tasks.](docs/images/handoff.gif)

A handoff carries the goal, completed tasks, blockers, decisions and verification steps. Attach screenshots, files, memories or skills. When you return, see which linked decisions have changed and check the status of related GitHub pull requests.

Claude Code can also keep a handoff up to date as it works.

## A living knowledge base for every project

Open **Knowledge** to read the project’s architecture, decisions and open questions in one place. Follow a numbered citation to the exact memory version behind a statement, or explore the timeline to see how an approach evolved.

![Orbit’s API contracts page with a citation preview for the cursor pagination decision](docs/images/knowledge.png)

Start with a developer blueprint, create your own sections or review a structure proposed by your agent. Connected agents can read the same pages through MCP.

### Find out what happened and why

Press **⌘K** on Mac or **Ctrl+K** on Windows. Search for a decision, an error message or an approach that failed. Keyword search works without a model. Optional semantic search runs locally.

![Searching for cursor pagination and following the decision back to its original session](docs/images/search.gif)

Follow a memory back to its session, file, document, commit or pull request. Compare versions and restore an earlier one when needed.

### Explore past sessions

Review transcripts, summaries, nested subagents and detected commits and pull requests. Import existing Claude Code history and choose which older sessions to summarize. For supported sessions, Memento can extract lasting decisions from the conversation.

![A Claude session with two subagents, a summary, a saved decision, a commit and a pull request](docs/images/sessions.png)

### Keep skills in sync

Browse installed skills, read their instructions and compare versions. **Skill Sync** copies personal skills between Claude Code, Codex and the shared `.agents` folder on this computer. Sync on demand or automatically while Memento is open.

![Skill Sync copies 12 personal skills from Codex to Claude Code and the shared folder](docs/images/skills.gif)

### Organize your workspace

Star frequent projects, link multiple folders and keep versioned documents beside your sessions. Use **You & General** for preferences that apply across projects. Choose Light, Dark or System in **Settings → Appearance**.

<p align="center">
  <img src="docs/images/overview.png" width="49%" alt="Orbit project overview with open tasks and project knowledge">
  <img src="docs/images/documents.png" width="49%" alt="Orbit’s API migration guide with rollout steps and a request example">
</p>

## Data and privacy

Your library lives on your computer. No Memento account is required. Schedule daily backups, restore a previous backup or export memories as Markdown and JSON. Review agent connections and control access to handoffs and linked files.

AI jobs use one provider and one model, chosen in **Settings → AI**: Claude Code on your subscription (the default), or Anthropic, OpenAI or Google with your own API key. Claude Code and an Anthropic key both send to Anthropic. A key is kept only in the operating system's credential store and sent only to its own company. If the provider fails, the work waits. Memento never sends it to another company instead. When you change provider, later summaries and skill checks go to the new one. Conflict checks and sorting turn off until you turn them on again.

<details>
<summary>What data leaves my computer?</summary>

| Feature | What can leave your computer |
| --- | --- |
| Session summaries | The condensed transcript of each finished session goes to your provider, with the session's id, client, title, start time, folder path, project name and any titles already saved from it. When a session continues, the earlier summary and the end of the earlier part go too. New sessions are summarized automatically. Older ones when you ask or open them. |
| AI maintenance (opt-in) | Saved memories go to your provider: each new or changed memory with the closest ones, which can come from other projects. Complete memory text can be sent, with its title, kind, date and project name. Turning this on also checks what is already saved. New memories from a summary are compared with close ones in their own project before they are saved. |
| Automatic sorting (separate switch in AI modes) | Unsorted memories (title and first 600 characters), the project's section names and paths, and a few example titles go to your provider. |
| Skill checks (on by default) | For skills the local model is unsure about, your provider receives the skill's name and the first 8,000 characters of its file. At most 30 a day. `skills.haikuReview: false` in `config.json` turns this off. |
| Connection test | A fixed test message, only when you click **Test**. |
| Handoff status | GitHub receives the repository owner, name and PR number. You can disable these checks in Handoff permissions. |
| Updates and usage | Update checks contact GitHub. Optional daily reporting sends the app version and platform. Reporting is off by default. |

</details>

## Get started

1. **Install Memento.** Open [GitHub Releases](https://github.com/ngotrunghieu7579-netizen/memento/releases) and expand **Assets** for the newest release that includes your installer. Verify the download against its matching `.sha256` file before installing.
   - **Mac with Apple silicon** — Open the `.dmg` and drag Memento to Applications. macOS may block builds that Apple hasn’t notarized.
   - **Windows 11 x64** — Run the `.exe` installer. Windows may show a warning for unsigned builds.
2. **Connect an agent.** Open **Settings → Connected agents**. Review the proposed configuration changes and connect the client you use. Restart the client if prompted.

   <img src="docs/images/connected-agents.png" width="640" alt="Connected agents settings showing Codex, Cursor and Gemini CLI connected">

3. **Save a decision.** Ask your agent, “Remember that we use PostgreSQL in production and SQLite for local development. Save this in Memento.”
4. **Try another session or agent.** Ask, “Which databases does this project use? Check Memento.”

> [!IMPORTANT]
> **Coming from Kepler?** Install Memento manually. Older builds may miss updates. This is the same project under a new name. Keep your existing library in `%USERPROFILE%\Kepler`. The command and MCP server name remain `kepler`.

## Supported agents

| Client | What the connection provides |
| --- | --- |
| Claude (Claude Code) | Shared memory tools, a project briefing at session start and background summaries after capture |
| Claude (Claude Desktop) | Shared memory tools and chat summaries saved through MCP |
| Codex | Shared memory tools and session history with detected commits and pull requests |
| Cursor, GitHub Copilot, Gemini CLI, Antigravity and Zed | Access to the shared memory tools through MCP |

Automatic capture varies by client. You can disconnect individual clients in Settings. [Explore the tools and permissions](docs/app/core%20functionalities.md)

## Documentation

- [How Memento works](docs/app/core%20functionalities.md)
- [Project knowledge](docs/app/project-knowledge.md)
- [Conflicting memories](docs/app/conflicting-memories.md)
- [Superseded memories](docs/app/superseded-memories.md)
- [Release history](CHANGELOG.md)

## Development and support

Use Node 24 and pnpm 12. From the repository root, run `pnpm install` and `pnpm dev`. Development builds use a separate data directory. See the [development guide](docs/development.md) for testing and packaging.

[Report a bug](https://github.com/ngotrunghieu7579-netizen/memento/issues) · [Report a security issue privately](https://github.com/ngotrunghieu7579-netizen/memento/security) · [Change history](CHANGELOG.md) · [Contribution policy](CONTRIBUTING.md) · [AGPL-3.0](LICENSE)

Memento is independent of Anthropic and OpenAI. Geist and Geist Mono are distributed under the SIL Open Font License. Planet textures by [Solar System Scope](https://www.solarsystemscope.com/textures/) are licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Screenshots show sample data.
