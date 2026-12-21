# Knowledge pages build plan

> **For agents:** work through the tasks in order. Steps use checkboxes for tracking. Do not commit, push, change the version or reinstall the app unless the user asks.

**Goal:** Replace the five Knowledge tabs with one readable page per section, then have a model the user chooses write it.

**Architecture:** `knowledge_get` stays a read-only projection of one SQLite snapshot. Step 1 adds a timeline, a last-changed date and a **Still true** answer to it, and renders the extracted sentences in the new layout. Later steps add a written page beside those fields, so the extracted page remains the fallback.

**Tech stack:** TypeScript, better-sqlite3, zod, Electron, React, TanStack Query, CSS modules, vitest, Playwright.

**Spec:** [Knowledge pages](../specs/2026-12-21-knowledge-pages-design.md)

## Stages

| Stage | Result | Plan |
|---|---|---|
| 1. Page layout | One page per section over extracted sentences, with citations and **Still true** | Tasks 1 to 5 below |
| 2. Written pages | Claude Code writes the page. Migration 26, every check, limits | Outlined below. Detailed before it starts. |
| 3. API providers | Anthropic, OpenAI and Google keys, models and settings | Outlined below |
| 4. Needs you | One question at a time, answered in place | Outlined below |
| 5. Project home | A lead and one line per section | Outlined below |

Stages 2 to 5 are outlined, not detailed, because each depends on what the stage before it shows on real data.

## Global constraints

- Tests use isolated data. Never open the live data folder.
- No version bump. The user owns the version.
- User-facing text says Memento. The MCP server name, CLI, environment variables and data folder keep their names.
- Colour, type and spacing come from the shared tokens in `apps/desktop/DESIGN.md`. Citations are neutral, primary buttons indigo, amber only for something that needs the user.
- Keyboard use, reduced motion, forced colours, Dark and Light, 80 to 150% interface size and an 820 by 560 window all work.
- `knowledge_get` keeps its current fields. New fields are additions.
- Only the user can answer **Still true**. No MCP tool exposes it.
- Checks: `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`, then the Electron tests.

## Review focus

1. The user presses **Still true** while an agent edits either memory: the answer is refused and the item stays. (Task 1)
2. More than eight old mentions are dismissed: the next matches appear instead of an empty list. (Task 1)
3. A section has only disputed or replaced memories: the page says why there is no summary and still leads to them. (Task 3)
4. A citation near the window edge or at 150%: the popover stays on screen and Escape closes only the popover. (Tasks 2 and 5)
5. A project is archived: history, connections and checks can be read, and nothing offers to change them. (Tasks 1 and 4)

## Files for stage 1

| File | Responsibility |
|---|---|
| `packages/backend/src/db/migrations/0025_impact_dismissals.sql` | Table and change-log triggers |
| `packages/backend/src/ops/impacts.ts` | `confirmImpact`: the **Still true** write |
| `packages/backend/src/knowledge/mentions.ts` | Leaves out dismissed matches, adds the `confirm` stamp |
| `packages/backend/src/knowledge/evidence.ts` | Adds the `confirm` stamp to links that can be recorded again |
| `packages/backend/src/knowledge/timeline.ts` | How a section got here |
| `packages/backend/src/ops/knowledge.ts` | Returns `timeline` and `lastChanged` |
| `.../knowledge/Citation.tsx`, `Citation.module.css` | Number and popover |
| `.../knowledge/SectionPage.tsx`, `SectionPage.module.css` | The page |
| `.../knowledge/Outdated.tsx` | Possibly out of date, **Check**, **Still true** |
| `.../knowledge/Understanding.tsx` | Keeps Review, History, Connections and the project digest |
| `.../knowledge/Knowledge.tsx` | Section list, toolbar, **More** menu, switching views |

`...` is `apps/desktop/src/renderer/src/sheets/project`.

## Stage 1 tasks

### Task 1: Still true

**Produces:** `confirmImpact(store, caller, input): { confirmed: true }`, host method `confirmImpact`, and `confirm?: string` on a connection. `confirm` is the target's version as text. It is present only when **Still true** can clear the item, and only for the user.

```ts
input = { project?: string,
  source: { id: string, version: number },
  target: { id: string, type: "memory" | "document" | "handoff" | "skill" },
  relation: "possible_impact" | "depends_on" | "supports" | "derived_from",
  confirm: string,
  previous?: { id: string, version: number } }   // required for possible_impact
```

- [x] Write failing tests in `packages/backend/test/impacts.test.ts`:
  - "hides a confirmed mention until either side changes": save `Engine` (SQLite) and `Backups` (mentions SQLite), evolve `Engine` to PostgreSQL. `impacts.total` is 1. Confirm it. `impacts.total` is 0 for the user and for an agent. Edit `Backups` and keep the word: 1 again. Confirm, then edit `Engine`: 1 again.
  - "clears a changed dependency and brings the memory back into the summary": `records` status goes from `review` to `current`.
  - "refuses an answer about versions the user did not see": edit the target first, expect `/changed/`, and the item stays.
  - "shows the matches behind eight confirmed ones": ten mentions, confirm eight, two remain.
  - "rejects archived projects and agents": `confirmImpact(store, "claude-code", …)` throws, and so does an archived project.
  - "keeps documents and handoffs separate from memories": confirming a document match leaves the memory match.
