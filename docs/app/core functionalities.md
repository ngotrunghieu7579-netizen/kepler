# Kepler: core functionalities

Date: 2026-12-02
Status: draft; the user's answers of 2026-12-02 are folded in

This is the full list of what Kepler does and every control it has. It covers what Claude does through the memory server and hooks, and what the user does in the desktop app. It says **what** each feature does and **who** uses it. It doesn't say how it's built (that's the [architecture](../architecture/README.md) discussion) or exactly how it looks (that's the space spec, Agreed 2026-12-04).

## The main rule: Claude can do what the user can do *(Agreed)*

Every action on memory content that the app offers, Claude can also do through the memory server: memories, their history and links, projects and linked folders, sessions, and documents. The app is a way to *see* and fix the memory by hand; it is never the only way to change it.

Kept out of Claude's reach, on purpose *(Proposed)*:
- **Anything that can't be undone:** Delete forever, emptying a recycle folder. Claude reads transcripts and documents, so a stray instruction in them must never be able to destroy data.
- **App setup:** connecting Claude Code and Claude Desktop from the app (the `kepler connect` command is the terminal version), moving the data folder, restoring a backup.
- **Re-summarizing and queue controls:** Summarize again, retrying and pausing background jobs. Claude can rewrite a summary itself with `session_update` instead. (The automatic first summary when Claude opens an old unsummarized session is allowed; that was agreed.)

## How to read this

**Status** on every row:
- **Agreed:** the user said it, or it's in the agreed space spec.
- **Proposed:** Claude's call, in the spec or here. The user can overrule it.
- **Builder:** left to whoever builds it.
- **, done** after a label means the item is built (milestone 1, milestone 2 for the rows of §2 and §3, milestone 3 for the app). In the tables with no Status column, **done** goes in the M column. What milestone 3 left open is in its follow-ups.
- A split label such as "Agreed, hover Proposed" means the feature is settled but that detail is Claude's call.

**M** is the build milestone (spec §10):

| M | Milestone |
|---|---|
| 1 | Core + memory server, with every tool in §1. Usable from Claude with no window. |
| 2 | Claude Code hooks + background summarizing. Delivers Monday→Tuesday. |
| 3 | Desktop app shell: tokens, dock, Ctrl+K, reading panel with history, List, Sessions, Projects and Settings sheets, first run, installer, a minimal space. |
| 4 | The space: layout, planets, moons, links, labels, focus and zoom. |
| 5 | Project documents in the app: folder tree, editor, re-index on outside edits. |

Until milestone 4 the app opens with the List sheet showing over a minimal space. The assistant panel is later work (§12).

---

## 1. What Claude can do (the memory server)

Claude Code and Claude Desktop both reach Kepler through the same MCP tools. Tool descriptions are the main way Claude learns *when* to save, so their wording is part of the feature.

All tools land in milestone 1. The list is long because of the main rule; **Builder** may fold closely related tools into one (for example archive and restore as one tool) to keep what Claude reads short, as long as every action below stays possible.

### 1.1 Memories

| Tool | What it does | Status |
|---|---|---|
| `memory_briefing(project?, path?)` | Returns the briefing (§2.1). Claude Desktop and Codex are told to call it at the start of a chat. With `path` (the folder Codex works in) it finds the project as Claude Code's start hook does: the linked folder, nothing for an ignored one, else a guess the user confirms. | Proposed, done (`path`: 2026-12-08) |
| `memory_search(query, project?, kinds?, include_archived?, include_superseded?, limit?)` | Search across memories, session summaries and documents (§4). Returns snippets and ids. Memories replaced through a `supersedes` link are left out unless `include_superseded`; a replaced one that is shown carries `replacedBy` ([superseded memories](superseded-memories.md)). A hit in an unresolved `conflicts_with` conflict carries `conflictsWith` with the other memory's title and first line ([conflicting memories](conflicting-memories.md)). | Proposed, done (`include_superseded`: 2026-12-12) |
| `memory_list(project?, general?, kinds?, pinned?, source?, archived?, changed_since?, changed_before?, ids?, sort?, offset?, limit?, include_body?)` | Lists memories page by page without a query (newest change first, created or title), with a total and the next offset. Snippets by default, full bodies on request (50 a page), or several memories by id. Session summaries are left out unless asked for. Answers "list all my memories". | Proposed 2026-12-08, done |
| `memory_stats()` | Counts what Kepler holds: memories by kind and source, pinned, archived and general; sessions by client, unsummarized and unfiled; each project's memories, sessions and documents. | Proposed 2026-12-08, done |
| `memory_get(id)` | One memory in full: body, kind, project, pinned, source, links, the session it came from. | Proposed, done |
| `memory_save(title, body, kind, project?, pinned?, links?)` | Saves a memory. Checks for near-duplicates first; if one exists it returns it and suggests `memory_update` instead. | Proposed, done |
| `memory_update(id, title?, body?, kind?, project?, pinned?, reason?)` | Edits a memory, including pinning it and moving it to another project. The old version goes into its history. | Proposed, done |
| `memory_update_many(ids, project?, pinned?, kind?, archived?, reason?)` | The app's bulk actions: one change to up to 200 memories in one transaction, a history version for each. A wrong id changes nothing; a session summary moves only with its session. | Proposed 2026-12-08, done |
| `memory_merge(keep, other, body?, reason?)` | Merges a duplicate into `keep` (with an optional combined text). `other` is archived with a `supersedes` link. Both histories stay. | Agreed, done |
| `memory_forget(id, reason?)` / `memory_restore(id)` | Archives a memory, or brings an archived one back. | Proposed, done |
| `memory_history(id)` | Every version: who changed it, when, why. | Agreed, done |
| `memory_restore_version(id, version)` | Makes an old version current. This is a new version itself, so nothing is lost. | Proposed, done |

