# Memento architecture

The desktop opens on [All projects](../app/core%20functionalities.md). The Electron window and MCP server share the existing Kepler data directory. The executable command remains `kepler`. Theme and zoom live in the local Electron profile. See [development](../development.md) for current build and release instructions.

## Original architecture blueprint

Date: 2026-12-02
Status: blueprint, **Proposed** unless marked. The scaffold is built; its measured results are folded in below.

This is how Memento is put together. *What* it does is in [core functionalities](../app/core%20functionalities.md);

Each of the nine questions this page had to settle is marked **Settled** (needed before scaffolding) or **Decide at milestone N** (only the direction is set now).

## Decided by the user

- Electron + TypeScript everywhere. Local only for v1; nothing may block a later cloud version. *(Agreed)*
- **First beta = milestones 1–3:** the memory server, Claude Code hooks and summaries, and the app shell (List, Projects, Sessions, Settings, light and dark mode). The space (the 3D main screen) follows as milestone 4. *(Agreed 2026-12-02; the main screen redesigned 2026-12-04)*
- **Two halves: back end and renderer.** The back end is everything that isn't UI: database, search, background jobs, the MCP server and the `kepler` command. The renderer is the app's window. Electron's main process is a thin shell between them. *(Agreed 2026-12-02)*

## The picture

```
 Claude Code ──stdio──► kepler mcp ───────┐
   │ hooks                              │
   └──► kepler hook session-start/end ────┤        ┌───────────────────────────┐
                    │ spawns (detached) │        │ %USERPROFILE%\Kepler\       │
                    └──► kepler worker ───┼──────► │  kepler.db  (SQLite, WAL)   │
 Claude Desktop ─stdio─► kepler mcp ──────┤        │  projects\<slug>\*.md     │
                                        │        │  transcripts\*.jsonl      │
 Memento app (Electron)                   │        │  models\ backups\ logs\   │
   main process (thin shell)            │        │  config.json              │
     ├─ spawns ─► back-end host ────────┘        └───────────────────────────┘
     │            (utilityProcess: back end + worker loop + live updates)
     └─ window ─► renderer (React)  ◄── MessagePort RPC ──► back-end host
```

Every box on the left runs the **same back-end code**. Nothing talks to another process to reach the data; they all open the same SQLite file.

## 1. Scope of the first beta — Settled

Milestones 1–3 (above). "Complete" means:
- Every MCP tool in [core functionalities §1](../app/core%20functionalities.md) works from Claude Code and Claude Desktop.
- The Monday→Tuesday test passes automatically (§9) and by hand.
- The app shows, searches and fixes memory in List mode, Projects, Sessions and Settings, in light and dark.
- It installs with the Windows installer and works with the app closed.

## 2. Repo shape — Settled

A pnpm workspace with **two packages**, fewer than the spec's four, because the MCP server, hooks and worker are all thin entry points over the same code:

```
memento/
├─ packages/backend/            @kepler/backend: no Electron imports, ever
│  └─ src/
│     ├─ db/                    open, pragmas, migrations (SQL files)
│     ├─ ops/                   every operation, one place (§2.1)
│     ├─ ops-app-only/          delete forever, empty recycle, settings: never imported by mcp/
│     ├─ search/                FTS5, vectors, merge
│     ├─ jobs/                  queue, worker loop, lease, kick
│     ├─ capture/               capture_session handler and the backstop sweep
│     ├─ ai/                    ask(): the four providers, keys, limits
│     ├─ contradictions/        conflict candidates, judge and job
│     ├─ sorting/               AI sorting of unsorted memories
│     ├─ summarize/             summarize_session handler, prompt, comparison, headless claude runner
│     ├─ connect/               kepler connect / disconnect, the frozen copy
│     ├─ transcripts/           defensive Claude Code JSONL reader and condenser
│     ├─ hook/                  session-start, session-end and stop (fast path)
│     ├─ briefing/              briefing builder (hook fast path)
│     ├─ mcp/                   MCP server: registers tools from ops/
│     ├─ host/                  entry for the app's back-end process (RPC over MessagePort)
│     └─ cli/kepler.ts            the `kepler` command: mcp | hook | worker | model | connect | disconnect | import | doctor
├─ apps/desktop/                Electron app (electron-vite)
│  └─ src/
│     ├─ main/                  window, back-end host spawn, dialogs, font protocol, theme
│     ├─ preload/               hands the renderer its MessagePort; nothing else
│     └─ renderer/              React UI, tokens, screens
├─ docs/  fonts/ (git-ignored)
└─ package.json  pnpm-workspace.yaml  tsconfig.base.json  biome.json
```

One command, `kepler`, covers every entry point: `kepler mcp`, `kepler hook session-start`, `kepler hook session-end`, `kepler hook stop`, `kepler worker --drain`, `kepler model`, `kepler connect`, `kepler disconnect`, `kepler import`, `kepler doctor`. One path to put in every Claude config.

### 2.1 One operations layer (the parity rule)

The user's main rule is that Claude can do everything the user can. The way to keep that true is structural:
- Every action is one function in `ops/`, with a typed input schema (zod) and a **caller** (`claude-code`, `claude-desktop`, `user`, `summarizer`) that goes into history.
- **The MCP server registers its tools from `ops/`.** The app calls the same functions through the back-end host. A new op is available to both by default.
- **App-only actions live in `ops-app-only/`,** which the MCP server never imports. App-only by construction, not by remembering.
- The MCP server learns which client it's serving from the client name sent at connect time, and records it as the caller.
  - **Claude Code sends `claude-code`** (version `2.1.318`), measured 2026-12-02 from a real `claude -p` session against the dev build. It maps to caller `claude-code`.
  - **The MCP `instructions` field reaches the model verbatim in Claude Code** (Checkpoint A, 2.1.318, dev build). Memento registers **36 tools**, every tool in core functionalities §1 (37 since `project_list_ignored_paths`, 2026-12-04).
  - **Claude Desktop (measured 2026-12-03, Desktop 18.21953 MSIX):** it connects as `claude-ai` 0.1.0, which `KNOWN_CLIENTS` already maps to `claude-desktop`. Desktop's agent mode opens a second connection as `local-agent-mode-kepler` 1.0.0, which falls through to `claude-desktop` too.
  - **Desktop does not pass the MCP `instructions` field to the model.** Claude Code does. So in Desktop the guidance reaches Claude only through tool descriptions and the `## Using Memento` part of the `memory_briefing` result. Keep the key rules (call `memory_briefing` at the start, `session_save_summary` once per chat) in the tool descriptions.
  - **Desktop → Code works:** a summary saved with `session_save_summary` in a Desktop chat appeared in a fresh Claude Code session's `memory_briefing` for the project.
  - **This Claude Desktop install** (MSIX, version 18.21953) reads its config from `%LOCALAPPDATA%\Claude-Data\claude_<id>\claude_desktop_config.json`, not from the `Packages\...\LocalCache` path. The Connect button must write there.
  - As a fallback, the Connect buttons also set `KEPLER_CLIENT` (`claude-code` / `claude-desktop`) in each config's `env`, the same way they set the data folder. An unknown name uses `KEPLER_CLIENT`; with neither, the caller is `claude-desktop`, because Claude Code's config is always written with `KEPLER_CLIENT` set.

## 3. The shared store — Settled