- [x] Run `pnpm --filter @kepler/backend exec vitest run test/impacts.test.ts`. Expect a missing module.
- [x] Add migration 25. Columns: `source_id`, `source_version`, `previous_id`, `previous_version`, `target_type`, `target_id`, `target_version` (text), `created_at`. All but the date form the primary key. `source_id` and `previous_id` cascade from `memory`. Insert and delete write `change_log`. Every statement can run twice.
- [x] Implement `confirmImpact` inside `writeTx`. A mention inserts a dismissal. A link is recorded again with `insertLink(..., { restamp: true })`. Both first find the same item in the live projection and compare versions, so the UI cannot confirm something that is no longer shown.
- [x] Exclude dismissed targets inside the SQL of `mentions`, before its limit.
- [x] Add the host method, its protocol type, and `impact_dismissal` to the tables that refresh `knowledge` in `queries.ts`.
- [x] Run the new tests and `test/knowledge.test.ts`. Expect all to pass.

### Task 2: Citation

**Produces:** `<Citation n={number} source={{ id, title, version }} />`.

- [x] Write failing tests in `apps/desktop/test/knowledge-page.test.tsx`:
  - focus shows a popover with the title, an excerpt and "Decision, Dec 21";
  - **Open memory** selects the memory;
  - Escape closes it, returns focus to the number and does not reach a listener on `document`;
  - pointer hover opens it and leaving closes it;
  - a memory that fails to load says so and still offers **Open memory**.
- [x] Implement it with the native `popover="manual"` layer and CSS anchor positioning, so it is never clipped by the scroll area. Fetch with `useMemory` only while open. Cut the excerpt at 220 characters on a word boundary. Accessible name: `Source 1: Title`.
- [x] Run the tests. Expect a pass.

### Task 3: Timeline and page data

**Produces:** in the `knowledge` result, `lastChanged: string | null` and `timeline: { items: TimelineEntry[], total: number }`, where `TimelineEntry = { id, title, version, text, at, replaced: boolean }`.

- [x] Write failing tests in `packages/backend/test/knowledge-timeline.test.ts`:
  - a replaced memory comes before its replacement, with `replaced: true` then `false`;
  - an evolution gives the earlier wording at its version, then the current wording;
  - an event memory is included and an ordinary fact is not;
  - the date is the session's start when there is a session, otherwise the saved date;
  - a disputed or archived memory never appears;
  - 20 events return the newest 12, oldest first, with `total` 20;
  - `lastChanged` is the newest change among current memories, or null.
- [x] Implement `timeline(db, selected, connections)` in `knowledge/timeline.ts`.
- [x] Run both knowledge test files. Expect a pass.

### Task 4: Section page

**Consumes:** Tasks 1 to 3. **Produces:** `<SectionPage … />` for the `Overview` view.

- [x] Write failing tests in `knowledge-page.test.tsx`:
  - order on the page: title, "Taken from 7 memories. Last changed Dec 21.", lead, disagreement, blocks, "How it got here", "Possibly out of date", "Related sections", "All 7 memories";
  - the lead sentence is not repeated in its block, and one memory keeps one number everywhere;
  - empty parts have no heading;
  - a section with only disputed memories says "Nothing here is settled yet" and offers **Review**;
  - **Check** shows what changed beside the item, and **Still true** sends the versions on screen;
  - an item without `confirm` has **Check** but no **Still true**, and neither does an archived project;
  - a refused answer shows the reason and refreshes;
  - **More** opens Connections, History and Review, and **Back** returns with focus on the page heading;
  - **Open list** opens the records view, and a saved "Records" view still opens it.
- [x] Implement `SectionPage`, `Outdated` and the **More** menu. Remove the tab row. The title in the toolbar moves to the page heading, and the toolbar keeps the path.
- [x] The offer to turn writing on is left out until stage 2, because there is nothing to turn on.
- [x] Update `projects-sheet.test.tsx` and other tests that name the old tabs.
- [x] Run the desktop tests. Expect a pass.

### Task 5: Finish and verify

- [x] Update the two workspace tests in `apps/desktop/test/e2e/project-page.spec.ts` for the new page. Add: a citation popover stays inside an 820 by 560 window at 80, 100 and 150%.
- [x] Update `docs/app/project-knowledge.md` and the unreleased changelog.
- [x] Run `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build` and the project page Electron tests.
- [x] Open a section on a copy of the user's backup in Dark and Light. Read the screenshots against the mockup and time the section query. Expect under 100 ms. Delete the copy.
- [x] Ask a fresh Opus reviewer to read the finished diff against the spec.

## Later stages

**2. Written pages.** `section_page` in migration 26. A `Writer` interface with the Claude Code writer. Input selection, the checks in code, the read-time comparison and the queue job. **Settings → Summaries → Knowledge pages** with the switch, project switches and every limit in the spec's table. Each limit is one entry in a shared table of default, minimum and maximum, used by the config schema, the host and the form. First test: every bad reply listed in the spec leaves the previous page in place.

**3. API providers.** Three writers behind the same interface, keys through `@napi-rs/keyring`, the model list and the privacy text. First test: after saving a key, no file, log, backup, export or MCP reply contains any part of it.

**4. Needs you.** Questions from recorded conflicts, checkout reviews and pages. Answers use the existing review decisions. Review leaves the **More** menu once everything in it has a place here.

**5. Project home.** The lead, one line per section and the number of unfiled memories.
