# AI maintenance

Status: direction approved by the user on 2026-12-22. **Call** marks a builder's choice. This replaces the providers, keys and "session summaries stay on Claude Code" parts of [Knowledge pages](2026-12-21-knowledge-pages-design.md). That document still governs how pages are written.

## Why

On a copy of the user's data the local conflict model had finished 460 checks and found nothing. It scored 0 of 31 pairs already linked as conflicting or replaced, while simple control sentences scored 0.99. Claude Haiku, given the same pairs, flagged 28. 23 of those were outdated facts, not contradictions. 242 of the project's 312 memories were unsorted.

## What the user decided

- **One model does every AI job.** Settings has one provider and one model. No per-task choice.
- AI judges conflicts and sorts memories, using a small model such as Haiku or GPT-6 Luna. For Google that is Gemini 3.5 Flash-Lite, if it proves good enough; Helium costs three to five times as much.
- Every session that needs a summary gets one.
- The order: conflicts and outdated facts, better memories at save time, sorting, knowledge pages, a project briefing.
- Search, duplicate vectors and backups stay local. The user makes every decision about which memory is true.

## Approaches

| Approach | Trade-off |
|---|---|
| **One `ask()` with the official SDKs and Claude Code behind it** (chosen) | Three dependencies, one place for keys, limits and errors |
| A multi-provider library | One dependency, but another party in the path of private text |
| Tool-using agent per job | Only works with Claude Code, and cannot be checked before it writes |

## One connection

`ask(store, { task, system, prompt, schema, maxOutput, label })` makes one call without tools and returns parsed JSON or one outcome. No feature knows which provider answered.

| Provider | Access | Default model |
|---|---|---|
| Claude Code (default) | The user's subscription, as today | `haiku` |
| Anthropic | Own key | `claude-haiku-5-5` |
| OpenAI | Own key | `gpt-6-luna` |
| Google | Own key | `gemini-3.5-flash-lite` |

- Keys live only in the operating system's credential store. Never in `config.json`, the database, logs, backups, exports, errors or MCP replies. Environment keys are ignored.
- If the provider fails, work waits. Memento never sends text to a second company.
- Every call that is sent adds one `network.log` line. Each one that reaches a model adds an `ai_run` row with token counts. Neither holds memory text.
- Memory text is quoted data in every prompt. Replies are checked in code, whatever schema the provider promises.
- **Call:** "Daily limit" (default 200, 1 to 5,000, or no limit) covers conflicts, sorting and skill checks. Summaries, the comparison before a summary saves its memories, and the connection test are not counted, because a limit must not leave a summary missing. Skill checks also keep their own cap of 30 a day.
- ChatGPT sign-in is a later prototype. Google subscriptions are not possible under Google's terms.

## Conflicts and outdated facts

1. Local search finds the 20 nearest memories of a new or changed memory in its project (or general memory), similarity 0.3 or more, and up to 4 from elsewhere at 0.55 or more. Memories of its project that share a rare identifier, or a rare name in both titles, are added, up to 28 in total. **Call.**
2. One call judges up to 8 memories with their neighbours, bounded to 120 pairs. **Call.** Verdicts: `same`, `replaced`, `conflict`, `fine`. Each verdict but `fine` names the exact point.
3. `same`, `replaced` and `conflict` become a suggestion in the existing review window. The user confirms with one click. The reason is optional and defaults to the point the model named.
4. For `replaced` the model names the newer memory. It is preselected, never applied.

A suggestion is a guess. It does **not** mark a memory disputed, block an edit, remove it from a knowledge page or tell agents to stop. Only a confirmed review or a recorded link does. The local contradiction model is retired: not downloaded and not run.

## Sorting

- Local sorting files the clear cases at save time, as now. AI takes the memories it left loose.
- One call reads the project's sections (name, path, a few example titles) and up to 25 loose memories. It answers with a section or none, and whether it is sure.
- **Call:** sure answers are filed directly, as local sorting does today, with an undo for each batch (Settings offers it for the latest). Unsure ones stay loose. AI never creates a section and never moves a memory that someone already filed.
- A memory is asked about again only when its text or the list of sections changes. After an undo, only when its text changes.

## Summaries

Two problems: gaps, and working with only one provider.

**Every session that needs one.** A session needs a summary when it is finished, is not a subagent (its parent covers it), and its transcript has text. Causes found on real data:

| Gap | Sessions | Fix |
|---|---:|---|
| Older than Memento, never queued | 54 | Settings shows the count and **Summarize all**, without the 30-day limit |
| Codex archived the file before the session was closed | 5 | The sweep closes an idle session from Memento's own copy |
| Ran inside the data folder | 1 | Skip only Memento's own runs |
| Opened and closed without a message | 41 | Counted apart as without messages, not as missing |

Settings shows "All N sessions summarized" or how many remain and why.

**Any provider.** The model gets the condensed transcript, with a few facts about the session (and on a continuation the earlier summary and saved titles), and returns `{ title, summary, memories[] }`. Code saves them. With upkeep on, each memory is first compared with its nearest saved ones in a second call that uses the conflict judge: `same` is skipped, the rest are saved, and `replaced` or `conflict` becomes a suggestion. The summarizer still only adds. With upkeep off, only the local duplicate check runs. If the second call fails, the memories are saved and the ordinary conflict job checks them later.

## Turning it on

Summaries and skill checks go to the chosen provider, Claude Code by default, without a switch for upkeep. Conflict checks and sorting send saved memories, so they are off until the user turns on **Check for conflicts and sort memories**. The switch names the company. Changing provider turns it off again, even from Claude Code to an Anthropic key. Turning it on queues a check of everything already saved.

## Later, each in its own change

Knowledge pages through `ask()` ([stage 2 plan](../plans/2026-12-22-knowledge-pages-stage-2.md), whose migration number and Writer interface change), then the project briefing, "Needs you" and the ChatGPT sign-in prototype.

## How we will know it works

- Every outcome of all four providers is covered with recorded replies. Live tests run only with a key the user supplies.
- After saving a key, no file, log, backup, export or MCP reply contains any part of it.
- With upkeep off, no memory leaves the PC for conflicts or sorting.
- On a copy of real data: at least 25 of the 31 known pairs flagged **through retrieval**, not handed over. The user labels about 40 suggestions to measure false alarms.
- On the same copy, no session that needs a summary is left without a queued or finished one.
