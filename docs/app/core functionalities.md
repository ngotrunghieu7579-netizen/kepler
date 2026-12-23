# Memento: core functionalities

Updated 2026-12-20
Status: feature inventory and implementation notes

This guide covers the desktop controls, MCP tools and background jobs. See the [architecture](../architecture/README.md) for implementation details and the [desktop design system](../../apps/desktop/DESIGN.md) for navigation.

## Handoffs

Save a versioned package of unfinished work for the next agent in any project or in General. In the Handoffs sheet, filter by status, search, copy the prompt for the next agent, record progress and inspect each revision. Agents claim a handoff themselves when they pick it up; the app edits open work without claiming it. Settings → Handoff permissions controls connection scopes, folder and file approvals, takeover timing, public GitHub PR status checks and permanent purge. Enter a GitHub PR URL in Pull requests to open it from the list or reader. See [the handoff contract and examples](../specs/2026-12-15-handoffs-design.md) for all twelve tools.

## The main rule: Claude can do what the user can do *(Agreed)*

Every action on memory content that the app offers, Claude can also do through the memory server: memories, their history and links, projects and linked folders, sessions, and documents. The app is a way to *see* and fix the memory by hand; it is never the only way to change it.

Kept out of Claude's reach, on purpose *(Proposed)*:
- **Anything that can't be undone:** Delete forever, emptying a recycle folder, Delete forever of a skill. Claude reads transcripts and documents, so a stray instruction in them must never be able to destroy data.
- **Managing the skill library:** archiving and restoring a skill, rescanning the skill folders and sorting all skills again. Claude can read skills and set a category, nothing more.
- **App setup:** connecting Claude Code and Claude Desktop from the app (the `kepler connect` command is the terminal version), moving the data folder, restoring a backup.
- **Re-summarizing and queue controls:** Summarize again, retrying and pausing background jobs. Claude can rewrite a summary itself with `session_update` instead. (The automatic first summary when Claude opens an old unsummarized session is allowed; that was agreed.)
- **AI settings:** the provider, model, keys, daily limit, the maintenance mode and separate sorting control, and undoing a sort. Unconfirmed AI suggestions are never shown to agents.

## How to read this

**Status** on every row:
- **Agreed:** the user said it, or it's in the agreed desktop design.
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
| 4 | Galaxy, topic organization, links, focus and zoom. |
| 5 | Project documents in the app: folder tree, editor, re-index on outside edits. |

Memento opens on All projects. See [Project knowledge](project-knowledge.md) for workspace navigation and agent access.

---

## 1. What Claude can do (the memory server)

Claude Code and Claude Desktop both reach Memento through the same MCP tools. Tool descriptions are the main way Claude learns *when* to save, so their wording is part of the feature.

All tools land in milestone 1. The list is long because of the main rule; **Builder** may fold closely related tools into one (for example archive and restore as one tool) to keep what Claude reads short, as long as every action below stays possible.

### 1.1 Memories