- **Data folder:** `%USERPROFILE%\Kepler\` by default; every process resolves it as `KEPLER_DATA_DIR` env var first, then the default. *(Proposed in spec, unchanged)*
  - A relative `KEPLER_DATA_DIR` is refused: hooks run in each project's folder, so it would quietly give each project its own database.
  - A development build defaults to `<repo>\.dev-data` instead (the app when not packaged; `kepler` when run from a checkout), and the dev app refuses `KEPLER_DATA_DIR` pointing at the real folder. A dev build may carry a newer migration and must never touch real memories.
- **SQLite via `better-sqlite3`**, WAL mode, `busy_timeout` ~5 s, foreign keys on. Many readers and one writer at a time across all processes; writes are short.
- **Migrations:** numbered SQL files; the schema version lives in `PRAGMA user_version`.
  - Whoever opens a database older than its code migrates it, inside one exclusive transaction, so two processes can't both migrate.
  - **A process older than the database** (Claude Desktop often keeps an old MCP process alive after an update) opens it **read-only** and answers writes with "Memento was updated since this was started: restart Claude Desktop or Claude Code so it uses the new version". It never writes with an old schema.
  - Because such a process may already have been running when the schema moved, **every write transaction re-checks `user_version` first** (a cheap pragma), not only the open.
  - Migrations add rather than rename where possible, so reads from an old process keep working.
- **Vectors:** the `sqlite-vec` extension, loaded into the same connection.
- **Project documents are real files** under `projects/<slug>/`. The **file is the current version**; earlier versions are stored in the database (`doc_version`: full text, hash, who, when). A version is recorded on every write through Memento, and when re-indexing finds an outside edit (caller "outside editor").
  - **Before every write** Memento hashes the file on disk. If it differs from the last recorded version, the outside edit is saved as a version first. So an edit made in another editor is never overwritten without trace, even with the app closed. Deleted documents go to a real `projects/<slug>/.recycle/` folder.
- **Where a memory came from** (enhanced memory, migrations 0014-0019): each memory version records its change kind and session. `link_event` is the append-only log of every reference added to or removed from a memory, with the target's version when it was recorded. `session_skill` holds the skills a Claude Code session used, `session_call` the tool calls of a captured session that wrote a memory version (the proof for automatic attribution), `session_commit` the commits and PRs a Claude Code or Codex session made, and `session_briefing` the exact briefing a session received. `memory_file` (migration 0031) lists the files a memory relies on, apart from its evidence: the fingerprint it was last checked against and what the worker's `check_files` job found since. That job is the only code that reads a large one, and only under a current grant or when the user named the file. `<data>\live-sessions\<claude pid>\<session id>.json` tells the MCP server which Claude Code session runs in its parent `claude.exe`: the session-start hook writes it, and the folders of ended processes are swept.
- **Settings** live in `config.json` (`ai.provider`, `ai.model`, `ai.upkeep`, `ai.callsPerDay`; `summarizer.idleHours`, `maxChars`, `backlogGapSeconds`, `timeoutMs`, `claudePath`), read defensively with defaults, no zod, so hooks can load it. An older `summarizer.model` is the starting value of `ai.model` until one is chosen.
- **API keys** *(Agreed 2026-12-22, replacing "no API key" of 2026-12-03)* live only in the operating system's credential store (service `Memento`, through `@napi-rs/keyring`). Never in `config.json`, the database, logs, backups, exports, errors or MCP replies. Environment keys are ignored. The default, Claude Code, uses its own sign-in and needs no key.

### Native modules: one build for every runtime

Checked on 2026-12-02:
- `better-sqlite3` 13 ships one prebuilt Windows binary on Node's stable native API (N-API), not one per runtime. The same file should load in system Node 24 and in Electron 45, so **no electron-rebuild and no second runtime build.**
- `@napi-rs/keyring` is N-API too.
- `sqlite-vec` is a SQLite extension (a DLL), not a Node module.

**Proven by the scaffold (2026-12-02):** `kepler doctor` loads all three under system Node 24.13.1 and under Electron 45.5.0's Node 24.22.3 (`ELECTRON_RUN_AS_NODE=1`), and the back-end host loads them inside the utilityProcess. SQLite 3.54.1, sqlite-vec v0.1.9, keyring round-trip ok. No rebuild step. pnpm only had to approve esbuild's install script.

**Not yet checked:** the embedding stack (`onnxruntime-node`, and `sharp`, which `@huggingface/transformers` pulls in). Add them to `kepler doctor` at milestone 1 and check them the same way.

## 4. How Claude reaches it — Settled; the installer's runtime Proposed at milestone 3, for the user to decide

- **Until the installer exists (as built in milestone 2):** `kepler connect` makes a **frozen copy** of the back end and the Claude configs run that copy: `node %USERPROFILE%\Kepler\app\<yyyyMMdd-HHmmss>-<sha7>\dist\kepler.js mcp` (and `hook …`) with system Node 24. *(Agreed 2026-12-03)*
  - **Why a copy:** a branch build must not touch real data until connect is run again, and a running Claude Desktop `kepler mcp` locks its `.node` files on Windows, so a copy can't be updated in place.
  - **How:** `pnpm --filter @kepler/backend deploy --prod --legacy --ignore-scripts <dir>` (the plain form fails with `ERR_PNPM_IGNORED_BUILDS`), then runs `kepler doctor` on the copy and stops if it doesn't start. The copy is about 500 MB. `pnpm build` must have run first.
  - **Refreshing:** running `kepler connect` again redeploys to a **new** stamped folder and repoints the configs. "No change" only happens when the copy path is the same.
  - **Pruning old copies:** keeps the newest 2, any copy a config still refers to, and anything younger than 7 days. It never deletes a copy whose `.node` file is loaded by a running process, or in which any file is open (checked by trying to rename the folder).
  - **Writing configs:** connect shows a diff and asks y/n, re-reads the config just before writing and aborts if it changed since the diff, and gives every backup a unique name. Claude Code gets a plugin (`kepler@kepler`, from a local marketplace in `<data>\claude-plugin\`) installed through `claude plugin`, and connect removes the hooks in `~/.claude/settings.json` and the `claude mcp` entry the app wrote before the plugin (2026-12-05, spec §6.4); Claude Desktop's config is edited directly.
  - **Data folder:** connect always wires the real `%USERPROFILE%\Kepler`, never the development fallback. `devCheckoutDataDir` returns null from inside the frozen copy, so the dev-data guard needs no change.
- **From the installer (milestone 3, built 2026-12-04):** the Claude configs run the installed copy **in place** with **Electron's own runtime**: `ELECTRON_RUN_AS_NODE=1 "<install>\Memento.exe" "<install>\resources\kepler\kepler.js" mcp` (and `hook …`). No Node install is needed. *(Proposed, for the user to decide: the measurement below met the rule only on a quiet PC)*
  - **Setting the variable:** the MCP entries (Claude Code, Claude Desktop) carry it in their `env`; the hook commands carry it as a prefix, `ELECTRON_RUN_AS_NODE=1 "…Memento.exe" "…kepler.js" hook session-start …`. Claude Code runs hooks in Git Bash on Windows, which understands the prefix. The old `"node" "kepler.js"` hook form was already Git Bash syntax (PowerShell would not parse it either). On a PC where Claude Code falls back to PowerShell for hooks, the hooks would fail quietly (no briefing). Connecting Claude Code warns when Git Bash is not found (found as Claude Code finds it: `CLAUDE_CODE_GIT_BASH_PATH`, else `bin\bash.exe` of the Git whose `git.exe` is on PATH); the warning is in `kepler connect`'s output and in the app's plan (`warnings`). Nothing more is done in v1.
  - **No frozen copy for the installed app.** The installed path is stable, so the configs never change on an update. **Tested 2026-12-04:** with an installed-path `Kepler.exe kepler.js mcp` running (its `.node` files loaded), a silent re-run of the installer (`/S`) ended that process (exit code 1, after 11 s) and replaced the folder with exit code 0: the file lock that made the dev copy necessary does not block the installer, because the installer stops running `Kepler.exe` processes. **Not tested:** whether Claude Desktop starts a new `kepler mcp` by itself afterwards; assume the user restarts Claude Desktop after an update (the README says so; §10 In-app updates). Claude Code starts a fresh `kepler mcp` per session. The dev route (`kepler connect` from a checkout, frozen copy under `<data>\app\`) stays for development.
  - **Who passes what:** main starts the back-end host with `KEPLER_APP_EXE` (its own `Memento.exe`) only when packaged; the host's Connect target is then `{ keplerJs: beside host.js, nodeExe: KEPLER_APP_EXE, electronAsNode: true }`. A development run has no `KEPLER_APP_EXE` and uses a Node found on the PC, as before. `kepler connect` run as `Memento.exe kepler.js connect …` from the installed app connects in place too.
- **Claude Desktop is connected by editing its config file**, not a `.mcpb` Desktop Extension: the same `kepler mcp` entry as Claude Code, one thing to keep up to date. The Connect button detects the Store (MSIX) install and writes where that install reads.
- **Hook fast path:** `kepler hook session-start` imports only the database and the briefing builder: no MCP SDK, no embedding model, no zod-heavy code. The `kepler` bundle is split so each subcommand loads only what it needs. Target under 300 ms, measured. A test over the build's metafile fails if the hook chunk ever imports `ops/`, `mcp/`, zod or the MCP SDK.
- **Measured 2026-12-02** (stub briefing, 2,000 memories, 20 runs each, spawn to exit):

  | Runtime | Median | Slowest | First run |
  |---|---|---|---|
  | System Node 24.13.1 | 75 ms | 89 ms | 75 ms |
  | Electron 45.5.0, `ELECTRON_RUN_AS_NODE=1` | 73 ms | 146 ms | 146 ms |

  That was a stub briefing, so it left the question open.
- **Measured again 2026-12-04 for the installer decision** (the real `kepler hook session-start` on a temporary store of 2,000 memories, every third one pinned (667); 20 runs per runtime per batch, the two runtimes alternating, spawn to exit; p95 is the 19th fastest of 20). `apps/desktop/scripts/measure-hook-runtime.mjs` repeats it: it seeds such a store itself through `kepler mcp`, measures, and deletes the store. Spawn to exit leaves out Git Bash's own start-up, which every real hook pays on top, under either runtime. Eight batches, because the PC was not quiet for all of them:

  | Batch | Where | System Node 24.13.1 p50 / p95 | Electron 45.5.0, `ELECTRON_RUN_AS_NODE=1` p50 / p95 |
  |---|---|---|---|
  | 1 (first, cold: Electron's first run 366 ms) | `release\win-unpacked` | 105 / 213 ms | 87 / 231 ms |
  | 2 | same | 100 / 114 ms | 88 / 101 ms |
  | 3 | same | 97 / 124 ms | 86 / 116 ms |
  | 4 (just after installing; the PC was busy) | installed | 337 / 633 ms | 314 / 836 ms |
  | 5 (still busy) | installed | 141 / 256 ms | 123 / 428 ms |
  | 6 | installed | 103 / 155 ms | 89 / 118 ms |
  | 7 | installed | 95 / 103 ms | 84 / 98 ms |
  | 8 | installed | 95 / 114 ms | 85 / 97 ms |

  - **What the rule says.** The task's rule was: Electron's runtime if its p95 is under 300 ms, else system Node. It held **only on a quiet PC**. In the five quiet batches (2, 3, 6, 7, 8) Electron's p95 was 97 to 118 ms, below Node's. In the three noisy ones (1, cold; 4 and 5, busy just after installing) Electron's p95 was **worse than Node's every time**: 231 against 213 ms, 836 against 633 ms, and 428 against 256 ms. In batch 5 only Electron went over 300 ms. So under load Electron's tail is worse, not just the PC's.
  - **Proposed: Electron's own runtime anyway, for the user to decide.** For it: its p50 is 10 to 23 ms lower than Node's in every batch, including the busy ones; no Node install is needed on the PC; and even the worst tail measured (836 ms) is well under 1.5 s, Claude Code's tightest hook budget (SessionEnd's), so a briefing that comes a few hundred ms late on a busy PC still comes. Against it: the rule as written is not met under load, and Git Bash's start-up comes on top for both. The cold first run of a freshly built or installed copy was about 350 ms.
  - **Switching to system Node** is one place: `connectTargetFor` in `host/node-exe.ts`, plus the `Node 24 needed` check in first run that this route needs. Not built while the choice is open.

## 5. Background work — Settled

- **Jobs are rows** in a `job` table: kind, payload, status, attempts, run-after time, priority, lease. Nothing is lost if a process dies.
- **Kinds and priorities (milestone 2):** workers claim by priority, then `run_after`, then id. `capture_session` is 30, `summarize_session` 20, embed jobs 10, a backlog `summarize_session` 5, `check_conflicts` 4 (1 for the catch-up when AI checks are turned on), and `sort_memories` and `review_skill` 3. A large embed backlog therefore can't delay a summary. A backlog job is `{sessionId, backlog:true}`; a summarize-on-open job is `{sessionId}` and runs at 20.
- **`waitUntil`:** a `JobHandler` may return `{ waitUntil: Date }`. The queue moves `run_after` without counting an attempt, and the worker skips that kind for the rest of the drain. AI jobs use it when the provider isn't ready (a usage limit, a missing or signed-out `claude`, no key, offline and so on) or the daily limit is reached, and the summarizer also for the gap between backlog sessions. A provider that isn't ready blocks further AI calls until then.
- **Linger:** after the queue is empty the worker stays alive, keeping its lease, for up to 10 minutes while a job is due (`KEPLER_WORKER_LINGER_MS` overrides it; the tests use 0). A paced backlog therefore runs in one process instead of waiting for the next hook.
- **Sweep:** each drain starts with the backstop sweep (at most every 15 minutes, `meta.last_sweep_at`). The session-start hook starts a worker when a job is due or the last sweep is over an hour old.
- **The detached worker must outlive Claude Code.** **Verified 2026-12-02** with Claude Code 2.1.318: the session-end hook starts `kepler worker --drain` detached (`detached: true`, `windowsHide`, `unref`); the worker slept 10 s and then wrote its marker,
  - after `claude -p` exited in a terminal that stayed open (twice), and
  - after `claude -p` ran in its own console window that closed the moment Claude exited.

  Not tested: killing the terminal *during* a session, before SessionEnd fires. That case is the backstop sweep's job. The fallback still holds: nothing is lost, because jobs stay queued and are drained by the next `session-start` hook (which spawns the worker again), the app, or the next sweep.
- **One worker at a time** through a lease row with an expiry that the worker keeps renewing; a crashed worker's lease simply runs out. No lock files.
- **`kepler worker --drain`** claims jobs until none are runnable (and none is due within the linger window), then exits. The session-end hook starts it **detached** and returns at once.
- **In the app,** the back-end host runs the same loop on a timer and whenever something is queued.
- Failed jobs retry with growing gaps, then stop at "failed" for the user to retry.
- **Re-summarizing and retrying jobs are app-only**, because they spend the user's subscription allowance or key, or manage the queue. Claude can rewrite a summary directly instead (`session_update`).

### 5.0 The AI connection — Agreed 2026-12-22

[Design](../specs/2026-12-22-ai-maintenance-design.md). Every AI job goes through `ai/ask.ts`: one provider and one model for all of them, one call without tools, a JSON reply that the feature checks in code. It never falls back to another provider.

| Provider | How |
|---|---|
| Claude Code (default) | A locked-down `claude -p` on the subscription (§5.1) |
| Anthropic, OpenAI, Google | The official SDK with the user's key. OpenAI and Google calls set `store: false`. Only expected headers leave, and only to the company's own address |

- **Jobs:** `summarize_session` (and the comparison of its new memories), `check_conflicts`, `sort_memories`, `review_skill`. Settings' **Test** is one more call.
- **Upkeep switch:** `check_conflicts`, `sort_memories` and the comparison run only with `ai.upkeep` set to the provider in use. `meta.conflict_model` (`ai` or `off`) mirrors it, because database triggers queue the work. Summaries and skill checks don't use the switch.
- **Limits:** `ai.callsPerDay` (200, 1 to 5,000, or none) counts conflicts, sorting and skills. Summaries, their comparison and the test are not counted.
- **Records:** one `network.log` line and one `ai_run` row (task, provider, model, outcome, token counts) for each call that reached a model, never memory text. A call that found the AI not ready has no row. Migration 0026.

### 5.1 Claude Code runs

The spike below is a record from 2026-12-03, when the summarizer still used Memento's tools. **As built** describes the run today.

**Checked 2026-12-03** with Claude Code 2.1.335 (`claude.exe`), signed in with the user's subscription (OAuth, no API key: `apiKeySource: "none"` in the init event). Milestone 2 plan, Task 1. Data folder, MCP config and settings were temporary; nothing under the real `~/.claude/settings.json`, `~/.claude.json` or `%USERPROFILE%\Kepler` was edited.

**The command works as planned** (the spike's form; the built command is below). Exit code 0, about 4 to 5 s for a one-tool prompt, about 0.3 cent.

```
claude -p --model haiku --strict-mcp-config --mcp-config <m.json> --settings <s.json> --tools "" --allowedTools mcp__kepler__memory_save,mcp__kepler__memory_search,mcp__kepler__memory_link --permission-mode dontAsk --no-session-persistence --output-format json
```

- `m.json` is `{"mcpServers":{"kepler":{"command":"node","args":["<kepler.js>","mcp"],"env":{"KEPLER_DATA_DIR":"<dir>"}}}}`. `s.json` is `{"disableAllHooks":true}`. Forward slashes in paths are fine on Windows.
- **Give the prompt on stdin and always end it** (`child.stdin.end(prompt)`). With stdin left open and empty, Claude waits 3 s and prints a warning. A prompt as a positional argument also works, but `--tools` and `--allowedTools` take several values, so keep the prompt away from them.
- The model alias `haiku` resolved to `claude-haiku-5-5`. It is in `modelUsage` of the result.
- `--output-format json` prints one object: `result` (the final text), `is_error`, `subtype`, `terminal_reason`, `session_id`, `num_turns`, `total_cost_usd`, `usage`, `permission_denials` (tool name and input of each refused call), and `api_error` and `api_error_status` when the API failed.

| Check | Result |
|---|---|
| `--tools ""` | Removes every built-in tool. The init event lists only `mcp__kepler__*` tools. A model that tries `Bash` gets "No such tool available". |
| `--allowedTools` with MCP names | Works. `mcp__kepler__memory_search` ran. |
| `--permission-mode dontAsk` | A Memento tool that is not on the allowlist (`mcp__kepler__memory_forget`) is refused ("denied because Claude Code is running in don't ask mode") and appears in `permission_denials`. So the allowlist is enforced, but all 36 Memento tools are still *listed* to the model. Summarizer mode in the MCP server (only four tools registered) is the stronger guard, as planned. |
| `--no-session-persistence` | Works. No `<id>.jsonl` is written. An empty `memory\` folder is still created under `~\.claude\projects\<cwd-slug>\`. The sweep must not take that folder as a session. |
| `--system-prompt "<text>"` | Works on OAuth. Cuts the input from 14.3k to 11.1k tokens. |
| `--setting-sources project,local` | Works on OAuth. Together with `--system-prompt`, input falls to 9.4k tokens, because the user's output style ("Explanatory" adds Insight boxes to every reply), plugins and skills are no longer loaded. Optional hardening. Add both. |

**As built (2026-12-22).** `ai/claude-code.ts` runs one `claude -p` per call:

- No tools and no MCP server: an empty `--mcp-config`, `--strict-mcp-config`, `--tools ""`. The summarizer mode of the MCP server is gone, and Memento saves what the model returns.
- `--setting-sources project,local`, `disableAllHooks`, `--no-session-persistence`, `--permission-mode dontAsk`, and a system prompt that carries the JSON schema.
- The prompt goes on stdin and is ended; a transcript is fenced in it as data.
- Every run starts in `<data>\ai`, which capture and the sweep skip (`capture/own-runs.ts`, which also skips the folders older versions used).
- The billing variables (`ANTHROPIC_API_KEY` and the like) are removed, so the subscription is used.
- The program is `claude.exe` spawned directly (`shell: false`, `windowsHide`). A `.cmd` install is refused; set `summarizer.claudePath` to `claude.exe`. `KEPLER_CLAUDE_BIN` overrides everything and, if it points at nothing, resolves to "not found", never to the real `claude`.
- Outcomes are classified on `is_error`, the exit code and `api_error` (`no_credential` means not logged in); a usage limit is matched by text, with a 1 h wait when no reset time is given. The usage-limit shape is still unverified against a real limit.
- A run is stopped with `taskkill /T /F` when its time is up (summaries: `summarizer.timeoutMs`, 10 minutes). Runs are logged to `logs\ai.log`, summary outcomes to `logs\summarizer.log`.

**Tool names (spike record; today's run has no tools).** `mcp__<server key in mcp-config>__<tool>`: `mcp__kepler__memory_save`, `mcp__kepler__memory_search`, `mcp__kepler__memory_link`, and later `mcp__kepler__session_write_summary`. The key is `kepler` only because the generated config says so. The built-in `ToolSearch` tool is not present with `--tools ""`, so Kepler tools are called directly.

**Hooks stay silent with `{"disableAllHooks":true}` in `--settings`.**

- Test A (project hooks): a temporary directory with `.claude/settings.json` that runs a marker-writing command on `SessionStart`, `UserPromptSubmit`, `Stop` and `SessionEnd`. Run `claude -p` there: without the flag, 4 markers were written (`--no-session-persistence` does **not** stop hooks). With `--settings {"disableAllHooks":true}`: no marker file at all.
- Test B (the user's own plugin hooks): the user's real superpowers `SessionStart` hook ran in a plain run (a `hook_success` / `SessionStart:startup` entry in its transcript) and did not run with the flag.
- Not tested directly: a hook written into the real user `~/.claude/settings.json` (by ruling). Test B is the same code path for user-scope plugin hooks.
- The `-p` run's `SessionStart` has `source: "startup"` and `SessionEnd` has `reason: "other"`. The hook input also has `transcript_path`, `cwd` and `session_id`.
- So the guard layers stay as planned. Layer 1 (`--no-session-persistence`) does not silence hooks, and layer 2 (`disableAllHooks`) does. `KEPLER_SUMMARIZER=1` is passed down to hooks, because the child inherits the environment.

**Failures.** All exit with code 1, print the JSON result on **stdout** (nothing useful on stderr), and have `subtype: "success"` (so don't test `subtype`). Test `is_error` and the exit code.

| Case | `result` | Other fields |
|---|---|---|
| Not logged in (`CLAUDE_CONFIG_DIR=<empty dir>`) | `Not logged in · Please run /login` | `is_error: true`, `api_error: "no_credential"`, `terminal_reason: "api_error"`, `api_error_status: null`, 0.16 s, cost 0 |
| Bad model name | `There's an issue with the selected model (not-a-model). It may not exist or you may not have access to it.` | `is_error: true`, `api_error_status: 404`, `terminal_reason: "api_error"` |
| `claude` not found | no process: `spawn` emits `ENOENT` | |
| Usage limit | **Not verified** (not provoked, by ruling). | See below. |

