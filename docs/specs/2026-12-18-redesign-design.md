# Redesign: projects are home

**Agreed, 18 December 2026.** The desktop app drops the galaxy. It opens on **All projects**, and memory works in the background: facts show up inside projects, sessions and handoffs, where the user needs them, instead of on a page of their own. Handoffs and the skill library are the two main features.

The clickable prototype is [`docs/design/kepler-prototype.html`](../design/kepler-prototype.html). Open it in a browser. Every page is linked, `Ctrl K` searches, and **Notes** lists every page. Its data is sample data.

<img src="../images/redesign/home.png" alt="All projects: a Needs you list, project cards and the latest sessions" width="900">

## Look

- Dark and monochrome, after [tastecode.dev](https://tastecode.dev/): background `#0b0b0b`, sidebar `#0e0e0e`, thin `#222` lines, text `#ededea`, one accent `#8fb8ff`. Warning `#f0b35e`, success `#79cf98`, merged `#b79cf5`, error `#f28b82`.
- Geist for text, Geist Mono for counts, paths, hashes and metadata.
- **Icons.** Lucide only, from the existing `components/icons.tsx`, one glyph per idea. Agents use their real marks from `components/brand/` in one neutral colour. A small badge tells Claude Code (terminal) from Claude Desktop (window).
- **GitHub icons** use GitHub's own colours. Pull requests: open green, merged purple, closed red, draft grey. Issues: open green, closed purple, not planned grey. Commits, pushes and tags are neutral. Checks show as a pass, fail or pending glyph.
- **Handoff status icons**: dashed circle for a draft, empty circle while waiting for an agent, half-filled circle in progress, check when done, archive box when archived.
- Each project has a colour tile with its initial. That is the only place project colours appear.

## Pages

| Page | What it shows |
|---|---|
| All projects | **Needs you** (facts that disagree, an agent's question, a blocked handoff, a failing test, a chat that looks like it belongs to a project), one card per project, the latest sessions across projects |
| Project | Tabs: Overview, Sessions, Knowledge, Handoffs, Code, Skills, Docs. Linked folders, repository, branch and agents in the header |
| Project · Overview | A timeline of sessions with what each produced (facts, GitHub events, skills, handoffs). A side column with what agents know here, topics, recently changed facts, open work, GitHub and docs |
| Project · Knowledge | Facts grouped by topic, with filters for pinned, changed, decisions, preferences and facts. A fact opens a panel with its versions, why each evolution happened, its connections and the session it came from |
| Project · Code | Pull requests with checks and line counts, issues, commits, pushes and tags, each linked to the session that made it |
| Session | Summary, what was learned, what was shipped to GitHub, handoffs touched, skills used, **What it knew** (the briefing exactly as sent) and the transcript when history is on |
| Handoff | See below |
| Skills | The library: categories, agents, use, versions with diffs, sorting, archive and delete forever for skills no agent has |
| You & General | Facts about the user that every agent sees, chats outside a project (with **File it**), general handoffs, a paste box for Claude Desktop |
| Settings | Agents, Handoff access, Summaries, Background work, Conflicting facts, Search model, Import, Desktop instructions, Ignored folders, Data folder, Backups, Network, Updates, About. Graphics goes away with the galaxy |
| Welcome | The first-run steps: what Kepler does, connect agents, the optional 130 MB model, bring in what agents already have |

<img src="../images/redesign/project.png" alt="A project's Overview tab: session timeline with GitHub chips, and what agents know" width="900">

## Handoffs

**Agreed.** A handoff page answers one question first: what happens next, and who does it.

- A lifecycle bar: **Draft → Waiting for an agent → In progress → Done**.
- One **Next step** card that depends on the state:
  - Draft: what is ready (objective, tasks, prompt), **Publish**, **Edit**.
  - Waiting: **Copy for Claude Code**, **Copy for Codex**, **Desktop**. If blocked on the user, the blocker and **It's sorted**.
  - In progress with a question: the question and an answer box.
  - In progress: who has it, progress, **Copy prompt to continue elsewhere**, **Release**. Force release sits in the ⋯ menu behind a confirmation.
  - Done: the summary, **Start a follow-up**, **Archive**, **Reopen**.
- Tabs: **Overview** (objective, where it stands, next tasks, blockers, decisions, rules), **Tasks** (tick off, add, filter), **Code** (repository, branch, PRs with checks, issues, commits, files changed, tests), **Context** (facts sent along, skills needed and used, attachments, linked handoffs), **History** (revisions and what changed).
- A side column: who holds it and when another agent may take over, the prompt for the next agent with **Copy**, progress, details.
- In a project, the Handoffs tab groups work as **Needs you**, **In progress**, **Waiting for an agent**, **Drafts** and a folded **Done**. Handoffs stay inside projects; there is no global handoff page.
- **New handoff** shows a live preview of the prompt the next agent gets, with a word count (aim for 60–100 words, at most 1,200 characters). Pinned and most-told facts are suggested.

<img src="../images/redesign/handoff.png" alt="A handoff in progress: lifecycle bar, an agent's question with an answer box, tasks and the prompt" width="900">

## What exists and what is new

Most of the design shows data Kepler already stores: projects and folders, facts with versions, links and topics, briefings per session, sessions with summaries, skills, commits and PRs, every handoff field, PR status from GitHub, the skill library, docs and settings.

**Proposed** (marked with a dashed *proposed* tag in the prototype):

- Read **pushes, issues and tags** from session transcripts. Today `session_commit` records commits and PRs only.
- **Answer an agent's question** in the app. Today an agent can ask in a handoff, and the user answers in a session.
- **Suggest a project** for a chat that was saved outside one.

## Next

1. Build the shell: sidebar, All projects and the project page, reusing `icons.tsx` and the brand marks. Remove the galaxy and the Graphics settings.
2. Move the handoff sheet to the page above.
3. Port the Skills page.
4. Update the README screenshots once the app matches.