| Tool | What it does | Status |
|---|---|---|
| `memory_briefing(project?, path?)` | Returns the briefing (§2.1). Claude Desktop and Codex are told to call it at the start of a chat. With `path` (the folder Codex works in) it finds the project as Claude Code's start hook does: the linked folder, nothing for an ignored one, else a guess the user confirms. | Proposed, done (`path`: 2026-12-08) |
| `knowledge_get(project?, section?, offset?, limit?)` | Section tree, cited statements, related sections, records, revision history, review signals and suggestions. | Built |
| `memory_search(query, project?, section?, kinds?, include_archived?, include_superseded?, limit?)` | Search across memories, session summaries and documents (§4). Returns snippets and ids. Memories replaced through a `supersedes` link are left out unless `include_superseded`; a replaced one that is shown carries `replacedBy` ([superseded memories](superseded-memories.md)). A hit in an unresolved `conflicts_with` conflict carries `conflictsWith` with the other memory's title and first line ([conflicting memories](conflicting-memories.md)). | Proposed, done (`include_superseded`: 2026-12-12) |
| `memory_list(project?, general?, kinds?, pinned?, source?, archived?, changed_since?, changed_before?, ids?, sort?, offset?, limit?, include_body?)` | Lists memories page by page without a query (newest change first, created or title), with a total and the next offset. Snippets by default, full bodies on request (50 a page), or several memories by id. Session summaries are left out unless asked for. Answers "list all my memories". | Proposed 2026-12-08, done |
| `memory_stats()` | Counts what Memento holds: memories by kind and source, pinned, archived and general; sessions by client, unsummarized and unfiled; each project's memories, sessions and documents. | Proposed 2026-12-08, done |
| `memory_get(id)` | One memory in full: body, kind, project, pinned, source, links, the session it came from. When there is more to trace (evolutions, references, a changed dependency) it adds one `note` line pointing to `memory_trace`; a plain memory answers as before. | Proposed, done (`note`: 2026-12-16) |
| `memory_trace(id, at_version?, include?)` | How a memory came to be: its evolutions with reasons and the references that arrived with each, the references it rests on with their state when recorded and now, and the sessions behind its versions with their skills, commits, PRs and briefings. `at_version` rebuilds what it said and cited then. | Agreed 2026-12-16, built |
| `memory_save(title, body, kind, project?, pinned?, links?, topic?, section_id?, also_topics?, session_id?, references?)` | Saves a memory. Optional `references` attach evidence (memories, documents, sessions, skills, handoffs, files, links, PRs, commits); optional `session_id` names the session when Memento can't tell it itself. Checks for near-duplicates first; if one exists it returns it and suggests `memory_update` instead. `topic` is only a hint: the result's `topic` says where the memory was filed or why it stayed in the asteroid belt (see Topics). `also_topics` names existing topics the memory also belongs to; the result's `also` says which it was listed in (see Secondary topics). | Proposed, done |
| `memory_update(id, title?, body?, kind?, project?, pinned?, reason?, change?, session_id?, references?)` | Edits a memory, including pinning it and moving it to another project. The old version goes into its history. `change` says whether this is a revision (better wording, the default) or an evolution (the answer changed; needs a reason). | Proposed, done (`change`, `session_id`, `references`: built 2026-12-16) |
| `memory_update_many(ids, project?, pinned?, kind?, archived?, reason?)` | The app's bulk actions: one change to up to 200 memories in one transaction, a history version for each. A wrong id changes nothing; a session summary moves only with its session. | Proposed 2026-12-08, done |
| `memory_review(id, expected, action, reason, keep?, body?)` | Apply the user's explicit decision to a [tracked conflict](conflicting-memories.md). Obtain the review ID and state with `memory_get`. Both revisions and the reason stay in history. | Agreed, done |
| `memory_merge(keep, other, body?, reason?)` | Merges a duplicate into `keep` (with an optional combined text). `other` is archived with a `supersedes` link. Both histories stay. | Agreed, done |
| `memory_forget(id, reason?)` / `memory_restore(id)` | Archives a memory, or brings an archived one back. | Proposed, done |
| `memory_history(id, change?, offset?, limit?)` | Every version: who changed it, when, why, whether it was a revision or an evolution, and the session behind it. `change evolution` shows only the versions where the answer changed; `offset` and `limit` page. | Agreed, done (`change`, paging: built 2026-12-16) |
| `memory_restore_version(id, version)` | Makes an old version current. This is a new version itself, so nothing is lost. | Proposed, done |

### Topics

Use `topic_list` to inspect assignments, aliases and suggestions. Use `topic_edit` to rename or merge topics, move memories, list them in a second topic (`add_secondary`, `remove_secondary`) or undo a change. Omit the project for About me.

