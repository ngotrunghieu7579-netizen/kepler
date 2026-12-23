# Conflicting memories

*Decided 2026-12-12. Code: `packages/backend/src/db/conflicts.ts`, tests: `packages/backend/test/conflicts.test.ts`.*

## The problem

Two live memories can disagree: Claude saves "this project uses Postgres" and Codex later saves "this project uses SQLite". [Superseded memories](superseded-memories.md) cover one replacing the other, which needs someone to know which is right. Nothing covered two facts that simply conflict, so search returned whichever ranked higher and the agent never learned a second one existed.

## The policy

Memento keeps both and **makes the disagreement visible**. The user decides genuine disagreements. A `conflicts_with` link joins the two memories. While the conflict is unresolved, Claude is told about it in search and in the briefing, and is told to ask the user instead of picking one.

## AI suggestions

Choose **Settings → AI → Library maintenance**. Local uses no provider for library checks. AI-assisted sends candidate memories to the selected provider and leaves corrections for review. Autonomous can additionally retire an exact duplicate or an explicit version transition using a reversible replacement link. Both require matching titles, unpinned facts in the same scope, no user edits, no competing reviews and a complete evaluation. Other changes remain suggestions. Changing provider removes the grant. Sorting has its own switch within the AI modes. Session summaries are separately controlled.

Open **Library review → Preview** to inspect suggestions locally, even after turning checks off. **Back up and track** makes a database backup, checks it and records the existing comparisons. Select up to five older notes in a related group after reading their full text. Select only notes the current one fully replaces. You can undo these replacements in Activity while both records and the link are unchanged. If a replacement hides another comparison, review its evidence separately. A hidden or stale row alone does not count as a fix.

Memento finds the closest memories locally, then asks the model whether two are the same, one has replaced the other, or they conflict. Each new or changed memory is compared with up to 28 others, including a few very close ones from other projects. This needs the local search model. Archived, replaced and session summary memories, and memories of archived projects, are not sent.

### Experimental passage search

The optional local index can find a sentence that would be hard to find from the whole note. For example, an update about backups can match a single line in a long project summary. A match only selects a note for comparison. The checker still reads both full notes.

The desktop host and worker build the index in the background when either experiment is enabled. Rebuilding the index uses the installed local model and schedules no provider calls. If the index is missing, ordinary search still works.

- `KEPLER_FACT_SEARCH` adds passage matches to memory search. Agents see one result per note with its original ID, warnings and a source excerpt. Keyword highlights take precedence.
- `KEPLER_FACT_MAINTENANCE` adds up to four notes in unused slots within the current limits. This can increase the number of full notes sent to the configured provider when AI maintenance is enabled. It never grants permission to use a provider.

