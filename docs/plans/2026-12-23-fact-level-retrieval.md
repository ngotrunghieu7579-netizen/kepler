# Fact-level retrieval for Memento

Memento should find a relevant fact even when it takes up one line in a long memory. One shared index will help maintenance catch conflicts with little user review and help agents find the right notes when answering questions.

## In scope

- Find related memories by individual facts. For example, a change to automatic maintenance should surface an older note that mentions the setting alongside several unrelated decisions.
- Use the index for both conflict checks and [agent memory search](../../packages/backend/src/ops/search.ts). Keep each feature's project and visibility rules.
- Keep each original note intact. Give the conflict checker both full notes so it can see dates, exceptions and context.
- Preserve quiet uncertainty when two checks choose opposite winners. A match alone never authorizes a change.
- Measure missed conflicts using examples outside today's search results. Track review requests and AI usage over ordinary days separately from the fixed 64-pair test.

## How it works

An old note says “Memento uses SQLite. Automatic maintenance is off by default. Backups run on Fridays.” Memento indexes the three sentences locally. The user still sees one note.

- **Agent search.** A question about default settings can return that note once, with “Automatic maintenance is off by default” in the snippet. Its ID still opens the full note.
- **Maintenance.** A new note says “Enable maintenance by default for new installs.” A passage match brings both full notes to the existing checker. It can consider whether the rule applies only to new installs.

## Design choices

**Use original passages.** Start with the [existing sentence and line splitting rules](../../packages/backend/src/contradictions/judge.ts) and the local embedding model. Keep source offsets and nearby context for short or dependent phrases. Split oversized passages at safe boundaries, including text after the judge’s 128-passage limit. Leave the judge’s citation numbering unchanged. A sentence may contain several facts. Test how often that matters before considering more complex extraction.

**Keep the index separate and rebuildable.** Store the note ID, revision, passage position, model and splitter versions, and vector. Read text from the current source. Never create extra memories or ask a provider to tag the library. One matching passage cannot establish that two notes are duplicates.

**Keep existing search paths.** Combine passage matches with whole-note and keyword search. Apply each caller’s visibility rules before ranking. Group by original note and give it one score from its best passage. A long note gets no extra votes for repeating a fact. Fall back to existing search whenever the model or index is unavailable.

**Keep costs bounded.** Preserve the current maintenance candidates and their thresholds. Start by adding up to four distinct passage matches within the existing 28-note ceiling, counting settled slots toward that ceiling. Keep the four-note cross-project limit. Never refill a slot just because a pair was already checked. Measure lost opportunities when the list is full before considering a different ranking.

## Implementation order and checks

### 1. Test the idea locally

Use an isolated fixture to compare today's [candidate search](../../packages/backend/src/contradictions/candidates.ts) and agent search against passage retrieval. Use the same notes, queries and visibility rules for each run. Make no provider calls.

- Include a buried fact, a single sentence with several claims, negation, exceptions, long lists, changed names, unrelated notes with shared terms and a dense project with all 28 slots occupied.
- Label expected results before tuning. Include independently reviewed pairs sampled outside today's results, with both genuine issues and compatible notes. Keep a separate set for final evaluation.
- Record gains and losses from the newly edited note's direction. The earlier 24 of 29 historical links and 64-pair judge test are regression checks. Neither establishes how many unknown conflicts exist.

### 2. Build and maintain the shared index

Add a new migration using the next free number. Follow the [embedding worker](../../packages/backend/src/embed/handlers.ts) for background batches. Start with saved memories. Leave documents and session summaries on their existing paths.

- Build old entries in small, resumable batches. Keep this job separate from jobs that queue paid checks. Verify that rebuilding triggers zero AI calls, reviews or memory edits.
- Recheck revision and index version before publishing a complete set of passages in one transaction. Reject stale work. Handle edits, moves, kind changes, archive, restore, deletion and model changes. Check current visibility at read time.
- Test interruption, retries, concurrent edits and an unavailable model. Verify deleted text cannot appear in results and repeated builds do not multiply entries. Measure disk use and build time.

### 3. Connect agent search

Merge the ranked note IDs into [memory search](../../packages/backend/src/ops/search.ts). Reuse its result format, exact keyword highlights, project and section filters, pinning, conflict warnings and archive and replacement options. For a passage hit, show a source excerpt that retains nearby conditions. Keep the current snippet if there is no safe excerpt.

Check the real agent tool with isolated data. Compare the top five results for the same queries. Require better coverage of buried facts, no loss on exact name and file queries, one result per note and zero visibility leaks. Check that documents and sessions still appear as expected.

### 4. Connect maintenance

