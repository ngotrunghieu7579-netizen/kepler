# Local contradiction detection and review

**Agreed, 15 December 2026.** Kepler flags possible disagreements between saved claims. Only the user can decide which claims apply. Decisions made with an agent and decisions made in the desktop app use the same back end. Nothing about which memory was saved first determines the outcome.

## Where to find it

Memento installs the search model and one detection model, mDeBERTa v3 base XNLI (multilingual), by itself: the installer downloads them, and the app downloads any that are missing (2026-12-20, see decisions). Detection turns on once both are there, unless it was turned off under **Settings → Conflict detection**; there is no model to choose. Download files come from pinned Hugging Face revisions, checked against the evaluated hashes. Model inference runs locally. No memory is included in a download or sent to an inference endpoint by this feature.

**Agreed.** Review opens from the top-bar widget over the current page. The quiet icon lets the user inspect less urgent suggestions. For strong, important reports and confirmed disputes, it shows a persistent amber count. The review labels possible conflicts in amber and confirmed ones in coral. Both include an icon and text, with outlines for Windows contrast themes. No operating system notifications. Escape returns to the previous view.

## How it works

```mermaid
flowchart TD
    A[First enable, save or edit] --> B[Local worker queue]
    B --> C[Find related active claims in the same scope]
    C --> D[One local NLI model checks both orders]
    D --> E{Evidence of a conflict?}
    E -->|No| F[No report]
    E -->|Yes| G[Check both revisions and record a suggestion]
    G --> H[Warn agents on relevant reads]
    G --> I[Show important alerts in Kepler]
    H --> J[User decides in chat or in Kepler]
    I --> J
    J --> K[Record action, actor, reason and time]
```

- **Scope.** Check individual memories only. Topic membership never limits candidates. The asteroid belt is included. Project ids must match exactly. General memories match only other general memories. Session summaries provide context during review and are never classified. Documents and transcripts are excluded.
- **Queue.** Existing memories enter the durable queue at low priority on activation or a model change. Edits promote pending work. Repeated saves of the same memory coalesce. Successful embedding can requeue a missed check. The queue recovers interrupted work using its existing worker lease. Normal saves do not wait for NLI. A model failure pauses that job kind and makes Retry available. Turning detection off stops new checks and clears unconfirmed predictions. Confirmed disputes and user decisions remain.
- **Evidence.** Find up to eight eligible neighbors by cosine similarity within the scope. Score both input orders. See [measurements, thresholds and limitations](../evaluation/local-contradictions.md). Skip pairs longer than 512 tokens to avoid losing a qualifier. The English option conservatively skips non-ASCII letters. Neither model can guarantee complete coverage.
- **Consistency.** Re-read both versions before publishing. The unique pair index prevents concurrent jobs from duplicating a report. Text, kind, archive and project changes invalidate pending evidence. A pin change only affects importance. A superseded memory stops raising alerts even if pinned. Undoing a replacement can lead to a fresh review.
- **Communication.** Show compact warnings alongside relevant claims in MCP retrieval and briefings, including later requests after delayed discovery. Limit pair details on lists and search while marking disputed hits. A direct read gives the paired ids and titles. A high score alone is insufficient for an app alert. One memory must be pinned, a decision or a preference, unless the user has confirmed the conflict.
- **Authority.** The agent shows both claims and asks what to do before relying on either. A tool call cannot independently prove the agent accurately relayed the user's decision. Require a reason and a current review state, and reject stale decisions. Background summarization cannot resolve a detected conflict. Never infer a replacement from a timestamp.

## Decisions

| User action | Effect |
|---|---|
| Leave unresolved | No write. Both claims remain available. |
| Confirm | Create the canonical conflict link and keep the dispute open. |
| Keep both | Record how the contexts differ and stop reporting those versions. |
| Dismiss | Record why the prediction was wrong. No training or preference change. |
| Replace | Keep the user-selected memory and mark the other as superseded. Keep both histories. |
| Merge | Require user-approved combined text, update the selected memory and archive the other using the existing merge operation. |

A recorded decision updates both memory histories across clients. The ten latest decisions appear in the history view and on direct retrieval. Older events stay in SQLite. Permanent deletion follows the existing app-only policy and cascades to the deleted memory's reviews.

## Implementation notes

Migration 0010 matches [topic governance PR #33](https://github.com/ngotrunghieu7579-netizen/kepler/pull/33) at `ed21d0a`. Migration 0011 rechecks that idempotent prerequisite for installations with the earlier partial schema. It adds review records, audit events and queue triggers. Review logic does not require a topic assignment.

Manual links created outside detection retain their existing behavior. When a suggestion already exists, use the review operation to confirm it. The original [manual conflict rules](../app/conflicting-memories.md) still govern links without a tracked suggestion.