### 1.2 Links

| Tool | What it does | Status |
|---|---|---|
| `memory_link(from, to, kind)` | Connects two memories: `related`, `supersedes`, `derived_from` or `conflicts_with`. With `supersedes`, the old memory drops out of search and briefings while the newer one is live ([superseded memories](superseded-memories.md)). `conflicts_with` is symmetric and flags two memories that disagree: search and the briefing show both, and Claude asks the user which is right ([conflicting memories](conflicting-memories.md)). | Proposed, done (`conflicts_with`: 2026-12-12) |
| `memory_unlink(from, to)` | Removes a wrong link. | Proposed, done |

### 1.3 Projects and folders

| Tool | What it does | Status |
|---|---|---|
| `project_list(include_archived?)` / `project_get(project)` | All projects, or one project's overview: description, color, linked folders, pinned memories, document folder tree. | Proposed, done |
| `project_create(name, description?, color?)` | Creates a project. Without a color it gets the next free one. From milestone 3, `color` is one of the eight ramps and `surface?` (texture override) is accepted too. | Proposed, done (ramps: milestone 3) |
| `project_update(project, name?, description?, color?, surface?)` | Renames, re-describes, re-colors a project, or overrides its planet's texture (`surface`, M3). | Proposed, done (`surface` is stored; the texture set comes with milestone 4) |
| `project_archive(project)` / `project_restore(project)` | Hides a project and its memories from the space and briefings, or brings it back. Its folders stop matching while archived. | Agreed, done |
| `project_link_path(project, path)` | Links a folder on disk to a project. If the folder is linked to another project, the link **moves**; a folder never belongs to two projects. Earlier unfiled sessions from that folder get filed under this project. | Proposed, done |
| `project_unlink_path(project, path)` | Unlinks a folder. | Proposed, done |
| `project_ignore_path(path)` / `project_unignore_path(path)` | Marks a folder "not a project" so Claude stops asking about it (§2.2), or undoes that. | Agreed, done |
| `project_list_ignored_paths()` | Lists the ignored folders, oldest first, with when each was ignored, so Claude can see what it can unignore. | Agreed 2026-12-04, done |

### 1.4 Sessions

| Tool | What it does | Status |
|---|---|---|
| `session_save_summary(title, summary, project?)` | Claude Desktop saves a summary of the chat as a session record. | Proposed, done |
| `session_list(project?, general?, client?, unsummarized?, since?, until?, offset?, limit?)` | The timeline: sessions with title, client, project, date and summary status. `general` lists unfiled sessions; `offset` pages. | Proposed, done (`general`, `unsummarized`, `until`, `offset`: 2026-12-08) |
| `session_get(id, include_transcript?)` | A session's summary, the memories taken from it, and its full transcript for Claude Code sessions (in pages). An older session that was never summarized returns its condensed transcript in pages and queues a summary now (§2.4). | Proposed, summarize-on-open Agreed, done (transcript pages and summarize-on-open: milestone 2) |
| `session_update(id, title?, summary?, project?)` | Corrects a summary (kept in history) or moves the session, and the memories taken from it, to another project. | Proposed, done |
| `session_archive(id)` / `session_restore(id)` | Hides a session from the timeline and briefings, or brings it back. | Agreed, done |

### 1.5 Documents

| Tool | What it does | Status |
|---|---|---|
| `doc_list(project, folder?, include_recycled?)` / `doc_read(project, path)` | Browse and read project documents. | Proposed, done |
| `doc_write(project, path, content, expected_version?)` | Creates or updates a Markdown document; folders are made as needed. The old version is kept. With `expected_version`, a document changed since then is not overwritten (0: only if it does not exist yet). | Proposed, history Agreed, done |
| `doc_edit(project, path, edits, expected_version?, reason?)` | Changes parts of a document without sending it whole: each `old_text` must occur exactly once (plain line endings also match a file saved with Windows ones). Goes through `doc_write`, so history and the version check are the same; one failed edit saves nothing. | Proposed 2026-12-08, done |
| `doc_move(project, from, to)` | Moves or renames a document or folder. | Proposed, done |
| `doc_delete(project, path)` / `doc_restore(project, path)` | Sends a document to the project's recycle folder, or brings it back. | Proposed, done |
| `doc_history(project, path)` / `doc_restore_version(project, path, version)` | A document's earlier versions, and restoring one. | Agreed, done |

### 1.6 Save guidance