- Usage limit: the binary contains the strings "usage limit reached", "you have reached your weekly usage limit" and an `api_error` value `"rate_limit"`, so expect `is_error: true`, exit 1 and a `result` that matches `/limit reached|usage limit|resets/i`. Classify by `api_error === "rate_limit"` **or** that pattern. If the text has no parseable reset time, wait 1 h, as planned. It is unclear whether `--output-format json` carries a reset time.
- A reset time does exist in `--output-format stream-json --verbose`: a `rate_limit_event` line with `rate_limit_info.resetsAt` (epoch seconds) and `rateLimitType` (`five_hour`, `seven_day`), plus a utilization for each window. Switching to stream-json is an option if the 1 h guess turns out to be too crude. Verified shape, status `allowed`: `{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","resetsAt":1796335800,"rateLimitType":"five_hour",...}}`.
- An unfinished call with exit 0 and nothing saved looks like a normal success: check the database, not the result.

**The program on Windows.**

- `where claude` returns one line, `C:\Users\<you>\.local\bin\claude.exe` (native install; `Get-Command` says `Application`). No `.cmd` shim is there.
- Spawn it directly: `spawn(exe, args, { cwd, windowsHide: true, stdio: ["pipe","pipe","pipe"], env })`, no shell. The empty argument after `--tools` survives.
- Node 24 refuses a `.cmd` or `.bat` without a shell (`spawn` fails with `EINVAL`), so when only a `.cmd` shim is found (an npm install), spawn through `cmd.exe /d /s /c` with careful quoting, or use `shell: true`, and quote `""` yourself. Prefer `.exe` when both exist.
- **Time-out:** `taskkill /PID <pid> /T /F` after 10 min. Checked: the `claude` process and its child `node kepler.js mcp` were both gone afterwards (`claude` exits with code 1 when killed).

