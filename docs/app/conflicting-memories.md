# Conflicting memories

*Decided 2026-12-12. Code: `packages/backend/src/db/conflicts.ts`, tests: `packages/backend/test/conflicts.test.ts`.*

## The problem

Two live memories can disagree: Claude saves "this project uses Postgres" and Codex later saves "this project uses SQLite". [Superseded memories](superseded-memories.md) cover one replacing the other, which needs someone to know which is right. Nothing covered two facts that simply conflict, so search returned whichever ranked higher and the agent never learned a second one existed.

## The policy

Memento keeps both and **makes the disagreement visible**. It never decides which one is right: that is the user's call. A `conflicts_with` link joins the two memories. While the conflict is unresolved, Claude is told about it in search and in the briefing, and is told to ask the user instead of picking one.

## AI suggestions

Turn on **Settings → AI → Check for conflicts and sort memories**. It is off until you do, because saved memories are sent to your AI provider. After you change provider, turn it on again.

Memento finds the closest memories locally, then asks the model whether two are the same, one has replaced the other, or they conflict. Each new or changed memory is compared with up to 28 others, including a few very close ones from other projects. This needs the local search model. Archived, replaced and session summary memories, and memories of archived projects, are not sent.

A finding is a suggestion. It marks nothing disputed, blocks no edit, changes no knowledge page and never reaches an agent. Choose **Review memories** in the Memento menu at the top of the sidebar to see **Memories to review**, with the point the model named. You can keep one (**Keep newer** is preselected for an outdated fact), **Keep both**, or under **More** confirm it as a conflict, keep both for different contexts, or merge. A reason is optional for an AI suggestion. Confirming keeps the conflict open and tells agents. History shows the ten latest decisions for each memory.

Home asks about one real disagreement at a time: a confirmed conflict, or one the check found as a conflict. Choose the note that is right. Agents use it, and the other note goes to the archive. **Both are true** keeps both. **Not now** puts the question off on this computer. **Undo** takes any of these back.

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