| What | Status |
|---|---|
| What to save: facts about the user, preferences, decisions and why, outcomes of a task. What not to: chit-chat, temporary details, things already in the repo. Update rather than duplicate; merge duplicates you notice. | Proposed |
| Delivered in three layers: the tool descriptions, the MCP `instructions` field, and a client backstop (the end of the Claude Code briefing; a paste-in paragraph for Claude Desktop's personal preferences, with a copy button in Settings). | Proposed |
| Milestone 1 includes a check that a save from Claude Desktop is visible in Claude Code (same data folder). | Proposed, done |

---

## 2. What happens automatically in Claude Code

### 2.1 Briefing at session start

| What | Status | M |
|---|---|---|
| The start-of-session hook prints a briefing that Claude Code adds to the conversation. Built from database reads only, target under 300 ms. | Agreed outcome, Proposed mechanism, done | 2 |
| Contents, capped at about 1–2k tokens: pinned facts about the user; the current project (description, pinned memories, recent decisions, document names); the last 3–5 session summaries in the project, Claude Code and chat alike, with ids; a reminder of the tools and the save guidance, and this session's id. | Proposed, done | 2 |
| By how the session started: new or `/clear` gets the full briefing; after compaction, the full briefing again; resume or fork gets a short "what changed since" note, or nothing. | Agreed 2026-12-03, done | 2 |

### 2.2 Finding the project

| What | Status | M |
|---|---|---|
| The session's folder is matched against each project's linked folders; the longest match wins. Ignored folders match nothing. | Proposed, done | 2 |
| **No match: guess, then confirm once.** The hook guesses from the folder name, then from the most recent chat's project. The briefing loads that project, marked as a guess. Claude asks once, then links the folder (or creates a project). | Agreed, done | 2 |
| **"Not a project"** answer, for scratch or one-off folders: Claude marks the folder ignored and never asks about it again. | Agreed, done | 2 |
| No plausible guess: general memory and recent sessions only, and Claude offers to link, create or ignore. | Proposed, done | 2 |
| A wrongly linked folder is fixed by telling Claude (it moves the link) or in the app (§7.2). | Proposed, done (by telling Claude, or on the app's project page) | 2 |
| Imported old sessions start unfiled, since no folders are linked yet. They get filed as their folders are linked. | Proposed, done | 2 |

### 2.3 Keeping the transcript

| What | Status | M |
|---|---|---|
| The end-of-session hook marks the session ended, queues a capture job (payload: just the session id) and exits within Claude Code's 1.5 s limit. It then starts the background worker (§3), which copies the transcript. A session counts as finished when SessionEnd fires and is summarized right away; 2 hours with no transcript writes is only the fallback for a window left open (no SessionEnd). If it continues later, its summary is updated and memories are taken from the new part only. Every SessionEnd, including `/clear`, costs one Haiku run on the subscription. | Agreed 2026-12-03, done | 2 |
| **Backstop sweep:** at the start of each worker run (at most every 15 minutes), and when a session starts and the last sweep is over an hour old, Claude Code's transcript folders are scanned for sessions Kepler has no record of. Covers closed terminals and crashes, and copies transcripts before Claude Code's 30-day cleanup deletes them. | Proposed, done | 2 |
| The raw transcript is always kept as-is. Reading it is done defensively; a transcript that can't be read stays stored and is retried later. | Proposed, done | 2 |

### 2.4 First-run import of old history

| What | Status | M |
|---|---|---|
| Every transcript still in `~/.claude/projects` is imported as a raw copy. This costs nothing and happens automatically (and `kepler import` does it on demand; run the real one from the frozen copy that `kepler connect claude-code` prints at its end, `node "%USERPROFILE%\Kepler\app\<newest>\dist\kepler.js" import`, because from the checkout it uses `.dev-data`). | Agreed, done | 2 |
| Sessions from the last 30 days are summarized after the y/n below; older ones are summarized the first time they're opened, by the user or by Claude. | Agreed, done | 2 |
| **Confirmation before the app exists:** summarizing the backlog waits for the user to run `kepler import`, which copies every transcript, prints how many sessions from the last 30 days need a summary and which model writes them (the subscription, no dollar cost), and asks y/n in the terminal. On yes they are queued and run slowly, one at a time. Archived sessions and sessions with nothing new are left out. New sessions after `auto_summarize_since` (set by the first connect, hook run or import) are summarized without asking. From milestone 3 the same confirmation is a step in first-run setup (§10). | Agreed, done | 2 |

---

## 3. Background work

Runs without the app open, as a separate worker process started by the hooks, MCP writes and `kepler import`. While the app is open, the app starts the same worker after its own writes. Only one worker runs at a time. Jobs run by priority: capture first, then summaries, then embeds, then backlog summaries.

| Job | What it does | Status | M |
|---|---|---|---|
| Capture session | Copies a Claude Code transcript (again whenever it has grown) and updates the session row. | Proposed, done | 2 |
| Summarize session | Writes one session summary by running headless `claude -p` on the user's subscription (`haiku` by default, `summarizer.model` in `config.json`). Backlog sessions are paced at least 2 minutes apart. | Agreed 2026-12-03, done | 2 |
| Extract memories | Pulls new facts, preferences and decisions out of the session as separate memories, checks for duplicates, and links them to the session (`derived_from`). It only adds: a replaced memory gets a `supersedes` link, and one that only disagrees gets a `conflicts_with` link, never an update or archive. | Agreed 2026-12-03, done | 2 |
| Embed | Gives a memory or document chunk its meaning-vector when the model is ready. | Proposed, done | 1 |
| Re-index documents | Re-reads Markdown files changed outside the app: a new file becomes a document, an edit becomes a version by "outside editor". Runs in the app's back end when the folder watcher reports a change, once at start, and before the Documents view lists a project (not a queued job). | Proposed, done | 5 |
| The space's layout | No job: orbits and kind rings are computed from the live data each time the scene is read (the `layout` job was removed 2026-12-05). | Agreed 2026-12-05, done | 4 |
| Daily backup | Copies the database, keeping the last N. | Proposed, done | 3 |

| Behaviour | Status | M |
|---|---|---|
| **`claude` not found or not logged in:** summary jobs wait 6 hours and try again. Nothing is lost; the app will show how many are waiting. | Proposed, done (shown in the app: milestone 3) | 2 |
| **Usage limit reached:** the job waits until the reset time, or 1 hour when there is none, and no other summary starts meanwhile. Waiting doesn't count as a failed attempt. | Proposed, done | 2 |
| **Run failed or offline, or it saved nothing:** the job is retried later with growing gaps; after several failures it's marked failed and shown in Settings with a Retry button. A run is stopped after 10 minutes. | Proposed, done (Retry button: milestone 3) | 2 |
| Every job is stored before it runs, so closing the app or the terminal loses nothing. | Proposed, done | 1 |
| The summarizer's own `claude` run is never captured or summarized (five guards, spec §6.5). | Proposed, done | 2 |
| `kepler connect` and `kepler disconnect` wire Claude Code and Claude Desktop to a frozen copy of the back end, after showing the diff and asking y/n. | Agreed 2026-12-03, done | 2 |

---

## 4. Search

| What | Status | M |
|---|---|---|
| Exact-word search and meaning search together, merged into one ranked list. Pinned, recent and current-project results rank higher. | Proposed, done | 1 |
| Works in any language and offline (local multilingual model). | Proposed, done | 1 |
| Searches memories, session summaries and project documents. Archived items are left out unless asked for. | Proposed, done | 1 |
| Before the meaning model has loaded, search still works on exact words. | Proposed, done | 1 |

---

## 5. The app: always present

The look and behaviour are in the space spec *(Agreed 2026-12-04)*. This section lists the controls.

### 5.1 Window and layout

| What | Status | M |
|---|---|---|
| The space fills the window edge to edge. Over it float the dock (bottom centre, a rail of icons), a top bar (the name, the status chip, and a search field that opens Ctrl+K) and the reading panel (right) when a memory is selected. No permanent sidebar. | Agreed (rail 2026-12-05); top bar Proposed; done | 3–4 |
| List, Sessions and Projects unfold from the dock as one surface with it (width and height glide); Settings opens as its own floating window. The space behind is dimmed and still. Esc, the dock or a click on the dimmed space closes them and the camera is where it was. | Agreed 2026-12-05, done | 4 |
| Until milestone 4 the space is minimal (void, sun, rings), and the app opens with the List sheet showing. | Proposed, done | 3 |
| Changes made by Claude while the app is open show up without a reload: new moons fade in, lists and counts update. | Proposed, lists and counts done (moons: milestone 4) | 3–4 |
| A still world: only the camera moves (spring-damped glides, no overshoot), plus a short opening once per launch and one ripple when a memory arrives. Reduced motion turns glides into cuts and the rest off. | Agreed, camera and opening done (the ripple: milestone 4) | 3–4 |

### 5.2 Dock and status *(Agreed: minimal chrome)*

| Control | What it does | Status | M |
|---|---|---|---|
| The rail | Icons; the active item is a white pill with its label (and count) unfolding beside the icon, the others show theirs in a tooltip. Names for screen readers stay "List, 128 memories". | Agreed 2026-12-05, done | 4 |
| **Space** | Closes any sheet. Pressed again in the space: glides back to the whole system. | Agreed, done | 3 |
| **List** (with count) | Opens the List sheet (§6.6). | Agreed, done | 3 |
| **Sessions** (with count) | Opens the Sessions sheet. | Agreed, done | 3 |
| **Projects** (with count) | Opens the Projects sheet. | Agreed, done | 3 |
| **New memory** | Opens the reading panel on an empty memory (§6.5). | Agreed, done | 3 |
| **Settings** | Opens the Settings window. | Agreed, done | 3–4 |
| Status chip | In the top bar, only when there's something to say: "4 sessions waiting for Claude to be ready", "Summarizing 2 sessions", "1 job failed", "Claude Code isn't connected". Click: opens Activity. | Proposed (place), done | 3–4 |
| Activity popover | A small menu under the chip: one row per kind of work with its count (running, waiting, waiting for Claude, failed, paused, a connection to fix) and its action in place (Retry, Resume, Connect, Reconnect), plus Settings → Background work. Esc or a click elsewhere closes it. | Agreed 2026-12-05 (a menu of its own); rows Proposed; done | 4 |

### 5.3 Dark only *(Agreed 2026-12-05)*

| What | Status | M |
|---|---|---|
| ~~**Settings → Appearance:** System (default), Light, Dark.~~ Removed 2026-12-04: the app is dark only. | Agreed (removed) | 3 |
| Every color is a token (space spec §10.2: contrast dark, monochrome), including the scene: the void, rings, sun, ramps, links and labels. Nothing is hard-coded. | Agreed 2026-12-05 (values revised from 2026-12-04) | 4 |
| Type is **Geist** and **Geist Mono**, bundled with the app, in place of Inter. | Agreed 2026-12-05 | 4 |

### 5.4 Keyboard *(Proposed unless marked)*

| Key | Does | M |
|---|---|---|
| `Ctrl+K` | Opens the palette (§6.2) *(Agreed)* | 3, done |
| `Ctrl+N` | New memory | 3, done |
| `Ctrl+,` | Settings | 3, done |
| `E` | Edit the memory in the reading panel | 3, done |
| `Esc` | Closes, in order: the palette, the reading panel, a sheet, the focused planet, the search lighting *(Agreed: steps back out)* | 3–4 (palette, panel and sheet done) |
| `Home` | Glides back to the whole system | 4 |
| `[` / `]` | Previous / next planet | 4 |
| `Ctrl+Z` | Undo the last change made in the app (§11.2) | 3, done |

---

## 6. Memories

### 6.1 The space *(Agreed 2026-12-04)*

| Interaction | What it does | Status | M |
|---|---|---|---|
| Sun | About me (general memory), at the centre, and the scene's only light. Click: focuses it. | Agreed, sun done | 3 (sun), 4 (focus) |
| Planets | One per project, **one orbit each, oldest innermost**; a new project adds an outer orbit, an archived one closes its gap. Size in **six tiers** by memory count (session summaries not counted); the sun is always the biggest. Realistic texture, recolored with the project's ramp. Name always shown. | Agreed 2026-12-05, done | 4 |
| Moons | One per active memory that isn't a session summary, around its planet (general ones around the sun), **in rings by kind**: Pinned, Decisions, Facts, Preferences, Events, Notes. Pinned ones slightly larger. | Agreed 2026-12-05, done | 4 |
| Distance rings | One faint ring per orbit, for orientation. No stars. | Agreed, done | 4 |
| Zoom | Continuous; moons fade in as you get closer. Moon titles never appear by zooming. Far out, the sun and planets are drawn larger by one shared factor (the overview boost). | Agreed 2026-12-05, done | 4 |
| Click a planet or the sun | Glides to it, dims the others, and opens the **planet view**: a list of its memories by kind, then Sessions; a row opens the reading panel in the list's place. Esc back to the list, then out. | Agreed 2026-12-05, done | 4 |
| Hover a planet or the sun | A card: name, description, memory and session counts, last active. | Agreed 2026-12-05, done | 4 |
| Hover a moon | Lights it (and its row in the planet view), shows a card with its title, kind and date, draws its links: explicit links solid, similar-in-meaning dotted. | Agreed (links, card), done | 4 |
| Click a moon | Selects it, glides close, opens the reading panel. | Agreed | 4 |
| Right-click a moon | Small menu: Open, Edit, Pin/Unpin, Link to…, Archive. | Proposed | 4 |
| Click empty space | Closes the reading panel and clears the selection. | Proposed | 4 |
| Drag, right-drag, scroll | Pan on the plane, rotate within limits, zoom. | Proposed, camera done | 3 (camera), 4 |
| A new memory arrives | Its moon fades in at its place with one ripple; nothing else moves. | Agreed | 4 |
| Archived memories and projects | Not shown. | Proposed | 4 |
| Sessions | Not in the space (Sessions sheet). | Agreed | — |
| Smooth at a few thousand memories, with auto quality tiers. | | Agreed, tiers done | 3–4 |

### 6.2 Ctrl+K palette *(Agreed)*

| Control | What it does | Status | M |
|---|---|---|---|
| Search field ("Search everything") | Hybrid search across everything, results grouped: Memories, Projects, Sessions, Documents, Commands, Settings. | Agreed, done | 3 |
| Scene lighting | While typing, matching moons and planets light up white; the rest dims. | Agreed | 4 |
| Enter on a memory | Glides to it (from M4) and opens the reading panel. | Agreed, opening the panel done | 3–4 |
| Enter on a project | Focuses its planet (M4); until then opens its project page. | Agreed, project page done | 3–4 |
| Enter on a session or a setting | Opens that sheet at that place. | Agreed, done | 3 |
| Commands | New memory, Open Settings sections, Connect to Claude, Show archived… | Agreed (commands), list Proposed, done | 3 |
| Arrow keys, Enter, Esc | Move, choose, close. | Proposed, done | 3 |

### 6.3 Reading panel *(Agreed: read and edit in place)*

Slides in on the right. It is the memory detail screen; it widens for History. The memory in large Geist, the interface around it smaller and quieter.

| Control | What it does | Status | M |
|---|---|---|---|
| Header: project and who saved it when ("Saved by Claude Code, Dec 2") | Click the project: focuses its planet (M4) or opens its page. | Agreed, click Proposed, done | 3 |
| Title and body | Shown in full; long bodies scroll. | Agreed, done | 3 |
| **Edit** (or click the text, or `E`) | Edits in place. **Save** records a new version, with an optional "why". | Agreed, done | 3 |
| Kind, project, pinned | Change them here. Each change is a version. Pinned memories go into every briefing. | Proposed, done | 3 |
| From session | Link to the session it came from. | Proposed, done | 3 |
| **Links** list | Each linked memory with its link kind. Click to open; × removes the link. Hover lights it in the space (M4). | Proposed, done (hover: milestone 4) | 3–4 |
| **Add link** | Pick a memory by search and a link kind. | Proposed, done | 3 |
| "Replaced by" / "Replaces" notice | Shown when a `supersedes` link exists. | Proposed, "Replaced by" done (the "Replaces" notice is in the follow-ups) | 3 |
| **History** | Expands in the panel: every version, who changed it (you, Claude Code, Claude Desktop, the summarizer), when, and the reason. | Agreed, done | 3 |
| Compare | What changed between a version and the one before it. | Agreed, done | 3 |
| **Restore this version** | Makes an old version current, as a new version. | Proposed, done | 3 |
| `⋯` → **Merge with…** | Pick a duplicate, choose or edit the combined text; the other is archived with a `supersedes` link. Both histories stay. | Agreed, done | 3 |
| `⋯` → **Archive** / **Restore** | Hides it from the space, search and briefings, or brings it back. | Proposed, done | 3 |
| `⋯` → **Delete forever** (archived only) | Removes it and all its versions after a confirm. App only. | Agreed, done | 3 |
| Close (×) | Closes the panel. | Proposed, done | 3 |

### 6.4 (merged into 6.3)

Memory detail is no longer a separate screen; everything it had is in the reading panel.

### 6.5 New memory *(Agreed)*

Opens the reading panel in edit mode.

| Control | What it does | M |
|---|---|---|
| Title, body | Write the memory. | 3, done |
| Kind | Fact, preference, decision, event or note. Default: note. | 3, done |
| Project | About me (general) or a project. Default: the focused planet, otherwise About me. | 3, done (the focused planet: milestone 4) |
| Pin | Off by default. | 3, done |
| **Save** | Saves it with source "you". Checks for near-duplicates first and offers to update the existing one instead. | 3, done |
| **Cancel** | Discards it. | 3, done |

### 6.6 List sheet *(Agreed)*

| Control | What it does | Status | M |
|---|---|---|---|
| Rows | Title, first line of the body, project, kind, source, last changed. Click: opens the reading panel (and, from M4, moves the camera behind it). | Agreed, details Proposed, done | 3 |
| Sort | Last changed (default), created, title, relevance (while searching). | Proposed, done | 3 |
| Filters | Project, kind, source (Claude Code, Claude Desktop, summarizer, you), pinned only. | Proposed, done | 3 |
| **Archived** filter | Only archived memories, each with Restore and Delete forever. | Proposed, done | 3 |
| Select several (checkboxes, Shift-click) | Bulk: Move to project, Pin/Unpin, Archive, Merge (two selected). | Proposed, done | 3 |

---

## 7. Projects and sessions

### 7.1 Projects screen

| Control | What it does | Status | M |
|---|---|---|---|
| One tile per project, plus About me | Name, ramp, description, counts (memories, documents, sessions), last activity, and its planet rendered small. Not identical cards: tile size or content varies with how much is in the project. | Proposed, done (the planet is a small lit swatch until milestone 4; with similar counts the tiles can still form an identical grid: follow-ups) | 3 |
| **New project** | Name, description, ramp (surface automatic). | Proposed, done | 3 |
| **Show archived** | Archived projects, each with Restore. | Agreed, done | 3 |

### 7.2 Project page

| Control | What it does | Status | M |
|---|---|---|---|
| Name, description | Click to edit. | Proposed, done | 3 |
| Ramp | Pick one of the eight project ramps (space spec §10.3). | Agreed (ramps), picker Proposed, done | 3 |
| Surface | The planet's texture: Automatic (default, from the project id) or one picked from the set. | Agreed, Automatic done (the set: milestone 4) | 3 |
| Briefing scope | Which projects a session in this project is briefed on (milestone 2 follow-up). | Proposed, done | 3 |
| **Linked folders** | The folders on disk linked to the project, each with **Open in Explorer** and **Unlink**. **Link a folder…** opens a folder picker. | Proposed, done | 3 |
| **Show in space** | Closes the sheet and glides to the planet. | Agreed | 4 |
| Pinned memories | What goes into the briefing for this project. Unpin from here. | Proposed, done | 3 |
| Recent sessions | The last few sessions in the project. | Proposed, done | 3 |
| **Documents** | The most recently changed documents, and **Open documents**: the folder tree and editor, §7.5. | Proposed, done | 5 |
| **Archive project** | Hides the project and its memories from the space and briefings. Nothing is deleted. Linked folders stop matching. | Agreed, done | 3 |

### 7.3 Sessions timeline

| Control | What it does | Status | M |
|---|---|---|---|
| Timeline, newest first, grouped by day | Each session shows its title, client (Claude Code or Claude Desktop), project, and length or time. | Proposed, done | 3 |
| Filters | Client, project. | Proposed, done | 3 |
| Status per session | Summarized; waiting (no key, or queued); not summarized yet (older imported ones, summarized when first opened); failed. | Proposed, done | 3 |
| **Show archived** | Archived sessions, each with Restore. | Agreed, done | 3 |
| Click a session | Opens the session page. | Proposed, done | 3 |

### 7.4 Session page

| Control | What it does | Status | M |
|---|---|---|---|
| Summary | The session's summary, in serif. Editable like a memory, with history. | Proposed, done | 3 |
| Memories from this session | The facts and decisions extracted from it. Click to open; archive any that are wrong. | Proposed, done | 3 |
| **Transcript** (Claude Code only) | The full conversation, your messages and Claude's, loaded a page at a time as you scroll. Tool output is folded. | Proposed, done | 3 |
| Opening an older unsummarized session | Summarizes it automatically; the page shows "Summarizing…" and fills in when done. | Agreed, done | 3 |
| **Retry** | For a session whose summary failed. When Claude isn't signed in or the usage limit is reached, the page shows "Waiting for Claude" and a link to Settings instead. | Proposed, done | 3 |
| **Summarize again** | Replaces the summary (the old one stays in history) and re-runs extraction. | Proposed, done | 3 |
| **Project** picker | Moves a session filed under the wrong project, along with the memories taken from it. | Proposed, done | 3 |
| **Open folder** (Claude Code only) | Shows the session's working folder in Explorer. | Proposed, done | 3 |
| **Archive session** | Hides it from the timeline and briefings. Restorable. | Agreed, done | 3 |

### 7.5 Project documents

Real Markdown files in the project's folder. Claude reads and writes them with the same rules.

| Control | What it does | Status | M |
|---|---|---|---|
| Folder tree | Folders and documents. Expand, collapse, click to open. A document whose file was removed outside Kepler is marked "File missing" and can be put back from its history. | Proposed, done | 5 |
| **New document**, **New folder** | Create in the selected folder. A new folder becomes a real folder with its first document. A new document never replaces an existing one. | Proposed, done | 5 |
| Rename, Move (drag in the tree, or the **Move to** picker) | Same as `doc_move`. | Proposed, done | 5 |
| **Delete** | Moves it to the project's recycle folder. Undo brings it back. | Proposed, done | 5 |
| **Recycle folder** | At the bottom of the tree. Each item has **Restore**; **Empty** removes them for good after a confirm (app only). | Proposed, done | 5 |
| Reader | The document, rendered (GitHub-style Markdown: tables, task lists, code). Links between documents work. Raw HTML is dropped, pictures are not loaded, and web links are shown but not opened. | Proposed, done (web links: for the user to decide) | 5 |
| **Edit** / **Done** | Switches to a Markdown editor (plain text). Saves 1.5 seconds after typing stops; each save is kept in the document's history. A save never overwrites a change made meanwhile by Claude or another program: it stops and asks which text to keep. | Proposed, done | 5 |
| **History** | Earlier versions of the document, with compare and restore. | Agreed, done | 5 |
| **Open in editor** | Opens the file in the system's default editor. Edits made there are re-indexed. Only a `.md` file inside the data folder's `projects` is ever opened. | Proposed, done | 5 |
| Who changed it | "Last edited by Claude Code, Dec 2" above the document. | Proposed, done | 5 |

---

## 8. Settings

| Section | Controls | Status | M |
|---|---|---|---|
| ~~**Appearance**~~ | Removed 2026-12-04: dark only. | Agreed (removed) | 3 |
| **Graphics quality** | Auto (default), High, Balanced, Low (space spec §11). Shows the tier Auto picked. | Agreed, done | 3 |
| **Summary model** | `haiku` by default; changing it writes `summarizer.model` in `config.json`. Summaries run on the Claude subscription; there is no key to enter. | Proposed, done | 3 |
| **Claude** (Connect to Claude) | One section for every Claude app: a row each for Claude Code and Claude Desktop with its status (connected, not connected, needs reconnecting, not found on this PC) and its own **Disconnect**. One click on **Connect to Claude** connects every app found that needs it: Kepler's plugin in Claude Code, Kepler's server in Claude Desktop's config (wherever that install reads it); each file is backed up. **Review the changes** shows the exact diff first. When Claude Code can't be found: **Locate claude.exe…** and **Check again**. Afterwards it says to start a new Claude Code session and to restart Claude Desktop. | Agreed 2026-12-05, done | 3 |
| **Instructions for Claude Desktop** | The paragraph to paste into Claude's personal preferences, with **Copy**. | Proposed, done | 3 |
| **Ignored folders** | Folders marked "not a project" (§2.2), each with **Un-ignore**. | Agreed, done | 3 |
| **Background work** | Jobs waiting, running, failed. **Retry failed**. Pause and resume summarizing. | Proposed, done | 3 |
| **Search model** | Whether the local search model is downloaded, missing or damaged, and **Download model** (about 130 MB, from Hugging Face, logged under What leaves this PC). Without it search matches words only and new memories wait to be indexed. Added 2026-12-08: the installed app had no way to download it. | Proposed, done | 3 |
| **Import history** | When the last sweep ran; how many sessions are imported and how many summarized. **Summarize older sessions** shows the count, then runs (the same as `kepler import`). **Scan now**. | Agreed (import), controls Proposed, done | 3 |
| **Data folder** | Where it is, **Open in Explorer**, **Move…** (moves the data and reconnects Claude). | Proposed, done except **Move…** | 3 (Move… deferred to the M3 follow-ups) |
| **Backup and export** | Daily backup on or off, how many to keep. **Back up now**. **Restore from backup…** (after a confirm; the current state is backed up first). **Export everything** as Markdown and JSON. | Proposed, done | 3 |
| ~~**Fonts**~~ | Removed 2026-12-04: the fonts are bundled (Geist since 2026-12-05), nothing to find. | Agreed (removed) | 3 |
| **What leaves this PC** | A plain list: the Claude Code runs that write summaries (on the subscription, no key), the one-time embedding model download, update checks (GitHub Releases), and the anonymous usage count when it is on. Shows the last few outbound calls with time and purpose. | Proposed, done (update checks added 2026-12-10, usage count 2026-12-12) | 3 |
| **Updates** | One button, **Check for updates** (**Restart to update** once a version is ready), and one line answering it in words. Below it, since 2026-12-12, the **Share an anonymous daily usage count** checkbox (§8.2). | Agreed 2026-12-11, done | — |
| **About** | Version, data folder, link to the log folder, and the texture credits (Solar System Scope, CC BY 4.0). | Proposed, done | 3 |

### 8.1 In-app updates *(Agreed 2026-12-10, replacing "no auto-update in v1")*

| Feature | Details | Status |
|---|---|---|
| Checking | The installed app checks this repo's GitHub Releases 30 s after start and every 4 hours, through `electron-updater`. A development build never checks. A pre-release build (version with a `-` suffix) takes pre-releases; a stable build takes stable releases only. | Agreed, done |
| Download | In the background, checked against the sha512 in `latest.yml`. Differential when the old block map is there. Logged under What leaves this PC. | Agreed, done |
| Pop-up | Bottom left, as soon as a new version is found: "Kepler X is available. Downloading… N%", then "Kepler X is ready. Restart to update" with **Restart**. Each can be dismissed; dismissing the download one still lets the ready one come up. No silent install while the installer is unsigned: nothing installs until Restart. | Agreed 2026-12-11, done |
| Settings → Updates | Its own page: **Check for updates**, or **Restart to update** once ready, and one line with the answer in words (checking, up to date, downloading with a percentage, ready, or what went wrong). No other text. About keeps the version. | Agreed 2026-12-11, done |
| Restart | Stops the back end and the worker, then runs the installer silently and opens Kepler again. The installer ends Claude's `kepler mcp` processes; Claude's configs keep pointing at valid paths (the install folder never changes). Architecture §10. | Agreed, done |
| Not verified | A real update from one published release to the next: needs two releases. | Open |

### 8.2 Anonymous usage count *(2026-12-12)*

| Feature | Details | Status |
|---|---|---|
| Setting | **Settings → Updates → Share an anonymous daily usage count**, a checkbox, **off by default** (opt-in). Stored as `usagePing` in `config.json`. Help line: "Once a day, sends only the app version and Windows/Mac, so we can count active users. No ID, nothing about you." | Done |
| What is sent | `POST https://kepler-website.vercel.app/api/ping` with `{"version": "<app version>", "os": "windows" \| "mac"}` and nothing else: no ID, no machine details, nothing from the memory. Any other OS sends nothing. Logged in `network.log`, so it shows under What leaves this PC. | Done |
| When | Installed app only. 30 s after start (with the first update check), then a look every hour that sends when the local calendar day has changed, and once when the setting is turned on. At most once per local day: the day sent is kept as `usagePingLastSent` (YYYY-MM-DD) in `config.json`. | Done |
| Failures | Ignored, never shown, never slow the app (5 s timeout). Offline or unreachable: the next hourly look tries again. A timeout counts as sent for that day, since the website may have counted it. | Done |

---

## 9. States every screen has to handle

| State | What the user sees | Status |
|---|---|---|
| Empty store | The space shows the sun alone with one line of guidance and the New memory button. Lists say what will appear there. | Proposed |
| Claude not ready (not signed in, not found, usage limit) | Sessions show "waiting for Claude"; the status chip counts them. Everything else works. | Proposed, done |
| Claude not connected | Settings shows it; the status chip says so. | Proposed, done |
| Jobs pending or failed | Status chip and Settings → Background work. | Proposed, done |
| Session not summarized | Opening it summarizes it; the page shows "Summarizing…" meanwhile. | Agreed, done |
| Offline | Summaries wait and retry. Everything else works. | Proposed |
| Fonts missing | The free fallbacks are used, silently except in Settings. | Agreed, done |

---

## 10. First-run setup *(Proposed, from milestone 3)*

Shown the first time the app opens. Each step can be skipped and done later in Settings. Built in milestone 3; **Skip setup** or **Done** records `firstRunDone` in `config.json`, so it shows once per data folder.

| Step | What it does |
|---|---|
| 1. Welcome | One line on what Kepler does and that everything stays on this PC. |
| 2. Summaries | Explains that summaries run on the Claude subscription through Claude Code, with no key. Checks that `claude` is found and signed in. |
| 3. Search by meaning | The Search model section: **Download model**, or Skip and do it later in Settings. |
| 4. Connect to Claude | As in Settings: one click for every Claude app, with Review the changes beside it; Claude Desktop's preferences paragraph to copy once it is connected. |
| 5. Import history | "Found 214 sessions. Summarize the 38 from the last 30 days, one at a time in the background?" **Summarize** or **Not now**. The raw copies are kept either way. Skipped if `kepler import` already ran. |
| 6. Done | Opens the space (with the List sheet until milestone 4). |

No tray icon and no start-with-Windows: background work runs without the app. *(Agreed)*

---

## 11. Rules that apply everywhere

### 11.1 Who can do what

A check that nothing is missing. "Claude" means Claude Code or Claude Desktop through the tools in §1.

| Thing | Create | Change | Archive / restore | Remove for good |
|---|---|---|---|---|
| Memory | Claude, user, summarizer (extraction, add only) | Claude, user | Claude, user | User only |
| Version | Automatically on every change | Never | Restore an old version: Claude, user | With its memory |
| Link | Claude, user, summarizer | — | Remove: Claude, user | — |
| Project | Claude, user | Claude, user | Claude, user | — (archive only) |
| Linked or ignored folder | Claude, user | Move a link: Claude, user | Unlink or un-ignore: Claude, user | — |
| Session | Hooks, Claude Desktop, import | Summary, project: Claude, user, summarizer (its own session's summary only). Summarize again: user | Claude, user | — (archive only) |
| Document | Claude, user, outside editors | Claude, user, outside editors | Recycle and restore: Claude, user | Empty recycle: user only |
| Job | Hooks, app, worker | — | Retry, pause: user | — |

### 11.2 Undo and history

- Every change to a memory or document, from anyone, is a version. Nothing is overwritten without trace. *(Agreed)*
- Changes made in the app show a short **Undo** toast; `Ctrl+Z` does the same. *(Proposed, done)*
- Archive is the way to remove things. Only **Delete forever** and **Empty recycle folder** remove for good, both after a confirm, both app only. *(Agreed)*

### 11.3 Accessibility

- Every control is reachable by keyboard, with a visible focus ring in both modes. *(Proposed: spec §7.4)*
- The space can't be fully used by keyboard, so the List sheet is the equivalent: everything the space does, List can do. Labels are real DOM text. *(Agreed: List kept as the fallback)*
- When WebGL isn't available, the app opens on the List sheet and says why in Settings. *(Proposed, done)*
- Reduced motion is respected everywhere. *(Agreed)*

---

## 12. Later, not in v1

- **Assistant panel** in the app, with an API key of its own (the only feature that would need one), "fix it by talking", undo chips, and **voice dictation with local Whisper** (engine already chosen). Kept out for now *(Agreed 2026-12-02)*; its design stays in spec §7.3 for when it comes back. Until then, fixing memory by talking happens in Claude Code or Claude Desktop through the tools in §1.
- Also listed in spec §2 and §12: cloud mode and phone, claude.ai web and mobile, cloud Claude Code sessions, full chat transcripts (data-export import, browser extension), Claude controlling the app's views, other LLMs, more than one user.
