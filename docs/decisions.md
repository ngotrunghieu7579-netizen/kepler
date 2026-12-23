# Decisions

## 2026-12-22

The [AI maintenance design](specs/2026-12-22-ai-maintenance-design.md) has the detail.

**Agreed.** One provider and one model do every AI job: summaries, conflict checks, sorting and skill checks. The user chose one choice over per-task settings. One connection keeps keys, limits and errors in one place. Claude Code on the user's subscription is the default. Anthropic, OpenAI and Google work with the user's own key. This ends the 2026-12-03 rule that Memento has no API key, and the 2026-12-21 call that summaries and skill review stay on Claude Code.

**Agreed.** API keys are kept only in the operating system's credential store, never in a file, the database, logs, backups, exports, errors or MCP replies, so that no copy of Memento's data carries a key. Environment keys are ignored, so a key meant for other work is never billed.

**Agreed.** No fallback to another company. If the chosen provider fails, the work waits. Private text goes only where the user chose.

**Agreed.** Conflict checks and sorting are off until the user turns them on, because saved memories leave the PC. The agreement is for one provider: changing provider turns them off again.

**Agreed.** AI findings on conflicts are suggestions that only the user confirms, because the model can be wrong. An unconfirmed one marks nothing disputed, blocks no edit, changes no knowledge page and never reaches an agent. The user decides which memory is true.

**Agreed.** The local contradiction model is retired and no longer downloaded or run. On a copy of real data it found 0 of 31 known pairs. This supersedes the 2026-12-15 and 2026-12-20 detector decisions.

**Agreed.** Google means Gemini 3.5 Flash-Lite only. Helium costs several times more.

**Builder.** Sorting files sure answers directly, with undo, as local sorting does. It never creates a section or moves a filed memory. The daily limit (200 by default) covers conflict checks, sorting and skill checks, not summaries, so a limit never leaves a summary missing.

## 2026-12-20

**Agreed.** The desktop product is now Memento. Retain the existing Kepler data directory, Electron identity, CLI and environment variables for compatibility. All projects replaces the galaxy as the starting view. See the [desktop guide](../apps/desktop/DESIGN.md).

**Agreed.** Settings includes Appearance with light mode and adjustable interface zoom, including Ctrl + mouse wheel. This supersedes the dark-only decision.
[Appearance](specs/2026-12-20-appearance-design.md) describes the controls and defaults.

## 2026-12-19