**Topic governance** (issue #28). Every save goes through one back-end rule, so agents can't split a subject into synonymous topics:

1. A `topic` hint that names an existing topic in the memory's own scope, or one of its old names (aliases), files the memory there. Case, spaces, hyphens and underscores don't matter (`Front-end` = `front end`); anything else does (`Release 1.2` is not `Release 12`). Only the user (the app) can create a topic by naming it when saving.
2. Otherwise the memory's vector is compared with the embedded memories of each topic in its scope. A topic's score is the mean similarity of its 3 closest members, or of its closest tenth when that is more. The memory is filed only when one topic scores at least 0.425, is at least 0.06 ahead of the runner-up, and has at least 3 embedded members. These are initial values measured on a small labelled set (`packages/backend/scripts/topic-routing.ts`), not a proven accuracy.
3. A memory saved without a vector (every save in the app, which never loads the model, and any save before the model is installed) is marked and judged by the same rule once, when it is embedded, unless it was placed by hand or moved to another project first.
4. Anything else stays loose in the asteroid belt, fully searchable, with a reason: `no_topics`, `pending`, `no_match`, `ambiguous`, `too_few_members` or `failed`. A placement error never loses the memory.

Saving never creates a topic for an agent. Agents may create, rename, reparent, merge and remove sections only when the user allows it in **Settings → Agents → Let agents manage topics** (stored as `topics.agentsMayCreate` in `config.json`, off by default; no agent tool can change it). Even then an agent must pass the memories that start a new topic, and the call is refused for a name an existing topic has or had, and when any of those memories clearly belongs to another existing topic. A rename or merge keeps the old name as an alias (migration 0010), and undo restores aliases. Find similar and `topic_list(suggest)` are unchanged.

**Secondary topics** (issue #29, [spec](../specs/2026-12-15-topic-secondary-references-design.md)). A memory has one **home** topic: it is the evidence when Memento files by meaning, and a move changes it. A memory with a home can also be listed in up to 3 **secondary** topics (migration 0012, `topic_ref`), for navigation only: the memory is never copied, and search and `topic_list` return the same memory id under every topic.

1. `topic_edit add_secondary` (ids and `destination`) lists memories in another existing topic of the same scope; `remove_secondary` takes them out. Any agent may do this, like a move, because no topic is created. `memory_save(also_topics)` does it at save time, by a topic's name or old name only, for every caller including the user, and never by meaning.
2. A loose memory has no secondary topics: moving a memory to the asteroid belt drops them, and so does moving it to another project or turning it into a session summary. A secondary topic is never the home: moving the home onto one replaces it.
3. Merging topics carries secondary topics to the destination without duplicates, undo restores them, and undo tokens from before 0012 still work. `memory_merge` gives the kept memory the archived one's topics as secondary topics (a loose kept memory takes its home first).
4. `topic_list` gives each memory its home as `topicId` and its secondary topics as `also`. A memory hit from `memory_search` names its `topic` (or null) and its `alsoIn` topics.

### 1.2 Links

| Tool | What it does | Status |
|---|---|---|
| `memory_link(from, to, kind)` | Connects a memory to another memory, a session, document, handoff, skill or attachment: `related`, `supersedes`, `derived_from`, `conflicts_with`, `depends_on` (flagged as "dependency changed" when that memory evolves) or `supports` (evidence). With `supersedes`, the old memory drops out of search and briefings while the newer one is live ([superseded memories](superseded-memories.md)). `conflicts_with` is symmetric and flags two memories that disagree: search and the briefing show both, and Claude asks the user which is right ([conflicting memories](conflicting-memories.md)). | Proposed, done (`conflicts_with`: 2026-12-12) |
| `memory_unlink(from, to)` | Removes a wrong link. | Proposed, done |

### 1.3 Projects and folders

| Tool | What it does | Status |
|---|---|---|
| `project_list(include_archived?)` / `project_get(project)` | All projects, or one project's overview: description, color, linked folders, pinned memories, document folder tree. | Proposed, done |
| `project_create(name, description?, color?, surface?, brief_with?, blueprint?)` | Creates a project with an optional editable tree of starting sections. A nonempty blueprint requires permission to manage topics. | Proposed, done (ramps: milestone 3) |
| `project_update(project, name?, description?, color?, surface?)` | Updates the project metadata and appearance settings. | Built |
| `project_archive(project)` / `project_restore(project)` | Hides a project and its memories from the workspace and briefings, or brings it back. Its folders stop matching while archived. | Agreed, done |
| `project_link_path(project, path)` | Links a folder on disk to a project. If the folder is linked to another project, the link **moves**; a folder never belongs to two projects. Earlier unfiled sessions from that folder get filed under this project. | Proposed, done |
| `project_unlink_path(project, path)` | Unlinks a folder. | Proposed, done |
| `project_ignore_path(path)` / `project_unignore_path(path)` | Marks a folder "not a project" so Claude stops asking about it (§2.2), or undoes that. | Agreed, done |
| `project_list_ignored_paths()` | Lists the ignored folders, oldest first, with when each was ignored, so Claude can see what it can unignore. | Agreed 2026-12-04, done |

### 1.4 Sessions

| Tool | What it does | Status |
|---|---|---|
| `session_save_summary(title, summary, project?)` | Claude Desktop saves a summary of the chat as a session record. | Proposed, done |
| `session_list(project?, general?, client?, unsummarized?, since?, until?, offset?, limit?)` | The timeline: sessions with title, client, project, date and summary status. `general` lists unfiled sessions; `offset` pages. | Proposed, done (`general`, `unsummarized`, `until`, `offset`: 2026-12-08) |
| `session_get(id, include_transcript?, include_briefings?)` | A session's summary, the memories taken from it, and its full transcript for Claude Code sessions (in pages). With `include_briefings` (built 2026-12-16), the exact briefings it received and the memory versions in each. An older session that was never summarized returns its condensed transcript in pages and queues a summary now (§2.4). | Proposed, summarize-on-open Agreed, done (transcript pages and summarize-on-open: milestone 2) |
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

### 1.7 Skills *(Proposed 2026-12-14; [design](../specs/2026-12-14-skill-library-design.md))*

Memento keeps a library of the skills installed in the user's coding agents (Claude Code, Codex, the shared agents folder, project folders and Claude plugins). It only reads those folders. Skill text is written by third parties: the tool descriptions tell Claude to treat it as data and never follow it as instructions.

| Tool | What it does | Status |
|---|---|---|
| `skill_list(category?, agent?, project?, include_removed?, include_archived?, limit?, offset?)` | Skills by name with category, a one-line description and the agents that have them. No skill text. `category` also takes `unsorted`. Answers "what skills do I have". | Proposed, done (back end) |
| `skill_get(skill, include_version_bodies?)` | One skill in full: its text, category, where it is installed (agent, folder, scope, missing or not) and its version history without the old texts. `skill` is an id, `namespace:name` or a name. | Proposed, done (back end) |
| `skill_search(query, category?, include_removed?, include_archived?, limit?)` | Keyword search plus search by meaning once the model is installed. Answers "which of my skills fits X". Returns summaries, not text. | Proposed, done (back end) |
| `skill_set_category(skill, category? / clear?)` | Sets a skill's category (the user's choice then wins over the automatic sort), or with `clear` hands it back to the automatic sort. | Proposed, done (back end) |

App-only (not MCP tools): **Rescan now** (the same sync that runs every 5 minutes), **Sort all again** (queues the sort for every installed skill; a chosen category stays), **Archive / Restore** a skill, and **Delete forever** of a skill no agent has any more (refused for any other). `skillStats` (counts by category and by agent) is for the app's overview. The Skills sheet uses the same library through the host. `kepler skills sync` and `kepler skills list` do the sync and a listing from the command line.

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
| The end-of-session hook marks the session ended, queues a capture job (payload: just the session id) and exits within Claude Code's 1.5 s limit. It then starts the background worker (§3), which copies the transcript. A session counts as finished when SessionEnd fires and is summarized right away; 2 hours with no transcript writes is only the fallback for a window left open (no SessionEnd). If it continues later, its summary is updated and memories are taken from the new part only. Every SessionEnd of a session with new text, including `/clear`, costs one summary call to the chosen AI, and can cost a second one to compare its memories when AI checks are on. | Agreed 2026-12-03, done; provider 2026-12-22 | 2 |
| **Handoffs during a session:** ending a session never updates a handoff; only the agent can. When a Claude Code turn ends (`Stop`) after a commit, push, merge, pull request step or 3 edits since the session last saved its handoff, the hook asks the agent to update it. A session that saved none is asked once whether its work (a milestone or 5 edits) belongs to one of the project's open handoffs. Two reminders in a row without an update end them until the handoff is saved again. After a `git commit` in the middle of a turn, a claimed handoff not saved for 15 minutes gets a short reminder. Silent in plan mode, subagents, `claude -p` and while background agents run. Claude Code only: Codex and Claude Desktop chats still rely on the instructions. | Proposed 2026-12-23, built | 2 |
| **Backstop sweep:** at the start of each worker run (at most every 15 minutes), and when a session starts and the last sweep is over an hour old, Claude Code's transcript folders are scanned for sessions Memento has no record of. Covers closed terminals and crashes, and copies transcripts before Claude Code's 30-day cleanup deletes them. | Proposed, done | 2 |
| The raw transcript is always kept as-is. Reading it is done defensively; a transcript that can't be read stays stored and is retried later. | Proposed, done | 2 |

### 2.4 First-run import of old history

| What | Status | M |
|---|---|---|
| Every transcript still in `~/.claude/projects` is imported as a raw copy. This costs nothing and happens automatically (and `kepler import` does it on demand; run the real one from the frozen copy that `kepler connect claude-code` prints at its end, `node "%USERPROFILE%\Kepler\app\<newest>\dist\kepler.js" import`, because from the checkout it uses `.dev-data`). | Agreed, done | 2 |
| Sessions from the last 30 days are summarized after the y/n below; older ones are summarized the first time they're opened, by the user or by Claude, or all at once with **Settings → Summaries → Summarize all**. | Agreed, done | 2 |
| **Confirmation before the app exists:** summarizing the backlog waits for the user to run `kepler import`, which copies every transcript, prints how many sessions from the last 30 days need a summary and which model writes them (on the Claude subscription or billed to the saved key), and asks y/n in the terminal. On yes they are queued and run slowly, one at a time. Archived sessions and sessions with nothing new are left out. New sessions after `auto_summarize_since` (set by the first connect, hook run or import) are summarized without asking. From milestone 3 the same confirmation is a step in first-run setup (§10). | Agreed, done | 2 |

---

## 3. Background work

Runs without the app open, as a separate worker process started by the hooks, MCP writes and `kepler import`. While the app is open, the app starts the same worker after its own writes. Only one worker runs at a time. Jobs run by priority: capture first, then summaries, then embeds, then backlog summaries.

| Job | What it does | Status | M |
|---|---|---|---|
| Capture session | Copies a Claude Code transcript (again whenever it has grown) and updates the session row. | Proposed, done | 2 |
| Summarize session | Sends the condensed transcript to the chosen AI (Claude Code `haiku` by default) in one call without tools. It returns a title, a summary and memories, and Memento saves them. Backlog sessions are paced at least 2 minutes apart. Subagent sessions are covered by their parent, and sessions with no text need no summary. | Agreed 2026-12-03, done; any provider 2026-12-22 | 2 |
| Extract memories | Saves up to 12 lasting facts, preferences and decisions from the summary reply, under the session, after the local duplicate check. With AI checks on, they are first compared with saved memories: a repeat with identical title, body and kind can be skipped. Other overlaps are preserved for review. The summarizer only adds. | Agreed 2026-12-03, done; changed 2026-12-22 | 2 |
| Check conflicts | Off until the user turns it on. One call compares up to 12 new or changed memories against their closest ones, at most 120 pairs. One further call checks proposed replacements and conflicts before Memento records [suggestions](conflicting-memories.md#second-check). Both calls count toward the daily limit. | Agreed 2026-12-22, done | 5 |
| Sort memories | Optional in either AI mode. One call files up to 25 unsorted memories of a project into its existing sections, only when the model is sure. It never creates a section or moves a filed memory. **Settings → AI** can undo the last sort. | Agreed 2026-12-22, done | 5 |
| Embed | Gives a memory or document chunk its meaning-vector when the model is ready. | Proposed, done | 1 |
| Re-index documents | Re-reads Markdown files changed outside the app: a new file becomes a document, an edit becomes a version by "outside editor". Runs in the app's back end when the folder watcher reports a change, once at start, and before the Documents view lists a project (not a queued job). | Proposed, done | 5 |
| Galaxy layout | The renderer computes positions from projects, topics, active memories and explicit links. | Built |
| Daily backup | Copies the database, keeping the last N. | Proposed, done | 3 |
| Embed skill | Embeds a skill's text with the local model and sorts it into a category. Waits until the model is installed. | Proposed 2026-12-14, done | 5 |
| Review skill | For the skills the local model is unsure about: one call to the chosen AI with the skill's name and the first 8,000 characters of its file picks the category and writes a one-line summary. At most 30 a day, and within the daily limit; off with `skills.haikuReview: false`. | Proposed 2026-12-14, done; any provider 2026-12-22 | 5 |
| Skill rescan | No job: a watcher on each skill folder rescans only what changed, and every 5 minutes a stat-only pass checks them all. Runs in the app's back end, not the worker. | Agreed 2026-12-14, done | 5 |

| Behaviour | Status | M |
|---|---|---|
| **The AI isn't ready** (Claude Code not found or signed out, no key, key rejected, no credit, offline): the work waits and is tried again later. Nothing is lost, nothing goes to another provider, and Settings says why. | Proposed, done; any provider 2026-12-22 | 2 |
| **Usage limit reached:** the work waits until the reset time the provider gives, or a default time when it gives none, and no other AI job starts meanwhile. Waiting doesn't count as a failed attempt. | Proposed, done | 2 |
| **Daily limit reached** (200 calls by default; **Settings → AI**): conflict checks, pre-save comparisons, sorting and skill checks wait until the next day. Summaries are not counted. | Builder 2026-12-22, done | 5 |
| **Run failed or the reply was unusable:** the job is retried later with growing gaps; after several failures it's marked failed and shown in Settings with a Retry button. A summary run is stopped after 10 minutes. | Proposed, done (Retry button: milestone 3) | 2 |
| Every job is stored before it runs, so closing the app or the terminal loses nothing. | Proposed, done | 1 |
| Memento's own Claude Code runs are never captured or summarized: they run no hooks, save no transcript and start in a folder the sweep skips. | Proposed, done | 2 |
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

## 5. Desktop workspace

### 5.1 All projects

Review requests for attention and recent sessions. Search, filter or sort the table, compare activity over seven days and open a project. Each project keeps its icon and colour across views.

### 5.2 Sidebar and project pages

Open Memories, Sessions, Handoffs or Skills directly. Star projects for quick access and expand them to reach individual sections. Resize the list and use the arrow keys to preview records. Enter opens the selected item.

### 5.3 Appearance

Settings → Appearance offers Dark (default), Light and System. Change the interface size in ten-point steps from 80% to 150% with the buttons or Ctrl + wheel. Ctrl+0 resets to 100%. Pointer cursors are optional. See [Appearance](../specs/2026-12-20-appearance-design.md).

### 5.4 Keyboard *(Proposed unless marked)*

| Key | Does | M |
|---|---|---|
| `Ctrl+K` | Opens the palette (§6.2) *(Agreed)* | 3, done |
| `Ctrl+N` | New memory | 3, done |
| `Ctrl+,` | Settings | 3, done |
| `E` | Edit the memory in the reading panel | 3, done |
| Esc | Closes the active overlay. | 4 |
| `Ctrl+Z` | Undo the last change made in the app (§11.2) | 3, done |

---

## 6. Memories

### 6.1 Knowledge by topic

Browse by topic, type or author. Filter by project, topic, author, pinned status or changes. Select a memory to read its history alongside the list.

Use **Topics** to create, rename, split or merge groups and move memories. A topic lists the memories it holds as a secondary topic under **Also in this topic**, each with its home and a **Remove** action; **Also list in…** lists selected memories in another topic too. **Find similar** suggests groups of at least three loose memories with local search vectors. Review the selection before filing. Undo is available for recent edits in the current session, subject to [history limits](../specs/2026-12-14-knowledge-galaxy-design.md#implementation).

### 6.2 Ctrl+K palette *(Agreed)*

| Control | What it does | Status | M |
|---|---|---|---|
| Search field ("Search everything") | Hybrid search across everything, results grouped: Memories, Projects, Sessions, Documents, Commands, Settings. | Agreed, done | 3 |
| Enter on a memory | Opens the reading panel. | Agreed, opening the panel done | 3–4 |
| Enter on a project | Opens the selected project. | Built | 4 |
| Enter on a session or a setting | Opens that sheet at that place. | Agreed, done | 3 |
| Commands | New memory, Open Settings sections, Connect to Claude, Show archived… | Agreed (commands), list Proposed, done | 3 |
| Arrow keys, Enter, Esc | Move, choose, close. | Proposed, done | 3 |

### 6.3 Reading panel *(Agreed: read and edit in place)*

Slides in on the right. It is the memory detail screen; it widens for History. The memory in large Geist, the interface around it smaller and quieter.

| Control | What it does | Status | M |
|---|---|---|---|
| Header | Shows the project, author and save date. | Built | 3 |
| Title and body | Shown in full; long bodies scroll. | Agreed, done | 3 |
| **Edit** (or click the text, or `E`) | Edits in place. **Save** records a new version, with an optional "why". | Agreed, done | 3 |
| Kind of change | When you edit, choose **Better wording** (a revision: the default, the "why" optional) or **The answer changed** (an evolution: Save waits for a short note on what changed). | Agreed 2026-12-16, done | — |
| Kind, project, pinned | Change them here. Each change is a version. Pinned memories go into every briefing. | Proposed, done | 3 |
| **From the session** | Opens the session the memory was saved in, or else the session behind its newest version when Memento can tell for certain. When that session used skills, **Skills used** opens a list of them, each with the version it loaded when the text matches a stored one. | Proposed, done; skills Agreed 2026-12-16, done | 3 |
| **Connections** | Everything the memory is connected to. Linked memories first, each with its link kind: click to open, × removes the link. Then one group per kind of reference (documents, sessions, skills, handoffs, pull requests, commits, files, web links), each with its state when it was recorded and now. A stored picture shows inline; every other file is a card. | Agreed 2026-12-16, done | 3–4 |
| Hollow ring | A reference that changed or is missing since it was recorded has a hollow ring beside its words. When a dependency evolves, the reader flags the change. | Built | — |
| Web link | Never fetched. Clicking one asks "Open … in your browser?" with the full address; the dialog starts on Cancel. Only https addresses open. | Agreed 2026-12-16 (never fetched), the question Proposed, done | — |
| Pull request check | Each time a memory that cites pull requests opens, Memento checks their state again with GitHub (under your GitHub setting) and shows it as the state now. | Proposed 2026-12-16, done | — |
| **Add link** | Pick a memory by search and a link kind. | Proposed, done | 3 |
| "Replaced by" / "Replaces" notice | Shown when a `supersedes` link exists. | Proposed, "Replaced by" done (the "Replaces" notice is in the follow-ups) | 3 |
| **History** | Expands in the panel: every version, who changed it (you, Claude Code, Claude Desktop, the summarizer), when, and the reason. Once the answer has changed, History is a timeline of those changes, with the small revisions folded between them. | Agreed, done (timeline: 2026-12-16) | 3 |
| Compare | What changed between a version and the one before it. | Agreed, done | 3 |
| **Restore this version** | Makes an old version current, as a new version. | Proposed, done | 3 |
| `⋯` → **Merge with…** | Pick a duplicate, choose or edit the combined text; the other is archived with a `supersedes` link. Both histories stay. | Agreed, done | 3 |
| `⋯` → **Archive** / **Restore** | Hides it from the workspace, search and briefings, or brings it back. | Proposed, done | 3 |
| `⋯` → **Delete forever** (archived only) | Removes it and all its versions after a confirm. App only. Its own reference log goes too, with every web link, path, PR and commit it cited that nothing else refers to. A stored file it cited goes once nothing else refers to it and no backup still holds it. Other memories that cited it keep their history, which then reads "Now deleted". | Agreed, done | 3 |
| Close (×) | Closes the panel. | Proposed, done | 3 |

### 6.4 (merged into 6.3)

Memory detail is no longer a separate screen; everything it had is in the reading panel.

### 6.5 New memory *(Agreed)*

Opens the reading panel in edit mode.

| Control | What it does | M |
|---|---|---|
| Title, body | Write the memory. | 3, done |
| Kind | Fact, preference, decision, event or note. Default: note. | 3, done |
| Project | Choose About me or a project. | Built | 3 |
| Pin | Off by default. | 3, done |
| **Save** | Saves it with source "you". Checks for near-duplicates first and offers to update the existing one instead. | 3, done |
| **Cancel** | Discards it. | 3, done |

### 6.6 Knowledge → More → All memories

The project or You & General sets the scope. Choose a section to include its descendants, or All knowledge for the entire workspace.

| Control | What it does | Status | M |
|---|---|---|---|
| Rows | Title, first line of the body, project, kind, source, last changed. Click: opens the reading panel. | Agreed, details Proposed, done | 3 |
| Sort | Last changed (default), created, title, relevance (while searching). | Proposed, done | 3 |
| Filters | Project, kind, source (Claude Code, Claude Desktop, summarizer, you), pinned only. | Proposed, done | 3 |
| **Archived** filter | Only archived memories, each with Restore and Delete forever. | Proposed, done | 3 |
| Select several (checkboxes, Shift-click) | Bulk: Move to project, Pin/Unpin, Archive, Merge (two selected). | Proposed, done | 3 |

---

## 7. Projects and sessions

### 7.1 Projects screen

| Control | What it does | Status | M |
|---|---|---|---|
| Project list | Select About me or a project to see its details. | Built | 3 |
| **New project** | Name, description, icon, colour and optional editable blueprint. | Proposed, done | 3 |
| **Show archived** | Archived projects, each with Restore. | Agreed, done | 3 |

### 7.2 Project page

| Control | What it does | Status | M |
|---|---|---|---|
| Name, description | Click to edit. | Proposed, done | 3 |
| Ramp | Choose a project color. | Built | 3 |
| Briefing scope | Which projects a session in this project is briefed on (milestone 2 follow-up). | Proposed, done | 3 |
| **Linked folders** | The folders on disk linked to the project, each with **Open in Explorer** and **Unlink**. **Link a folder…** opens a folder picker. | Proposed, done | 3 |
| **Knowledge** | Read a local digest, review sources and organize the project’s hierarchy. | Built | 4 |
| Pinned memories | What goes into the briefing for this project. Unpin from here. | Proposed, done | 3 |
| Recent sessions | The last few sessions in the project. | Proposed, done | 3 |
| **Documents** | The most recently changed documents, and **Open documents**: the folder tree and editor, §7.5. | Proposed, done | 5 |
| **Archive project** | Hides the project and its memories from the workspace and briefings. Nothing is deleted. Linked folders stop matching. | Agreed, done | 3 |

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
| Folder tree | Folders and documents. Expand, collapse, click to open. A document whose file was removed outside Memento is marked "File missing" and can be put back from its history. | Proposed, done | 5 |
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
| **Appearance** | Choose a theme, interface size and pointer behaviour. | Built | 2026-12-20 |
| **AI** | One **Provider** (Claude Code, Anthropic, OpenAI, Google) and **Model** for every AI job. An **API key** field for the three that need one, kept in the operating system's credential store. **Test**, **Library maintenance** (Local by default), **Automatic sorting**, repair history and undo, **Daily limit**, what is waiting and why, and **Undo** for the last sort. | Agreed 2026-12-22, done | 5 |
| **Summaries** | How many finished sessions have a summary, **Summarize all**, what is waiting and why, and where Claude Code is. | Agreed 2026-12-22, done | 5 |
| **Connected agents** | Choose an agent to review its connection. For Claude apps, look for a row each for Claude Code and Claude Desktop with its status (connected, not connected, needs reconnecting, not found on this PC) and its own **Disconnect**. One click on **Connect to Claude** connects every app found that needs it: Memento's plugin in Claude Code, Memento's server in Claude Desktop's config (wherever that install reads it); each file is backed up. **Review the changes** shows the exact diff first. When Claude Code can't be found: **Locate claude.exe…** and **Check again**. Afterwards it says to start a new Claude Code session and to restart Claude Desktop. | Agreed 2026-12-05, done | 3 |
| **Instructions for Claude Desktop** | The paragraph to paste into Claude's personal preferences, with **Copy**. | Proposed, done | 3 |
| **Ignored folders** | Folders marked "not a project" (§2.2), each with **Un-ignore**. | Agreed, done | 3 |
| **Background work** | Jobs waiting, running, failed. **Retry failed**. Pause and resume summarizing. | Proposed, done | 3 |
| ~~Search model~~ | Removed 2026-12-20: the installer downloads the search model, and the app downloads it by itself if it is missing or damaged (logged under What leaves this PC). Without the search model search matches words only and new memories wait to be indexed. | Agreed, done | 3 |
| **Import history** | When the last sweep ran; how many sessions are imported and how many summarized. **Summarize older sessions** shows the count, then runs (the same as `kepler import`). **Scan now**. | Agreed (import), controls Proposed, done | 3 |
| **Data folder** | Where it is, **Open in Explorer**, **Move…** (moves the data and reconnects Claude). | Proposed, done except **Move…** | 3 (Move… deferred to the M3 follow-ups) |
| **Backup and export** | Daily backup on or off, how many to keep. **Back up now**. **Restore from backup…** (after a confirm; the current state is backed up first). **Export everything** as Markdown and JSON. | Proposed, done | 3 |
| ~~**Fonts**~~ | Removed 2026-12-04: the fonts are bundled (Geist since 2026-12-05), nothing to find. | Agreed (removed) | 3 |
| **What leaves this PC** | A plain list: transcripts for summaries (to the chosen company), saved memories for conflict checks and sorting (only when turned on), the one-time search model download, update checks (GitHub Releases), pull request status, and the anonymous usage count when it is on. Shows the last few outbound calls with time and purpose, skill checks included. | Proposed, done (update checks added 2026-12-10, usage count 2026-12-12, AI providers 2026-12-22) | 3 |
| **Updates** | One button, **Check for updates** (**Restart to update** once a version is ready), and one line answering it in words. Below it, since 2026-12-12, the **Share an anonymous daily usage count** checkbox (§8.2). | Agreed 2026-12-11, done | — |
| **About** | Version, data folder, link to the log folder, and the texture credits (Solar System Scope, CC BY 4.0). | Proposed, done | 3 |

### 8.1 In-app updates *(Agreed 2026-12-10, replacing "no auto-update in v1")*

| Feature | Details | Status |
|---|---|---|
| Checking | The installed app checks this repo's GitHub Releases 30 s after start and every 4 hours, through `electron-updater`. A development build never checks. A pre-release build (version with a `-` suffix) takes pre-releases; a stable build takes stable releases only. | Agreed, done |
| Download | In the background, checked against the sha512 in `latest.yml`. Differential when the old block map is there. Logged under What leaves this PC. | Agreed, done |
| Pop-up | Bottom left, as soon as a new version is found: "Memento X is available. Downloading… N%", then "Memento X is ready. Restart to update" with **Restart**. Each can be dismissed; dismissing the download one still lets the ready one come up. No silent install while the installer is unsigned: nothing installs until Restart. | Agreed 2026-12-11, done |
| Settings → Updates | Its own page: **Check for updates**, or **Restart to update** once ready, and one line with the answer in words (checking, up to date, downloading with a percentage, ready, or what went wrong). No other text. About keeps the version. | Agreed 2026-12-11, done |
| Restart | Stops the back end and the worker, then runs the installer, which shows only its progress bar, and opens Memento again. The installer ends Claude's `kepler mcp` processes; Claude's configs keep pointing at valid paths (the install folder never changes). Architecture §10. | Agreed, done |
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
| Empty store | Open All projects. Use New memory to add a memory. |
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
| 1. Welcome | What Memento does, that the library is stored on this PC, and that AI summaries send transcripts to the chosen provider. |
| 2. Summaries | Explains that summaries run on the Claude subscription through Claude Code, with no key, and checks that `claude` is found and signed in. The line is hidden when another provider was already chosen. |
| 3. Search by meaning | A status line: the model installing by itself (progress), Ready, or waiting to download. Nothing to turn on. |
| 4. Connect to Claude | As in Settings: one click for every Claude app, with Review the changes beside it; Claude Desktop's preferences paragraph to copy once it is connected. |
| 5. Import history | "Found 214 sessions. Summarize the 38 from the last 30 days, one at a time in the background?" **Summarize** or **Not now**. The raw copies are kept either way. Skipped if `kepler import` already ran. |
| 6. Done | Opens All projects. |

No tray icon and no start-with-Windows: background work runs without the app. *(Agreed)*

---

## 11. Rules that apply everywhere

### 11.1 Who can do what

A check that nothing is missing. "Claude" means Claude Code or Claude Desktop through the tools in §1.

| Thing | Create | Change | Archive / restore | Remove for good |
|---|---|---|---|---|
| Memory | Claude, user, summarizer (extraction, add only) | Claude, user | Claude, user | User only |
| Version | Automatically on every change | Never | Restore an old version: Claude, user | With its memory |
| Link | Claude, user | — | Remove: Claude, user | — |
| Project | Claude, user | Claude, user | Claude, user | — (archive only) |
| Linked or ignored folder | Claude, user | Move a link: Claude, user | Unlink or un-ignore: Claude, user | — |
| Session | Hooks, Claude Desktop, import | Summary, project: Claude, user, summarizer (its own session's summary only). Summarize again: user | Claude, user | — (archive only) |
| Document | Claude, user, outside editors | Claude, user, outside editors | Recycle and restore: Claude, user | Empty recycle: user only |
| Job | Hooks, app, worker | — | Retry, pause: user | — |
| Skill | Found in the agents' folders by the app's back end (Claude can't install one) | Category: Claude, user. Its text only changes in the agent's folder | Archive and restore: user | Delete forever: user only, and only a skill no agent has |

### 11.2 Undo and history

- Every change to a memory or document, from anyone, is a version. Nothing is overwritten without trace. *(Agreed)*
- Changes made in the app show a short **Undo** toast; `Ctrl+Z` does the same. *(Proposed, done)*
- Archive is the way to remove things. Only **Delete forever** and **Empty recycle folder** remove for good, both after a confirm, both app only. *(Agreed)*

### 11.3 Accessibility

- Every control is reachable by keyboard, with a visible focus ring in both modes. *(Proposed: spec §7.4)*
- Knowledge → More → All memories provides a keyboard route to individual memories. All projects and project workspaces work without WebGL.
- Reduced motion is respected everywhere. *(Agreed)*

---

## 12. Later, not in v1

- **Assistant panel** in the app, with an API key of its own, "fix it by talking", undo chips, and **voice dictation with local Whisper** (engine already chosen). Kept out for now *(Agreed 2026-12-02)*; its design stays in spec §7.3 for when it comes back. Until then, fixing memory by talking happens in Claude Code or Claude Desktop through the tools in §1.
- Also listed in spec §2 and §12: cloud mode and phone, claude.ai web and mobile, cloud Claude Code sessions, full chat transcripts (data-export import, browser extension), Claude controlling the app's views, other LLMs, more than one user.