**Resume.** `claude -p --resume <id>`: **same `session_id`, same file**, appended (36 lines, then 50 lines, in the same `<id>.jsonl`). The hook's `source` is `resume` (the first run's was `startup`) and it carries `seconds_since_last_response`, `context_tokens` and `prompt_cache_likely_expired`. An ended and resumed session therefore fires `SessionEnd` and `SessionStart` again with the same id, so the capture must re-copy when the source grows (as planned). Not tested: the other sources `clear`, `compact` and `fork`.

**Transcript format** (a `-p` run and twelve real sessions of this project, 2.1.318 to 2.1.335):

- Path: `~\.claude\projects\<cwd with every non-alphanumeric character as "-">\<sessionId>.jsonl`. Next to it: `<sessionId>\` with `subagents\agent-<id>.jsonl`, `agent-<id>.meta.json`, sometimes `prefix.json`, `tool-results\` and `custom-title.json`; and `<id>.desktop-released.json` (`{"v":1,"releasedAt":...,"reason":"delete"}`) when Claude Desktop released the session.
- One JSON object per line, never a broken line in the real files, but the last line can be cut off while Claude is writing, so the reader must skip bad lines.
- `type: "user"` and `"assistant"` hold the conversation. Both have `message`, `uuid`, `parentUuid`, `timestamp` (ISO), `cwd`, `sessionId`, `isSidechain`, `version`, `gitBranch`, `entrypoint`. Across 2,233 entries none lacked `cwd`, `sessionId`, `timestamp` or `isSidechain`.
- `message.content` of a **user** entry is a **string** (a typed prompt) or an array of blocks. Of an **assistant** entry it is an array, usually with **one block per entry** (a thinking block, a text block and each tool call are separate entries).
- Block kinds: `text`, `thinking` (usually empty, with a `signature`), `tool_use` (`id`, `name`, `input`), `tool_result` (`tool_use_id`, `content` as a string **or** an array of `text` / `tool_reference` / `image` blocks, `is_error`). Also seen, to be skipped: `image`, `tool_addition`, `tool_removal`, `server_tool_use`, `advisor_tool_result`.
- A user entry with a `tool_result` has the tool's raw output in a top-level `toolUseResult` too. Don't use it.
- Skip user entries with `isMeta: true` (injected text, 87 of 2,233 here) and keep in mind `isCompactSummary: true` (the summary after `/compact`, 3 here).
- **`isSidechain: true` was only found in `<id>\subagents\agent-*.jsonl`** (with an `agentId` and the parent's `sessionId`), never in the main file. The reader must still skip such entries wherever they appear.
- Titles: `{"type":"ai-title","aiTitle":...}` is written many times, **the last one wins**. Sessions the user renamed have `{"type":"custom-title","customTitle":...}` and `{"type":"agent-name","agentName":...}` instead. A rename should win over the `ai-title`. `<id>\custom-title.json` also exists.
- Other types to skip: `attachment` (hook output, environment, `output_style`, ...), `queue-operation`, `last-prompt`, `file-history-snapshot`, `file-history-delta`, `api-request`, `api-request-blob`, `api-request-shape`, `session-owner`, `bridge-session`, `derived-from`, `data-flow-records`, `atis-latch`, `tools-used`, `mode`, `cost-state`, `system`, `relocated`, `pr-link`, `isolation-latch`. Unknown types must be skipped, not an error. These make up about two thirds of the lines.
- A hello-world `-p` session is 133 KB for 36 lines (the `api-request` and `attachment` entries are large), so the condenser must never feed raw lines onward.

**Fixtures** (`packages/backend/test/fixtures/transcripts/`, built from real entries of this project, then anonymised: text replaced, tool inputs and results replaced by neutral values, ids remapped, `cwd` `C:\Work\demo-project`; structure, entry types and block kinds kept):

| File | What it covers |
|---|---|
| `short.jsonl` | 31 lines: a user prompt as a string, thinking, 2 `tool_use` and 2 `tool_result` (one with a `tool_reference` block, one with `mcp__kepler__memory_save`), noise entries, two `ai-title` entries (last wins). Session id `1111…`. |
| `tools-sidechain.jsonl` | 81 lines: 14 `tool_use` and 13 `tool_result` blocks (one long result, to test cutting), an `isMeta` entry, 8 `isSidechain: true` entries with an `agentId` (own uuids and texts, "Subagent message 1 …"), 8 `ai-title` entries (last wins), then a `custom-title` and an `agent-name` entry (a rename, which must win over the `ai-title`). Session id `2222…`. The sidechain entries are real subagent entries placed in the main file, as the reader has to handle them wherever they are. |
| `broken-line.jsonl` | `short.jsonl` with a half line in the middle, a line that is not JSON, a blank line, and a last line cut off with no newline. Session id `3333…`. |

**Frozen copy.** `pnpm --filter @kepler/backend deploy --prod --legacy <dir>` has the flags in pnpm 12.25.1 (`--prod`, `--legacy`), but **fails** with `ERR_PNPM_IGNORED_BUILDS` ("Ignored build scripts: onnxruntime-node, protobufjs") because the workspace's `allowBuilds` lists only esbuild. The working command:

```
pnpm --filter @kepler/backend deploy --prod --legacy --ignore-scripts <dir>
```

- Run from the repo root; `<dir>` must not exist. It takes 3 s with a warm store and makes a 524 MB folder (`dist`, `node_modules`, plus `src`, `test` and `scripts` that the copy doesn't need). `node_modules` is self-contained: each package's real path is inside `<dir>`.
- `KEPLER_DATA_DIR=<tmp> node <dir>\dist\kepler.js doctor` passes with exit 0: SQLite 3.54.1, sqlite-vec v0.1.9, keyring ok, embedding ok, and "Model: not downloaded".
- The build scripts are not needed: `better-sqlite3` and `sqlite-vec` load without them. `kepler connect` passes `--ignore-scripts` (as built, §4).


### 5.2 The skill library — Proposed 2026-12-14

Details and decisions are in the [skill library design](../specs/2026-12-14-skill-library-design.md); this is how it fits the processes.

- **The watcher and the timer run in the app's back-end host, not in a worker.** `packages/backend/src/skills/watch.ts` watches each skill folder (`fs.watch`, shaped like the document watcher: a 2-second debounce per source, dot paths such as `.in_use` ignored, a restart with growing gaps when a watched folder disappears) plus the plugin lists that say which plugins are installed. `host/host.ts` also runs a stat-only rescan of every source every **5 minutes** (`SKILL_SCAN_EVERY_MS`) and one sync 10 seconds after it starts. One scan runs per source at a time; a trigger during a scan asks for one more, so a watcher event and the timer never race. With the app closed nothing watches; the next start catches up.
- **The sync writes in one transaction per changed source** (`skills/sync.ts`): skills, installs, versions and the jobs for new or changed text. An unchanged scan writes nothing, so it adds no `change_log` row, no job and does not start a worker. The host asks for the worker only after a sync that queued jobs.
- **Two job kinds:** `embed_skill` (priority 10) writes the vector and the model's category; `review_skill` (priority 3) asks the chosen AI model about the uncertain ones. A skill job that cannot run (no model; reviews off, paused, Claude not ready or the day's cap reached) is excluded from the kick and the drain (`jobs/skill-rules.ts`), so a waiting job never starts a worker every 2 seconds, and the app's status counts it as held back (`heldSkillJobs`), not waiting. Skill jobs run at a lower process priority than captures and summaries.
- **Storage:** migration `0008_skills.sql`: `skill`, `skill_version` (append-only), `skill_install`, `skill_fts` and `skill_vec`, with `change_log` triggers on `skill` and `skill_install` so the app updates live.
- **Operations:** `ops/skills.ts` (list, get, search, set category, stats) is shared by the app and the MCP tools; `ops-app-only/skills.ts` (rescan now, sort all again, archive, restore, delete forever) is not reachable from the MCP server. `kepler skills sync|list` calls `skills/` directly.

## 6. Search — Direction set; model chosen

- FTS5 for exact words, `sqlite-vec` for meaning, merged by reciprocal-rank fusion, with boosts for pinned, recent and current project. *(spec §5.4)*
- **Keyword search ships first in milestone 1**; vectors join in the same milestone. *(Done: search is hybrid, and falls back to keywords when the model isn't there.)*
- **Embeddings:** `@huggingface/transformers` (runs on `onnxruntime-node`) in the worker. The MCP process loads it lazily (on a save or a meaning search). The app host does not load it in milestone 1: its saves check titles only, and a detached worker embeds them. Hooks never load it.
- **Model (Agreed 2026-12-03):** `Xenova/paraphrase-multilingual-MiniLM-L12-v2`, `q8` weights (~129 MB), 384 dimensions, mean pooling plus normalize, no query/passage prefixes. Pinned `@huggingface/transformers` 4.3.2.
  - **Test set:** 20 synthetic mixed Vietnamese/English notes and 10 paraphrase or cross-language queries (`packages/backend/scripts/spike-samples.json`, run with `scripts/embed-spike.ts --dtype q8`).
  - **Recall@5:**

    | Model | fp32 | q8 |
    |---|---|---|
    | MiniLM-L12 | 1.00 | 1.00 |
    | multilingual-e5-small | 0.70 | 0.60 |

  - **Embed time:** about 6–8 ms per embed for both models.
  - **Download is explicit:** `kepler model download` asks y/n (`--yes` skips the question), stores the model in `<data folder>\models`, and logs to `logs\network.log`. Nothing downloads on its own; without the model, search stays on keywords.
  - **Milestone 3 must-dos:** backups must not use `VACUUM INTO` (it renumbers memory rowids and orphans `memory_vec`); use the SQLite backup API. A truncated or corrupt model counts as "present" (`isModelPresent` checks that files exist) and `kepler model download` says "already downloaded", so M3 needs a repair path (verify size or hash, `--force`).
  - **Duplicate threshold 0.88** (cosine similarity), measured on the real model: paraphrase pairs 0.77–0.95, same-topic different-fact pairs up to 0.85, unrelated pairs 0.01–0.33. Session summaries are never duplicate candidates.
  - **Vector-hit floor 0.25** (`MIN_SIMILARITY`): a meaning hit below it is dropped, because the nearest-neighbour search always returns its k results.
  - **Timings:** `kepler hook session-start` with 2,000 memories, median 90 ms (11 runs, system Node 24.13.1, slowest 96 ms), against the 300 ms target. The hook never loads `@huggingface/transformers` (`test/fast-path.test.ts`).
  - **Doctor:** `kepler doctor` loads the stack under Node 24 and under Electron 45 (`ELECTRON_RUN_AS_NODE=1`). onnxruntime-node's install script is not needed and stays unapproved.

## 7. Live updates — Settled

- **Triggers** on the memory, link, project, session and document tables write a row to `change_log` (table, id, operation, time) on every change, from any process.
- The back-end host checks the **highest `change_log` id** about every 300 ms (one indexed read). When it has grown, it reads the new rows and pushes events to the renderer.
  - This catches every writer: other processes *and* the host's own writes (app edits, the in-app worker).
  - `PRAGMA data_version` alone would miss the host's own writes, because it only moves when another connection commits.
- Old `change_log` rows are pruned after a day.
- **Outside edits to project documents** are folded in by the back-end host, not by a trigger, because a file changed in another editor writes no database row by itself:
  - The host watches `<data>\projects` (`packages/backend/src/docs/watch.ts`: `fs.watch`, recursive). Events are debounced for 400 ms per project, and names that start with a dot (`.recycle`, the temporary file of an atomic write) are ignored.
  - A changed project is re-indexed in the host process (`packages/backend/src/ops-app-only/docs.ts`). Each Markdown file is compared with its last recorded hash without taking a lock. Only if something differs is a write transaction taken, and every file is read again inside it, so a write by another process that was half done on the first look is not mistaken for an outside edit. A new file becomes a document and a changed one gets a version by "outside editor". The re-index writes through the same tables, so the change log reports it like any other write.
  - The same re-index runs once 3 seconds after the host starts, and before the Documents view lists a project's documents or reads a document's current text. So a missed watch event, or an edit made while the app was closed, shows up the next time the view is used.
  - `doc_write` with an `expected_version` is guarded: if the document is at another version, nothing is written and the call answers `changed_elsewhere` (`details.current` says what the document is now, or null if it is gone). Version 0 means the document must not exist yet. The editor in the app uses this guard on every save.

## 8. The app — Settled for the scaffold; the space at milestones 3–4

- **Processes:**
  - **Main:** the window, native dialogs (folder picker), opening Explorer, the theme, the font protocol. No database access.
  - **Back-end host:** an Electron `utilityProcess` running `@kepler/backend`. Database work and embeddings run here, so the UI never freezes.
  - **Renderer:** React, talking to the back-end host over a `MessagePort` that main hands over at start-up. Calls are typed by importing the back end's TypeScript types (types only, no code).
- **Security:** context isolation and sandbox on, no Node in the renderer, a strict content security policy. The preload exposes only the port handshake and a few shell actions.
- **Renderer stack:** React 19 + TypeScript, built by electron-vite. TanStack Query for data, refreshed by live-update events. Navigation is simple app state, not a router library.
- **Styling:** CSS custom properties for every token, one value each (dark only since 2026-12-04). CSS Modules for components. No hard-coded colors from the first commit.
- **Fonts** are bundled with the app (Geist and Geist Mono).
- **[Knowledge galaxy](../specs/2026-12-14-knowledge-galaxy-design.md)** uses the live scene data from `ops-app-only/space.ts`. Migration 0009 persists topics, orbit slots, membership and undo history; migration 0010 adds topic aliases; migration 0012 adds secondary topics (`topic_ref`), whose triggers keep them in the memory's scope, never equal to its home, and gone when it loses its home. Topic governance (`placeMemory` in `db/topics.ts`, scoring in `search/topic-score.ts`) decides where every save lands. The desktop and MCP server share `ops/topics.ts`.
  - The renderer computes motion in `space/galaxy/dynamics.ts` and camera focus in `camera.ts`. The central cloud holds personal memories. Project stars host topic planets, assigned moons and a belt of loose memories.
  - DOM controls expose names and navigation. The organizer lists memories even when their moons are hidden. If WebGL fails, the Memories list remains available.

## 9. Testing — Settled

- **Vitest** everywhere. Back-end tests run against a fresh temporary data folder each time.
- **MCP tools** are tested through the MCP SDK's in-memory client, as a real client would call them.
- **Hooks** are tested by running `kepler hook …` with sample JSON on stdin and checking stdout and timing.
- **The Monday→Tuesday test**, automated:
  1. A client named like Claude Desktop calls `session_save_summary` for project X.
  2. A folder is linked to X.
  3. `kepler hook session-start` runs with that folder as `cwd`.
  4. Its output must contain Monday's summary.
- **Renderer:** component tests with Testing Library; one Playwright Electron smoke test from milestone 3.
- **Lint and format:** Biome. Type-check with `tsc --noEmit` in each package.

## 10. The Windows installer — Built at milestone 3 *(Proposed 2026-12-04)*

- **Build:** `pnpm dist` at the repo root runs `apps/desktop`'s `dist`: first `check:package` (`scripts/check-package.mjs`), which builds everything from scratch (`pnpm build`, then `pack:dir`: `scripts/stage-backend.mjs` and `electron-builder --dir`) and runs the full package test on `release\win-unpacked`; then `electron-builder --win nsis --prepackaged release\win-unpacked`, so the installer is made from exactly the folder that was checked. The result is `apps/desktop/release/Memento-Setup-<version>.exe` (about 155 MB). `pnpm --filter @kepler/desktop pack:dir` makes only the unpacked build, unchecked. (pnpm has built-in `pack` and `stage` commands, hence the script names `pack:dir` and `stage:backend`.) `release/` and `apps/desktop/stage/` are git-ignored.
- **Layout:**
  - `<install>\Memento.exe`, and `resources\app.asar` with the main process, preload and renderer (no `node_modules`: the renderer is bundled).
  - `<install>\resources\kepler\`: `kepler.js` **beside** `host.js` and their chunks, a `package.json` with `"type": "module"`, and a flat `node_modules`, **outside** the asar so the native modules are plain files. `stage-backend.mjs` makes it from `pnpm deploy --prod --legacy --ignore-scripts --config.node-linker=hoisted`, then drops the other platforms' `onnxruntime-node` binaries and `better-sqlite3` prebuilds (about 250 MB; about 290 MB stays).
  - electron-builder leaves `node_modules` out of any folder it copies, so `scripts/after-pack.cjs` copies the staged folder into `resources\kepler` after packing.
- **Install:** NSIS, **per user** (`%LOCALAPPDATA%\Programs\Memento`), no administrator, **unsigned** (Windows SmartScreen will warn), no choice of folder, **updated in the app** (below). Uninstall: Settings → Apps → Memento, or `Uninstall Memento.exe /currentuser`. Uninstalling keeps `%USERPROFILE%\Kepler` (the memories).
- **Where it runs:**
  - The app: data in `KEPLER_DATA_DIR` if set, else `%USERPROFILE%\Kepler`; fonts from `<data>\fonts`; the host is `resources\kepler\host.js`, started as a utilityProcess.
  - Claude's configs: `ELECTRON_RUN_AS_NODE=1 Memento.exe resources\kepler\kepler.js …` (§4).
- **Checked on this PC (2026-12-04), installed per user with a temporary data folder:** `kepler doctor` from the installed path (SQLite, sqlite-vec, keyring, embedding all ok under Electron 45.5.0's Node 24.22.3); the exact hook command, run through Git Bash with the variable prefix; `kepler mcp` over stdio answering `initialize`, `tools/list` (36 tools) and `memory_save`; the installed window showing that saved memory.
- **Test:** `apps/desktop/test/package-contents.test.ts`, at two levels.
  - **In `pnpm test`** (fast, no build, no network): `electron-builder.yml` packs only `out/` and `package.json` into `app.asar` and names no font and no extra folder; the staged back end is copied to `resources\kepler`, where main looks for `host.js`; updates come from this repo's GitHub Releases, every electron-builder call has `--publish never`, `electron-updater` is a dev dependency (bundled), and the builder settings that fix the install folder stay; no `.otf` or `.ttf` in the app's sources or in `out/` (skipped, and says so, before the first `pnpm build`).
  - **With `KEPLER_PACKAGE_TEST=1`** (`pnpm --filter @kepler/desktop check:package`, and the first step of `pnpm dist`): builds everything first, so it never passes on a stale build, and checks that the unpacked build is the one just made (its `kepler.js`, `host.js` and `app.asar` entries match the fresh build), `kepler.js` beside `host.js`, the Windows binaries present, no `.otf` or `.ttf` in the folders or inside `app.asar`, none of the local fonts by name or by content hash (files and `app.asar` entries) against `fonts/` or `KEPLER_FONTS_DIR` (skipped, and says so in the test's name, when neither exists), `resources\app-update.yml` naming this repo, `electron-updater` bundled into `out/main/index.js` (no bare `require`), and `kepler doctor` under `Memento.exe`. It takes a few minutes and about 500 MB, and needs the network on a cold run.
- **In-app updates (2026-12-10, replacing "no auto-update in v1"):**
  - **Feed:** `electron-builder.yml` has `publish: github` (this repo). The build writes `resources\app-update.yml` into the app and `latest.yml` and `Memento-Setup-<version>.exe.blockmap` beside the installer; with the GitHub provider the file is always `latest.yml`, whatever the version suffix. Every electron-builder call passes `--publish never`: it never uploads. `release.yml` checks `latest.yml` names the installer and attaches both files to the draft release; installed copies see the update only once the draft is published.
  - **App:** `src/main/updates.ts` wires `electron-updater` 6.8.12 (bundled into `out/main`, no `node_modules` in the package); the rules are in `src/shared/updates.ts` (no Electron, unit-tested). Only the installed app checks (`app.isPackaged`, and not with `KEPLER_UPDATES=off`): 30 s after start, then every 4 hours. A pre-release build (a `-` suffix) takes `alpha`/`beta` pre-releases and stable releases; a stable build takes stable ones only (`/releases/latest`). Pre-release tags must use `-alpha.N` or `-beta.N`: electron-updater skips other suffixes from a beta build. It downloads in the background (differential when the old block map is there), checks the sha512 in `latest.yml`, and the bottom-left pop-up comes up as soon as a new version is found ("Memento X is available. Downloading… N%"), then says "Memento X is ready. Restart to update" with Restart. `autoInstallOnAppQuit` is off: nothing installs until the user clicks Restart. There is no signature check (unsigned). Background failures are only logged (`<data>\logs\updates.log`); a manual check from Settings → Updates shows them. The first check of a run, manual checks and downloads go to `network.log` (What leaves this PC).
  - **The restart:** main asks the host to shut down (`{ type: "shutdown" }`): it stops its timers, ends the worker that holds the worker lease and what it started, such as a `claude -p` summary (`liveWorkerPid`, then `taskkill /T /F`; its `running` job is queued again by the next drain), closes the database and exits; main kills it after 5 s. Then, unless an error came during that wait, `quitAndInstall(false, true)`: the installer runs with `--updated --force-run`, not silent (2026-12-17; it was `/S` before, and a minute with nothing on screen looked like Memento had crashed). With `--updated` electron-builder skips the licence and folder pages; `build/installer.nsh` skips the rest on an update (`customInstallMode` keeps the per-user install without the "who is this for" page, which electron-builder skips only for `/currentuser`; `customFinishPage` skips the Finish page and opens Memento again, which electron-builder does itself only after a silent assisted install), so the person sees only the progress bar. The window is made topmost (`keplerKeepOnTop`, set when it is created and again as the progress starts): Windows won't bring a window forward unless the program in front started it, and in testing it opened behind other windows. The click is the consent: nothing asks again. If the installer can't be started, the host is started again and Settings says what failed.
  - **Locked files and Claude's processes:** `build/installer.nsh` replaces electron-builder's own check (`customCheckAppRunning`). On an update (`--updated`) or any silent run it ends **every process whose path is under the install folder** before anything is removed: a Memento window gets up to 5 s to close by itself, then `Stop-Process -Force`, and it waits up to 10 s for them to be gone. That includes Claude's `ELECTRON_RUN_AS_NODE=1 Kepler.exe … kepler.js mcp` processes and any hook or worker. Manual installs first stop only packaged Memento or legacy Kepler MCP servers (build/stop-mcp.ps1). Remaining processes prompt for Retry, as does a manual uninstall. Clients may need to reconnect. **Found 2026-12-17:** the check never saw Memento's processes at all. The NSIS installer is a 32-bit program, so `$SYSDIR\WindowsPowerShell` is the 32-bit PowerShell, which can't read a 64-bit process's path (`Process.Path` is empty), and under `/S` the check skipped even that. So since the beta audit (G-2) the "Memento is running" prompt never came up, and `kepler mcp` processes survived updates and went on serving the old version's code (four on the user's PC had outlived two updates). The check now runs the 64-bit PowerShell through `$WINDIR\Sysnative`. The old uninstaller (run with `--updated`) does its own check again with its own (old) script. The case that can still stop it (**not verified**): a `Kepler.exe` running **elevated** (Claude started as administrator). The per-user installer can't end it and probably doesn't see it either (`Process.Path` is usually empty for an elevated process seen from a non-elevated one). If it does see it, the update asks to close it, with Retry; if not, the old uninstaller can't move the locked files aside (`atomicRMDir`), restores the folder, gives up after 5 tries and shows an "uninstall failed" message box, and the installer quits. The old version stays whole, and the next start offers the downloaded update again. A Claude Code hook that fires during the install fails without blocking Claude Code.
  - **Install time (2026-12-17):** an update downloaded in 5 to 13 s (about 8 MB of 190 MB, differential) but took 65 to 117 s to install, because each of the 6,982 files is removed by the old uninstaller, unpacked to a temporary folder and copied into place, and scanned. `scripts/stage-backend.mjs` (`pruneNodeModules`) now leaves out what the back end never loads (source maps, typings, TypeScript sources and readmes, `onnxruntime-web`, which transformers' Node build carries inline, transformers' `src`, better-sqlite3's C sources, `@types`) and `electronLanguages: en-US` drops Chromium's other language packs. `check:package` fails above 2,600 files.
  - **Claude's paths after an update:** unchanged. The install folder is fixed (per user, no choice of folder, an update reuses the registered `InstallLocation`), so `Memento.exe` (with `Kepler.exe` linked to it for configs written under the old name) and `resources\kepler\kepler.js` keep their paths and every config, hook and plugin file stays valid. Settings → Claude marks a connection "Needs reconnecting" if its `kepler.js` is ever missing or not the installed one (`connect/status.ts`). `package-contents.test.ts` keeps the builder settings that hold the path stable.
  - **After an update:** Claude Desktop needs a restart (its `kepler mcp` was ended), and an open Claude Code session needs `/mcp` to reconnect Memento; new sessions are fine. The README says so; the app's Updates page is only the button (the user asked, 2026-12-11).
  - **Checked 2026-12-10:** the unpacked packaged build (`release\win-unpacked\Kepler.exe`, temporary data folder, Claude's folders redirected) read `app-update.yml`, asked GitHub and logged the check to `network.log`. With only the tag `v0.1.0-beta.1` and no release, it took the tag from GitHub's `releases.atom` feed (which lists bare tags too), got a 404 for `latest.yml`, and stayed quiet: no notice, the error only in `updates.log`. So between pushing a tag and publishing its release, checks fail quietly; that is expected.
  - **Measured 2026-12-17** on the user's PC (`apps/desktop/scripts/measure-update.ps1`: closes Kepler as the updater does, starts the installer as electron-updater does, records every 250 ms with a screenshot a second). The released 3.2.4 installer, silent: 77.2 s to the new Kepler window (old uninstaller 10 s, unpacking to a temporary folder 16 s, copying 6,980 files 31 s, cleanup 12 s); 4 `kepler mcp` processes from before survived. The new installer, visible, over the same install: 30.3 s (old uninstaller 5 s, copying 2,280 files 11 s), the progress window in front throughout, no click needed, every process from before ended within 3 s. A run with the arguments passed wrongly (one quoted string, so no `--updated`) showed the install-mode page and waited, as it should for a hand-run install.
  - **Not verified yet:** an update started by the app itself from one published release to the next (it needs two releases), and the elevated-process case.
- **Not done yet:** an application icon (Electron's default is used), code signing, a "Node needed" check (not needed with Electron's runtime). For a PC where Claude Code runs hooks in PowerShell, connect only warns (§4).

## Tooling

Pinned exactly in `package.json` at scaffold time (2026-12-02).

| Tool | Pinned | Note |
|---|---|---|
| Node | 24.13.1 installed | Electron 45.5.0 bundles Node 24.22.3. |
| pnpm | 12.25.1 | Its release-age gate (1 day) rejects packages published today; build scripts are approved in `allowBuilds`. |
| Electron | 45.5.0 | Newest 45.x at least a week old (2026-11-24). |
| electron-vite | 6.0.0 | Builds main, preload (CommonJS, for the sandbox) and renderer. |
| better-sqlite3 | 13.2.0 | Prebuilt binaries ship inside the package. |
| sqlite-vec | 0.1.9 | Has a windows-x64 package. |
| @modelcontextprotocol/sdk | 1.32.2 | Accepts zod 3.25 or 4. |
| @anthropic-ai/sdk / openai / @google/genai | 1.23.0 / 7.80.0 / 3.12.0 | One per provider for the user's own API key, imported only when a call is made. Dev dependencies on purpose, so tsup bundles them: as packages they added about 2,500 files to the app. `stage-backend.mjs` writes the licences of everything bundled to `THIRD-PARTY-LICENSES.txt`. Anthropic's 1.24.0 didn't pass the release-age gate on 2026-12-22. |
| @napi-rs/keyring | 2.1.2 | |
| zod | 4.6.7 | |
| TypeScript | 7.0.2 | Used only for `tsc --noEmit`. |
| @types/node | 24.19.4 | Matches the Node 24 runtime. |
| @huggingface/transformers | 4.3.x | Milestone 1, not the scaffold. |
| React / Vite / plugin-react | 19.3.1 / 8.4.0 / 6.3.0 | Vite 8.4.1 and plugin-react 6.3.1 were too new for the release-age gate. |
| TanStack Query | 5.108.4 | |
| jsdom | 29.1.1 | Renderer tests (`*.test.tsx`). Published 2026-04-30. The newest release whose `engines` accepts this PC's Node 24.13.1 (30.x and 31.x want Node ^24.15). |
| @testing-library/react / dom / user-event | 16.3.3 / 10.4.2 / 14.6.14 | Component tests. `dom` is react's peer dependency. user-event 14.6.14 is from 2026-12-02. |
| Vitest / Biome / tsup | 5.1.2 / 2.6.9 / 9.0.0 | tsup bundles `kepler.js` and `host.js`. Vitest 5 has no `environmentMatchGlobs`: the desktop app uses `test.projects` (node for `*.test.ts`, jsdom for `*.test.tsx`). |
| electron-builder | 26.18.1 | Newest 26.x that passes the release-age gate (published 2026-10-26; 26.x is the line before 27's alphas). Unsigned NSIS, per user, with the GitHub update feed and a block map (`--publish never`: it never uploads). `pnpm dist` builds `apps/desktop/release/Memento-Setup-<version>.exe`. pnpm skips `electron-winstaller`'s install script (`allowBuilds`), which only Squirrel targets need. |
| electron-updater | 6.8.12 | In-app updates (2026-12-10). The version electron-builder 26.x's own `v26` tag names (published 2026-10-26). A dev dependency on purpose: electron-vite bundles it into `out/main`, since the package has no `node_modules`. |
| three / @types/three | 0.187.0 / 0.187.0 | The space (milestone 3, Task 16). Newest releases (2026-10-30) that pass the release-age gate. Draws with WebGL 2 only; `space/webgl.ts` asks for exactly that. |
| @react-three/fiber | 9.8.2 | Newest 9.x (2026-10-14), the React 19 line; peer range React >=19 <19.4. `frameloop="demand"`, `flat` (no tone mapping, so the scene shows the tokens' colors). |
| @react-three/drei | 10.7.9 | Newest (2026-09-25). Only `CameraControls` is used. Its index has no `sideEffects` flag; importing the one file directly made no difference to the bundle. |
| camera-controls | 3.1.2 | Newest (2025-11-17), the version drei 10.7.9 uses. A direct dependency: `space/camera.ts` subclasses it (`SpaceControls`) so a frame after an idle gap counts as one frame, and the node tests drive it without a canvas. |
| @playwright/test | 1.65.2 | The smoke test of the built app (`_electron`), milestone 3. Newest release (2026-12-01) that passes the release-age gate. `pnpm --filter @kepler/desktop test:e2e`; no browsers are downloaded, it drives the repo's Electron. The desktop app also takes `@modelcontextprotocol/sdk` 1.32.2 (the back end's pin) as a dev dependency, to seed the test through the real `kepler.js mcp`. |
| sharp | 0.35.6 | Root devDependency for `pnpm textures` (milestone 4, Task 4): greyscale, percentile stretch, resize, and the WebP surfaces and previews. Newest release (2026-11-28) that passes the release-age gate; prebuilt libvips, no build step. |