Use passage matches in [background checks](../../packages/backend/src/contradictions/handler.ts) and [pre-save comparisons](../../packages/backend/src/summarize/compare.ts). For unsaved notes, compute temporary matches in memory and search only the existing allowed scope. Discard temporary data after the comparison.

Deduplicate note pairs before batching. Respect settled revisions, protected decisions, consent and call limits. Keep the configured model, full-note checks and verification rules unchanged. Test that a shared fact never discards additional information, opposite winners stay quiet, and a real contradiction still reaches review.

### 5. Compare ordinary use and roll out separately

First log aggregate counts locally with new matches excluded from live decisions. Then test both versions on the same isolated daily workload under existing provider consent and budgets. Treat estimated input and actual full usage as separate measurements. If paid evaluation is unavailable, leave that check open.

- Compare at least seven ordinary days, excluding backfills. Record unique pairs, calls, input and output tokens, review requests, wrong replacements and missed issues. For search, record time to return results and relevant notes in the top five.
- Enable each path only after it finds more relevant notes on held-out examples, keeps existing required results and passes isolation tests. Require no new incorrect automatic changes or increase in daily review burden. Report any rise in daily usage before enabling maintenance. There is no token target for a fixed pair count.
- Keep independent switches for agent search and maintenance. If either regresses, disable that path and use its current search. The index can be rebuilt without restoring or changing original notes.

Run focused backend tests, lint and type checks, then the full test suite. Build before desktop end-to-end checks. Document the behavior and add a changelog entry before release.

## Evaluation results

The approved design is implemented behind [two independent switches](../app/conflicting-memories.md#experimental-passage-search). Both default to off. The local index uses original sentence and line boundaries, with a 480-character limit per segment. It can miss separate claims in the same sentence. No text is rewritten.

### Search and maintenance

The [local model test](../../packages/backend/test/passages-model.test.ts) puts eight statements at the ends of long notes and adds ten distractors. Each question and expected note is fixed. With Node 24, set `KEPLER_PASSAGE_TEST_MODELS` to a development models directory containing the local Xenova model and run `pnpm --dir packages/backend exec vitest run test/passages-model.test.ts test/passages.test.ts`. The tests use isolated databases.

| Check | Existing retrieval | With passages |
|---|---:|---:|
| Intended note in the top five, eight synthetic queries | 5 | 8 |
| Synthetic contradictions retrieved before saving, four cases | 0 | 1 |
| Historical links retrieved from the newer note, 29 cases | 25 | 26 |
| Median local search time, 32 warm queries | 6.1 ms | 12.6 ms |

The same model and in-memory snapshot were used for each side of the historical comparison. It ignored settled links and used current text and vectors. This differs from the earlier 24/29 replay. The 29 links informed threshold selection, so they cannot establish recall on unseen conflicts. The stricter cutoff missed the invoice, backup and reimbursement cases in the synthetic set. Search and maintenance have different thresholds and scopes.

### Daily workload

The local replay indexed 2,435 distinct passages within 681 notes in 12.5 seconds. The vectors took 3.74 MB before SQLite overhead. The seven days below use December 15–21 activity in Brussels time. Each day uses current note contents and eligibility, excludes notes created after that day, ignores prior judgments and counts each pair once. Requests were grouped by day. This approximates a workload without recreating the historical queue.

| Day | Existing pairs | With passages | Existing input | With passages |
|---|---:|---:|---:|---:|
| Dec 15 | 965 | 978 | 122,215 | 125,637 |
| Dec 16 | 890 | 914 | 125,879 | 134,297 |
| Dec 17 | 571 | 592 | 89,294 | 92,564 |
| Dec 18 | 112 | 118 | 14,367 | 15,946 |
| Dec 19 | 197 | 199 | 24,681 | 25,620 |
| Dec 20 | 868 | 883 | 123,050 | 125,182 |
| Dec 21 | 333 | 338 | 50,019 | 51,180 |
| Total | 3,936 | 4,022 | 549,505 | 570,426 |

At 0.70 within a project and 0.72 across projects, the replay kept all baseline pairs. Estimated detection input rose 3.8% with 38 batches in each run. A 0.55 within-project cutoff increased input by 15% for the same historical coverage. At 0.75 the extra historical match disappeared. The whole-note thresholds are unchanged.

These are local estimates using o200k_base on instructions, schema and prompts. They exclude provider overhead, verification, output and retries. No paid calls were made. Full usage, missed issues on an independently labelled sample, incorrect automatic changes and actual review volume remain unverified. Keep maintenance off by default pending those checks. Confirm agent search quality on a broader set of real queries before enabling by default.
