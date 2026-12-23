# Superseded memories

*Decided 2026-12-12. Code: `packages/backend/src/db/supersedes.ts`, tests: `packages/backend/test/supersedes.test.ts`.*

## Conflict policy

Memento keeps both. When Claude Code, Claude Desktop or Codex learns a fact that replaces an older one, it saves the new memory and links it to the old one with `supersedes`. The summarizer only adds. With [AI checks](conflicting-memories.md) on, an outdated fact appears as a suggestion, and the link is made only when the user confirms which to keep. Nothing is overwritten and nothing is archived automatically. "Newer" means "the memory that holds the `supersedes` link", not the latest timestamp: a later save with no link does not hide anything.

## The rule

A memory is **superseded** while a **live** memory links to it with `supersedes`. Live means the replacing memory is not archived and neither is its project.

| Where | A superseded memory |
|---|---|
| `memory_search` and the app's search | Left out, in keyword, CJK and meaning search alike. |
| `memory_search` with `include_superseded: true` | Shown, with `replacedBy: { id, title }` (the newest live replacer). |
| Briefing: recent decisions, "new since" note | Left out. |
| Pinned (anywhere) | Never hidden: the pin is the user's word. Search adds `replacedBy`; the briefing line reads `(id …, replaced by <title> id …)`. |
| `memory_get`, `memory_list`, history, the reading panel | Unchanged: always reachable by id and in lists. "Replaced by" shows in the panel. |

Nothing is stored on the old memory. Its state is worked out at read time from the links, so:

- **Chains** A ← B ← C: C hides B, B hides A. Only direct links count.
- **Replacer archived**, its project archived, or the link removed (`memory_unlink`): the old memory comes back. Restoring the replacer hides it again.
- **Merge** keeps chains: `memory_merge` moves the merged memory's links to the kept one, so a memory it replaced stays replaced.

## Alternatives rejected

- **Demote instead of hide** (a score penalty): the stale fact would still fill the top hits when few others match, which is the reported problem.
- **Reuse `include_archived`**: archiving is a deliberate removal; superseding is derived from a link that may be undone. One flag would make "show me history" also pull in everything the user threw away.
- **Archive the old memory when the link is made**: loses the "comes back when the link goes" property, writes on a read concern, and the summarizer never archives.
- **Transitive chains** (hidden while any live memory replaces it through any path): needs a recursive query on the hook's fast path, and makes "archive the replacer, the old one comes back" untrue for chains.
- **Newest wins by timestamp, no link**: two clients saving different facts on the same topic would silently hide each other.

## Follow-ups

- The reading panel's "Replaces" notice (core functionalities §6.3) is UI only and does not change what search shows; it ships separately.
- The app's search could get a "Show replaced" toggle passing `include_superseded`.