**Agreed.** The desktop UI uses smooth motion for both shortcuts and pointer input.
[Desktop motion](../apps/desktop/DESIGN.md#desktop-motion) covers interruption, immediate focus and reduced motion.

## 2026-12-18

**Agreed.** [The redesign](specs/2026-12-18-redesign-design.md) replaces the galaxy. The app opens on All projects, memory works in the background inside projects, sessions and handoffs, and handoffs and the skill library are the main features. A handoff page leads with its lifecycle and one next step. The [clickable prototype](design/kepler-prototype.html) is the reference. Reading pushes, issues and tags, answering agent questions in the app and suggesting a project for unfiled chats are proposed additions.

## 2026-12-17

**Agreed.** An update shows the installer's progress bar instead of installing silently: `quitAndInstall(false, true)`, with electron-builder skipping the other pages on `--updated` and Kepler's Finish page skipping itself and reopening Kepler ([architecture §10](architecture/README.md)). The click on Restart is still the only consent.

**Builder.** An update or a silent install ends every process running from the install folder, as electron-builder's own check did; a hand-run install or uninstall still asks. The installer leaves out files the back end never loads (maps, typings, sources, readmes, `onnxruntime-web`) and Chromium's other language packs; `check:package` keeps the app under 2,600 files.

## 2026-12-15

**Builder.** [Session continuity](specs/2026-12-15-handoffs-design.md#continuing-in-another-session) uses briefing guidance and MCP reminders to keep drafts distinct from approvals and release unfinished work before waiting for input. Clients that skip the briefing can use an optional project instruction. Kepler does not change client approval settings.

**Agreed.** [Cross-agent continuation](specs/2026-12-15-handoffs-design.md#continuing-in-another-session) shows who created and claimed a handoff, prioritizes remaining work and previews evidence on demand. Copying a prompt shares the ID and fixed instructions only. The receiving agent uses its own MCP permissions and claim.

**Agreed.** [Handoff explanations and tasks](specs/2026-12-15-handoffs-design.md#writing-for-the-next-person) pair a plain-language outcome with concrete developer context and checks. Keep the Overview task card, a separate Tasks tab, a defined tab background and the shared animated project icons in project lists and selectors.

**Agreed.** [Handoffs](specs/2026-12-15-handoffs-design.md#browsing-and-linked-pull-requests) uses neutral controls with selected status colors. Show linked GitHub pull requests in green for open, purple for merged and red for closed. Refresh public status when browsing by default and allow offline use in Handoff permissions.

**Agreed.** [Structured Handoffs](specs/2026-12-15-handoffs-design.md) preserve unfinished work across platforms. Require an objective or remaining work, within one project or General. Support configurable connection access, explicit takeover after inactivity, automatic archiving on succession, individual file and folder approvals, local previews and history with desktop-only purge.

**Proposed.** [Secondary topics](specs/2026-12-15-topic-secondary-references-design.md) (issue #29). A memory keeps one home topic (where it orbits, the evidence for filing by meaning, what a move changes) and may be listed in up to 3 secondary topics, for navigation only and never copied. True many-to-many was set aside: it would blur each topic's evidence for filing by meaning, which was calibrated for one home, and would change every one-row-per-memory reader and the galaxy layout. Secondary topics are never chosen by meaning and never create a topic, for any caller.

**Agreed.** [Local contradiction detection](specs/2026-12-15-local-contradictions-design.md) checks existing and changed individual memories in the background. Session summaries supply context only. The user decides in chat or in Kepler. A colored top-bar widget opens review over the current page. Settings holds the detector controls.

**Builder.** Offer the two [evaluated q8 models](evaluation/local-contradictions.md) on demand. Detection starts off. Amber flags a possible conflict and coral marks one the user has confirmed. Both states include words and an icon.

**Agreed.** [Topic governance](app/core%20functionalities.md#topics) (issue #28). The back end decides where a saved memory goes, the same way for every agent and the summarizer, with or without a topic hint: an existing topic by name or old name, or by clear meaning with the local model, otherwise the asteroid belt. Saving never creates a topic for an agent. A rename or merge keeps the old name as an alias. Saves without a vector (the app's own, or before the model is installed) are judged once when embedded. Agents name topics (new or rename) only with the user's permission, a toggle in Settings → Agents (`topics.agentsMayCreate`, off by default), and never a second name for an existing subject.

**Builder.** Meaning-based filing uses the mean similarity of a topic's three closest embedded members (or closest tenth, for large topics), at least 0.425 and 0.06 ahead of the runner-up, and topics with at least three embedded members. These are initial values chosen on a 125-case labelled set (no wrong filing, 26% filed; still none wrong with topics twice as large), not a held-out accuracy; one 20–25-member topic per project also filed nothing wrongly. Re-measure them as real data grows.

## 2026-12-14

**Agreed.** Redesign the [Memories reader and resize grips](specs/2026-12-14-interface-design.md#reading-and-resizing) and extend resizing to more panes. Sessions and Space now remember their pane widths.

**Agreed.** Give Kepler a sharper visual style. The [interface specification](specs/2026-12-14-interface-design.md) records the corner sizes, borders and shadows chosen for this pass.

**Agreed.** Use animated project icons in the Memories sidebar and make the [Space panel](specs/2026-12-14-knowledge-galaxy-design.md#memories-sidebar-and-space-panel) more visual, with less repeated text.

**Agreed.** The [Projects overview](specs/2026-12-14-projects-overview-design.md) expands statistics in place when a project is selected. Its animated SVGs match the galaxy stars and personal cloud. The New project form, project header and Settings use the same SVGs. The saved colour applies to each icon’s planets and dust, with the star colour inherited from Space.

**Agreed.** The [knowledge galaxy](specs/2026-12-14-knowledge-galaxy-design.md) replaces the single solar system. The central cloud holds personal memories. Each project is a star, each topic a planet, and each assigned memory a moon. Loose memories form an asteroid belt. Agents and the user share organization controls.

**Agreed.** Drag horizontally to turn around the active focus. Use the wheel or pinch to zoom, moving the pivot toward the intended target. Keep the 20° elevation, 160% depth and 2× orbital speed. Camera glides have independent timing.

**Agreed, 2026-12-14.** The [Overview tab inside a project](specs/2026-12-14-projects-overview-design.md#overview-inside-a-project) uses monochrome statistics and interactive charts, including memories saved by hand. Agent logos retain their existing branding.

**Builder, 2026-12-14.** [Settings → Updates](specs/2026-12-14-interface-design.md#settings-and-updates) distinguishes the browser preview from the installed updater. Builds without update checks offer the Kepler releases page.

**Builder, 2026-12-16.** A session's skill is pinned to a stored version only when the text it loaded matches that version's body after line endings and outer whitespace are evened out, the same rule skill renames use (`bodyHash`). Any other difference leaves the version unknown. Nothing is ever matched by date.

**Builder, 2026-12-16.** When Kepler names a Claude Code session automatically, the version keeps the tool call's id. A call's id is written to only one session's transcript. Each capture records which of its calls wrote memory versions. When a call turns up in a different session than the one stamped, and the stamped session's own copy doesn't contain it (a fork copies history), the automatic session is cleared and both ids go to `sessions.log`. Only that positive proof clears one; a call found nowhere stays as it is. Summarizer writes carry no tool id, because the summarizer's own transcript is never captured. Explicit attributions are never checked. A Claude Code call that carries no tool id gets no automatic session at all, because such a stamp could never be checked; an explicit `session_id` still works.

**Builder, 2026-12-16.** Delete forever on a memory removes its own reference log and the logs of its conflict links on either side, because those hold the user's review reasons. Other memories keep the history of citing it, which reads "Now deleted". It also deletes the cited URLs, PRs, commits and paths that nothing else refers to. A cited stored file that nothing else refers to is purged at once when no backup cites it. If a backup does cite it, the file waits for backup rotation, as a deleted handoff's files do, so restoring a backup never finds missing bytes. Recorded briefings keep the deleted memory's title and first line, as Kepler's copies of session transcripts keep what was said: a briefing is the record of what a session was shown.

**Proposed, 2026-12-16.** Codex sessions record commits and PRs; skills and automatic attribution stay off until Codex shows a deterministic marker. Its rollouts show no reliable sign that a skill was loaded, and its MCP server cannot yet tell which Codex session a call belongs to, so attribution for Codex stays explicit: its clients can pass `session_id`.
- 2026-12-16 (Agreed) The preparing agent writes a personalized continuation prompt. Kepler adds the handoff ID and MCP retrieval and claim steps.
- 2026-12-17 (Agreed) The interface is pure black, after T3 Code: the void, title bar and rail are #000, and every neutral surface, line and text step is a plain grey with no blue tint. Replaces the near-black #08090A palette; the accent, sun and project ramps are unchanged.
- 2026-12-17 (Agreed) Settings → Graphics quality gains a **Contrast** slider, 0% to 150%. 0% is the standard pure-black look; higher widens the spread between black and white (150% doubles it). Nothing goes below the standard, because lower settings turned the menus grey. It is stored per computer in the window (localStorage), not in config.json.
- 2026-12-17 (Agreed) Agent logos keep their brand colour everywhere they appear, not only the Claude spark on the project page. One `--brand-*` token per brand; OpenAI, Cursor and GitHub Copilot are black and white, so they draw white; Zed's blue is lightened to show on black. Replaces the 2026-12-14 rule that other marks stay neutral.
- 2026-12-17 (Agreed) macOS is off for good in CI and releases. CI runs lint, typecheck and tests on Windows instead; the Mac test build and the release's Mac job stay off until the user turns them back on.
- 2026-12-19 (Agreed) Build the redesign (PR #52's prototype and `docs/specs/2026-12-18-redesign-design.md`) in the Electron app. The window opens on All projects; a sidebar replaces the rail; the 3D space is no longer mounted (its code stays until a later cleanup removes it and the three.js dependencies).
- 2026-12-19 (Proposed) A project's icon name is stored in the existing `surface` field (`^[a-z0-9-]{1,40}$`, null for the default folder), so no schema migration is needed; its colour stays the project's `color` ramp, drawn through a new `--ramp-<name>-icon` token per ramp.
- 2026-12-19 (Proposed) The home page shows only data the store has: no invented activity sparkline, "told N times" counts or handoff activity feed from the prototype. Each card's 7-day strip counts that project's real sessions per day.
- 2026-12-19 (Agreed) The desktop sidebar starts with Search. Remove More and the product logo and name from the chrome. Project icons offer the eight supplied colours and a crossed-out neutral choice. The underlying product identifier and user data stay in place. See [desktop interface audit](design/2026-12-19-desktop-parity.md).

- 2026-12-19 (Agreed) The desktop redesign uses a black canvas and neutral grey surfaces. White is the interface accent. Keep colour on project icons, agent marks, pull requests, test results and file changes. See [the desktop design system](../apps/desktop/DESIGN.md).

- 2026-12-19 (Agreed) Project detail fills the desktop workspace. Keep seven tabs above independent browsing and reading panes. Show open work first and give Knowledge a collapsible topic explorer. See [project workspace](specs/2026-12-19-project-workspace-design.md).

- 2026-12-20 (Agreed) The local models install themselves: the Windows installer downloads the search model and the detection model on a fresh install (`kepler model install`), and the installed app's host downloads whatever is missing or damaged, retrying every 10 minutes. The Search model settings page and the detection model picker are removed. The user asked for the detector with the most languages, the best and the lightest: mDeBERTa v3 base XNLI ("multi"), the only evaluated multilingual graph (see the [evaluation](evaluation/local-contradictions.md)); the English-only graph is lighter but covers one language, and no lighter multilingual graph has pinned hashes and tuned thresholds.
- 2026-12-20 (Proposed) Detection turns on by default with "multi" in a data folder where nobody chose, including existing ones on update; an explicit Turn off stays off; folders on "small" move to "multi" (their pending possible reviews are re-checked); the detector is downloaded even while detection is off. This supersedes "the setting starts off" in the [local contradictions design](specs/2026-12-15-local-contradictions-design.md). Development builds and tests never download by themselves (`KEPLER_AUTO_MODELS`, set only by the packaged app).

- 2026-12-19 (Agreed) Use [Linear’s dark desktop interface](plans/kepler-desktop-references/mobbin.md) as the shared reference. This supersedes the white-only accent rule and the project card proposal. Use an inset workspace, pill controls, grouped rows and selective colour for action and state. Keep project, agent and development colours. See the [desktop design system](../apps/desktop/DESIGN.md).

- 2026-12-19 (Implemented) The second desktop pass combines the window header with page navigation. Project Overview is a readable summary with expandable records. Shared menus provide project shortcuts, nested filters, grouping, ordering and document actions. The app keeps native caption controls and existing permission checks. See the [workspace design](specs/2026-12-19-project-workspace-design.md).

- 2026-12-19 (Implemented) Settings opens in a floating window with a searchable sidebar and one independently scrolling page. Keep the underlying workspace mounted and inert. The project sidebar expands into tab shortcuts and supports local favorites. Use the multicolour LobeHub SVGs for Gemini and Antigravity. See [desktop layout](../apps/desktop/DESIGN.md) and [project navigation](specs/2026-12-19-project-workspace-design.md).

- 2026-12-23 (Proposed) Handoffs are kept up to date by Claude Code's `Stop` hook, not by the end of the session. `SessionEnd` only records and captures the session, its output never reaches the agent, and it comes too late in a session left open. The hook reads the end of the transcript for work since the last save and passes text to the agent as feedback (`additionalContext`, not an error); the agent decides what to write. Automatic attribution now also stamps handoff revisions, because that is how the hook finds a session's own handoffs. Codex has a similar `Stop` hook, but each user must trust it by hand and Memento can't tell which Codex session a call belongs to, so it is left out for now.
