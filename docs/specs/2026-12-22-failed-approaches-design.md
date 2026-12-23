# Failed approaches (issue #60)

Status: revised after the user's review (badge added, ended failures hidden, `why` searchable).

## Why

An agent can spend a session on an approach an earlier session already ruled out. It should find that approach, and why it failed, before trying it again.

## Approaches

1. **Marker on an ordinary memory (chosen by the user).** Keeps every kind, link and history feature.
2. New memory kind. The label is built in, but a failure can then not also be a decision or note, and every place that handles kinds changes.
3. A plain decision linked to what it ruled out. Needs the least work, but a failure without a decision has nowhere to go and search cannot label it reliably.

## Design

**Data.** One nullable column, `failed_why`, on `memory` and `memory_version`. Set means the memory is a failed approach. The title and body say what was tried, with the evidence; `references` can hold more. The column is part of change detection, history, restore-version and Markdown export.

**Writing.** `memory_save` takes `failed: { why, decision? }`; `memory_update` takes the same object (so a decision made later can be linked), or `null` to remove the marker. `decision` is a live decision memory: Memento writes the `supports` link from it to the failure, so it cannot be written backwards. A session summary cannot be marked.

**No longer applies = archive.** The user wants these gone. `memory_forget` with a reason (or Archive in the app) ends one; `memory_restore` brings it back. Search, the duplicate check, briefings and lists already leave archived memories out, and history keeps the reason. No second state is added. The one leak is knowledge page sources, which must leave out archived failures. A decision linked to an archived failure must not be flagged "supporting memory is archived"; this gets a test first. Explicit lookups (`memory_get`, history, export JSON, links, `include_archived`) still show them as archived, with the stored reason (a memory can also be archived because it was wrong or merged). A failure in an open conflict cannot be archived until the conflict is reviewed. The `memory_forget` description is widened so agents may archive a failure that no longer applies.

**Searching the reason.** `why` is indexed for keyword, CJK and meaning search, because a later agent often searches the error text. The keyword index is rebuilt by the migration. Embedding text is title, why, body.

**Results.** A marked hit carries `failedApproach: { why, archivedReason?, decisions: [{ id, title }] }`, with `decisions` the live decisions that have a `supports` link to it.

**Other places agents read memories.** `memory_get`, `memory_list`, the briefing and "new since last session" label a marked memory. Knowledge pages show a live one as ruled out, never as project fact, and do not flag it for naming an old approach.

**Handoff pickup.** `handoff_get` adds `failedApproaches`: at most 3 live ones, matched against the handoff's title and objective, from its project only (General handoffs see general memory only). The failed-only and project filters run inside the search, so other hits cannot crowd failures out, and an unrelated failure must not be shown. If the search fails, the handoff is still returned.

**Desktop badge.** A neutral "Failed approach" tag in the memory lists, plus "Why it failed" in the readers, history wording and palette detail. An archived one keeps the tag and shows as archived. No new colour.

**No automatic saves.** The summarizer's `memory_save` does not accept `failed`, and `memory_update_many` does not either.

**Merge.** The kept memory takes the other's marker if it has none and the other is not archived. A reviewed merge joins opposing claims, and a decision is what was chosen instead, so neither takes it.

**Other claims lists.** Conflicts, possible contradictions and replacements name a failure as one. Links and traces mark it, and say when it is archived. Contradiction detection does not compare a failure with what was decided because of it. Handoff pickup names only decisions of its own project or general ones.

**Agent guidance.** Server instructions and the save guidance say: search before trying an alternative, mark an approach only when it was tried and ruled out for a reason that should still hold (not a routine error), and archive it with a reason when it no longer applies. The `memory_search` description is at its length limit, so it is not changed.

## Not in this change

- Marking an existing memory as failed does not flag the decisions that rely on it.

- An editor for the marker in the desktop app. Desktop edits leave it untouched.
- Badges in the space view and hover cards.
- A version bump.

## Risks

- The migration is 30: AI upkeep and library maintenance took 26 to 29 while this was built.
- Automatic library maintenance never replaces a failed approach or the memory paired with one. Replacements the user picks by hand are not restricted.
- A decision recorded because an approach failed is not compared with it for conflicts.
- After a build with the new migration opens a data folder, older apps refuse to write to it. All testing uses isolated data, never the real Memento folder.

## Checks

- A failure saved in one session is found by a later search that words the approach differently.
- A search for the error text in `why` finds it.
- The hit shows why it failed and the related decision.
- Archiving it removes it from search, briefing, handoff pickup and knowledge sources; restore brings it back and history stays.
- Upgrading a version 29 database keeps its data, and search works.
- The summarizer cannot set the marker.
- `handoff_get` shows a matching failure, never one from another project, and works when search fails.
- `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`, and a changelog entry.