Both switches default to off. Set either to `shadow` to log local counts in `logs/retrieval.log` while keeping the existing results. Set it to `1` to use the matches. Apply the same environment to the host, worker and agent server, then restart those processes. Unset the switch and restart to disable it. See the [evaluation and limitations](../plans/2026-12-23-fact-level-retrieval.md#evaluation-results).

### Evaluation of selected notes

With AI maintenance enabled, the provider receives the full text of each candidate note, including text past the first 4,000 characters. When a batch is too large, the worker schedules the remaining comparisons separately. Each note has a numbered title and numbered passages. For very long lists, the last passage contains everything after the first 128.

The model must cite a passage from each note and identify the relationship, even when both facts can stand. Memento checks the references against the requested pair and translates the relationship into a verdict. For example, a completed task can supersede an earlier pending status. An unapproved proposal can coexist with the current rule. Recording order alone cannot establish that a rule changed.

The review quotes the original passages. An arrow shows an update, “vs” shows disagreement and “≈” shows potential duplication. Several citations can support the same direction. Conflicting directions, invented references and missing answers cannot authorize a change. A malformed citation also blocks a second answer that calls the same pair compatible. The worker can retry missing pairs. A valid citation proves where the passage came from. The model can still misinterpret it.

### Second check

When an initial comparison suggests a conflict or replacement, Memento sends those pairs to the same provider in one separate request. This applies to background checks and comparisons before a summary saves new facts. The verifier sees the full notes and the passages to check. It receives no proposed verdict or preferred winner. Compatible pairs and duplicate suggestions skip the extra request.

- If the verifier finds the cited facts can coexist, both notes stay and no review opens for that pair.
- Memento suggests a replacement only when both checks agree on the direction and cover the same evidence. The existing automatic maintenance restrictions still apply.
- If both checks propose a replacement but choose opposite winners, Memento records the pair as uncertain. Both notes stay available without a review. A change to either note makes the pair eligible again. The model cannot select this state.
- If one check sees an unresolved disagreement and the other proposes a replacement, the review has no preselected winner.
- A missing or substituted citation leaves the pair unanswered. No automatic changes run from an incomplete batch. A summary can still save the distinct incoming claim for an ordinary check later.

Both calls count toward the daily limit. If detection uses the last available call, Memento leaves the flagged pairs for manual review without a preferred winner. This avoids repeating the same detection every day on a one-call budget. If the limit is already reached before detection, new background checks wait.

### Reviewing suggestions

Checks run on new or changed memories. Existing review decisions and cached comparisons are preserved. The ledger contains review excerpts, while provider usage logs contain no memory text.

A finding is a suggestion. It marks nothing disputed, blocks no edit, changes no knowledge page and never reaches an agent. Open the review button in the sidebar to see **Memories to review**, with the point the model named. You can keep one (**Keep newer** is preselected for an outdated fact), **Keep both**, or under **More** confirm it as a conflict, keep both for different contexts, or merge. A reason is optional for an AI suggestion. Confirming keeps the conflict open and tells agents. History shows the ten latest decisions for each memory.

The local detection model used before 2026-12-22 is retired. Its unconfirmed suggestions were cleared and confirmed conflicts stay.

Agents see only confirmed conflicts, recorded links and working folder reviews. They should read both memories with `memory_get`, explain the discrepancy and ask the user. Only after an explicit decision may they call `memory_review` with the review id, expected state, action and reason. A merge requires the combined text. A replacement or merge also needs the id to keep. The [design](../specs/2026-12-22-ai-maintenance-design.md) explains the checks.

## The link

- `memory_link` with `kind: "conflicts_with"`, or `links` on `memory_save`. It joins **two memories**, not a session or a document.
- **Symmetric.** The order of the two ids does not matter. It is stored once, the smaller id as `from_id`, so the primary key cannot hold both A→B and B→A. `memory_unlink` removes it whichever memory is named first, with or without `kind`. A memory's links list it as an outgoing link from both ends.
- The original manual link needs no migration. Tracked suggestions and decision history live in migrations 0011 and 0026. Migration 0027 clears undecided AI suggestions that called two memories the same without a reason. The following table describes manual links. Confirmed reviews use the same link type and require the review action to close.

## A conflict is live while

Both memories exist and are not archived, neither project is archived, and **neither memory has a live replacer** (a `supersedes` link from a live memory). Nothing is stored on the memories: the state is worked out when read, like superseded memories.

| What happens | Effect |
|---|---|
| Add `supersedes` from the right memory to the other | The conflict ends. The user chooses which claim replaces the other. |
| Remove that `supersedes` link | The conflict is back. |
| `memory_unlink` the `conflicts_with` link | Ends it, for "not really a conflict". |
| Archive either memory, or its project | Ends it; restoring brings it back. |
| `memory_merge` of one into the other | The link between them is dropped. A conflict with a third memory moves to the kept memory. |

A pinned memory that is replaced stays in search, but the conflict still counts as resolved: the check uses "has a live replacer", not "is hidden".

## Where it shows

| Where | What |
|---|---|
| `memory_search` and the app's search | Each hit in a live conflict carries `conflictsWith: [{ id, title, snippet }]` (title and first line of the other memory), **whether or not the other memory matched the query**. Keyword, CJK and meaning search alike, because it is set once after ranking. Hits are not added, so `limit`, ranking and the project filter stay as they were. |
| Briefing | A "Conflicts" section, at most three pairs, newest first, each as `title (id): first line` then `disagrees with …`, under a note telling Claude not to pick one and to ask the user which is right. It lists pairs where at least one memory is general or in the briefed project. More than three: one line saying more exist. Search marks them with `conflictsWith`, but cannot list them all. |
| Tool descriptions | `memory_link`, `memory_search` and the save `links` field say what to do: if you cannot tell which fact is right, link `conflicts_with`, tell the user and never pick silently. Claude Desktop does not see the MCP `instructions` field, so the rule has to live in these and in the briefing. |
| Reading panel | The link shows as "Conflicts with". |

## Alternatives rejected

- **Add the other memory to the results.** It would break `limit`, change the ranking, and ignore the project filter. Annotating the hit gives the agent both claims without that.
- **Store two rows, one per direction.** Two rows to keep in step, and an unlink that has to find both. One canonical row is simpler and cannot disagree with itself.
- **Hide or demote one side.** Memento cannot know which side is right.
- **A conflict stays until someone deletes the link, even after `supersedes`.** Resolving would then take two steps and leave a stale link behind.

The since-note still omits conflict reports. Search returns only matching hits. Use the review window to step through open reviews.
