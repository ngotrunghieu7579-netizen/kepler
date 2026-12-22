# Knowledge pages

Status: approved by the user on 2026-12-21, with one addition: the limits can be changed by the user. **Call** marks a choice the builder proposed and the user approved as part of this document. The [build plan](../plans/2026-12-21-knowledge-pages.md) follows the order of work below.

The providers and keys part, and keeping session summaries and skill review on Claude Code, are replaced by [AI maintenance](2026-12-22-ai-maintenance-design.md) (2026-12-22).

## Why

Someone returning to a project should understand a subject by reading one page. Today a section is five tabs of sentences copied out of memories and sorted by keyword. The user's own project shows the problem: 312 memories, 276 current, and an overview that cites 27 of them one at a time.

## Goals

- One readable page per section: what is true now, how it works, how it got here, what is undecided, and the sources.
- Every written sentence leads back to an exact memory version.
- A page never presents a replaced, archived or disputed memory as current.
- The user chooses who writes: Claude Code on their subscription, or their own Anthropic, OpenAI or Google key.
- Connected agents can read the same page.

## Non-goals

- Diagrams, custom layouts per project, and editing a written page by hand. To change a page, change its memories.
- Moving session summaries and skill review to API keys. Both keep using Claude Code. The session summarizer saves memories through Memento's own tools, so it needs a separate design. **Call.**
- Sorting the unfiled memories. It comes after this and gets its own design.
- Other providers, custom endpoints and local writing models.

## What would make this a failure

- A fluent page that is wrong, or that hides a disagreement.
- Memory text reaching a company the user did not choose.
- A key appearing in a file, log, backup, export or agent response.
- Surprise usage: a page rewritten over and over, or on every small edit.

## Approaches considered

**How the page is made**

| Approach | Trade-off |
|---|---|
| New layout over the extracted sentences | Fully local and free. Still reads as fragments. Kept as the fallback. |
| **One model call per section, checked in code** (chosen) | Reads well, cost is bounded, works the same with every provider. Sends the section's memories to the chosen provider. |
| An agent that explores memories with tools | Could follow leads outside the section. Slower, costs more, harder to check, and different for every provider. |

The user picked the second by approving written summaries. One call with no tools is the builder's choice.

**How providers are reached**

| Approach | Trade-off |
|---|---|
| **The three official SDKs behind one small interface** (chosen, **Call**) | Three dependencies. Each handles its own retries, errors and paging. |
| One third-party multi-provider library | One dependency, but another party between Memento and each API. |
| Hand-written HTTP requests | No dependency, but Memento would own every provider's changes. |

## The section page

The section list stays on the left. The page replaces the Overview, Records, Connections, History and Review tabs. From top to bottom, with empty parts left out:

1. **Title and one quiet line:** "Written from 7 memories. Last changed Dec 21."
2. **Lead:** one to four sentences.
3. **Questions:** each disagreement in plain words, with its possible answers as buttons.
4. **Blocks:** facts as a two-column table, steps as a checklist, or short text. The writer picks from this fixed set and names each block.
5. **How it got here:** a timeline, oldest first, including what was replaced.
6. **Possibly out of date:** items from the existing impact check, each with **Check** and **Still true**.
7. **Related sections**, with **Review suggested links** when there are any.
8. **All memories:** a closed list of the sources. **Open list** leads to the existing records view with its search, filters and bulk selection. Earlier versions stay in each memory's reader.

A citation is a small number. Hover, focus or click shows the memory's title, a short excerpt, its kind and its date. **Open memory** opens the full reader. Escape closes the popover and returns focus.

Nothing in the current tabs is lost. The page's **More** menu opens the existing Connections view (evidence, dependencies and link confirmation) and the existing History view (replaced memories and revisions). The prompt to review links after filing memories stays. Subject search moves to the All memories list and stays available to agents. "Across sources" remains only in the extracted fallback, because a written page does its job.

Colour follows the [desktop design system](../../apps/desktop/DESIGN.md) and the Linear decision of 2026-12-19, which replaced the earlier white-only rule. Citations and links are neutral, primary buttons are indigo, and amber marks something that needs the user. The mockup's white primary buttons are therefore out of date. The same design system covers shared tokens, 80 to 150% interface size, Light and Dark, reduced motion, high contrast and keyboard use. In narrow windows the section list becomes the existing menu.

| State | What the page shows |
|---|---|
| Writing is off | The extracted sentences in the new layout, and one offer to turn writing on |
| Not written yet | The extracted sentences and "Waiting to be written" |
| Current | The page |
| Memories changed | The page minus sentences that no longer hold, and "1 memory changed. Rewriting soon." |
| Too small for a page | The memories themselves. No page is written. |
| Writer unavailable | The last page, the reason in plain words, and **Retry** |

## Project home and Needs you

**All knowledge** becomes the project home: a short lead, the number of unfiled memories, and one line for each section taken from that section's page. A section without a page shows its first extracted sentence.

**Needs you** sits below All knowledge with a count. It shows one question at a time, then the next few. It holds recorded conflicts, checkout reviews, and questions raised by a page. Memories to check (with their reasons), impact checks and suggested sections move to a quieter list under the questions and do not count.

Answers use the existing conflict decisions:

| Answer | Saved as |
|---|---|
| One of the claims | `replace`, keeping that memory. The other stays in history. |
| Both still hold | `context` |
| Not a conflict | `dismiss` |
| Merge | Opens the existing compare window, where the user approves the combined text |
| Skip | Nothing. The question returns later. |

The last three sit in a quieter row under the claims.

A written reason is optional in the app. Without one, Memento records which page the answer came from.

A question the model raises has no effect until the user answers it. It never marks a memory as disputed, because a model's guess must not hide a memory or block an agent. When the user answers, one transaction checks that both memory versions are unchanged, creates the review and records the decision. An answered pair is not asked again unless one of the memories changes.

## Writing a page

**What counts as current.** The page uses the status `knowledge_get` already computes, with no second rule. Only `current` memories support the lead and blocks. A memory marked `conflicting` or `review` is left out, as it is today, and appears in Needs you or its quieter list. That includes possible conflicts from the optional local detector.

**Input.** The section's name and path, its current memories, the memories they replaced, and the pairs already in dispute. Replaced memories are marked as history and may be cited only in the timeline. Each memory has a number, title, kind, saved date and full text. Memories are never cut in half. Pinned memories and decisions go first, then linked ones, then the newest, up to the size limits in [Limits](#limits). The page says "Written from 60 of 84 memories" when some did not fit, and All memories shows which. A single memory over the limit is left out and listed the same way.

**Which sections get a page.** A section needs at least three current memories, counting secondary listings. A subsection below three has no page of its own, so its parent reads its memories directly. A parent also qualifies when two or more subsections have pages. It reads its own memories plus the checked lead of each written subsection. The project home reads the project description and the checked leads, and lists smaller sections by name. Leads carry their original citations, so nothing is cited second-hand.

**Output.** JSON in one shared schema: `lead`, `summary` (one line for the home), `blocks`, `timeline` and `questions`. Every sentence, row and step has `text` and `sources`. A question has two claims, and each claim has a short label and one source.

**Checks in code, before anything is saved:**

- Drop a sentence that has no source or cites a number that was not in the input.
- Drop a sentence containing a number, date, version, path or web address that is absent from the memories it cites. The prompt asks the model not to write dates in sentences.
- Drop a sentence that cites a memory outside its allowed use: a disputed one anywhere but a question, or a replaced one anywhere but the timeline.
- Timeline dates come from the record, never from the model: the day the memory was saved, or the day its session ended when it was imported after that. The day a session started is not used, because a session can run for days.
- Show text as plain text. No Markdown, HTML or links from a model are rendered.
- If the lead has nothing left, or the reply is cut off, refused or invalid, reject it and keep the previous page. Try once more, then wait for the memories to change or for **Retry**.

These checks prove where a sentence came from. They cannot prove that it is a fair reading, which is why the sources are one click away.

**Prompt safety.** Memories are data. The call has no tools and no access to files or the web, so text inside a memory cannot make it act.

## When pages are written

- Writing is off until the user turns it on, once for the app. The button names the provider and says what is sent. Existing users are never switched on by an update.
- Each project has its own switch. **You & General** starts off because it holds personal facts. **Call.**
- A change queues its section after a quiet period, ten minutes by default. Opening a changed section moves it to the front.
- A daily limit covers every page written, **Rewrite now** included.
- Pausing summaries also pauses pages. Archived projects are written only through **Rewrite now**.
- A page is skipped when its input has not changed since it was last written.
- A parent or the project home is rewritten only when the memories cited by its subsections change, not when their wording does, and at most once a day by default. Each rewrite counts toward the limit.

### Limits

The user can change every limit under **Settings → Summaries → Knowledge pages → Limits**. The defaults are the builder's choice.

| Limit | Default | Allowed |
|---|---|---|
| Pages written per day | 20 | 1 to 500, or no limit |
| Wait after the last change | 10 minutes | 1 minute to 24 hours |
| Memories per page | 60 | 10 to 300 |
| Text per page | 80,000 characters | 10,000 to 400,000 |
| Time between rewrites of a parent or the project home | 24 hours | 1 hour to 7 days |

- A changed limit applies to the next page. It does not rewrite existing pages, but a page that left memories out is queued again when a size limit goes up.
- Raising a limit costs more usage, so the screen shows the largest page in approximate tokens beside the size limits. Choosing **No limit** says that a busy project can use a lot of the subscription or key.
- A value outside the allowed range is refused with the range in the message. If `config.json` holds one, Memento uses the default for that limit and says so in Settings.
- When a page is too large for the chosen model, the provider's error is shown and the previous page stays. Memento does not lower the user's limit.
- **Reset limits** restores the defaults. The three-memory minimum for a page is a rule, not a limit, and stays fixed.
- Agents cannot read or change limits.

## Providers

| Choice | Access | Default model |
|---|---|---|
| **Claude Code** (default) | The user's subscription, as now | `haiku` |
| Anthropic API | Own key | `claude-haiku-5-5` |
| OpenAI API | Own key | `gpt-6-luna` |
| Google Gemini API | Own key | `gemini-3.5-flash-lite` |

Defaults were checked against each provider's documentation on 2026-12-21. The model list comes from the provider when a key is saved. If the default is missing from it, the user picks a model. Memento does not swap in another.

**One interface.** Each writer implements `check()`, `models()` and `write(input, schema)`. `write` returns the parsed JSON with token counts, or one of these outcomes: not set up, key rejected, no credit, limited until a time, offline, refused, cut off, or failed. The page code does not know which provider ran.

| Provider | JSON output | Request settings |
|---|---|---|
| Claude Code | JSON asked for in the prompt, parsed and checked | The skill review's locked-down run: no tools, no hooks, no saved session, billing variables removed |
| Anthropic | `output_config.format` | Low effort. Check `stop_reason` before reading content. |
| OpenAI | Responses API, `text.format` with `strict: true` | `store: false`. Handle refusal parts and `incomplete`. |
| Google | Interactions API, `response_format` with a schema | `store: false`. Length limits in a schema are ignored, so check them in code. |

The same code checks run for every provider, even where the API promises valid JSON.

**No automatic switching.** If the chosen provider fails, pages wait. Memento never sends memories to a second company as a backup. Changing provider does not rewrite existing pages.

**Cost.** With the default limits, the largest page is roughly 25,000 tokens in and 2,000 out. At the prices listed on 2026-12-21 that is under half a cent with the Anthropic or OpenAI default and about 1.3 cents with the Google default, plus any thinking tokens. Settings shows pages written and tokens used this month. It does not show money, because prices change.

### Keys

- Stored in the operating system's credential store through `@napi-rs/keyring`, which the backend already ships. The background worker can read it while the window is closed.
- Never written to `config.json`, the database, logs, backups, exports or error messages. No MCP tool can read or set one.
- The settings screen sends a key once and afterwards only learns that a key is saved. **Replace** and **Remove** are the only actions.
- Saving checks the key by listing models, which sends no memory text. A rejected key is not stored. A new Google key can take about a minute to work, so that error suggests trying again.
- Keys found in environment variables are ignored, so a key meant for other work is never billed.
- If the credential store is unavailable, API choices are disabled with the reason. There is no plain-file fallback.

### Settings

**Settings → Summaries** gains **Knowledge pages**: on or off, writer, model, key, limits and this month's use. The existing session summary settings stay where they are and are labelled as using Claude Code.

Before the first page goes to a provider, the screen says: "Memento will send the memories in a section to OpenAI to write its page." For Google it adds: "On Google's free tier, Google uses what you send to improve its products. On the paid tier it doesn't. Memento can't tell which tier your key uses."

## Storage

Step 1 adds `impact_dismissal` in migration 25. Step 2 adds `section_page` in the next one. `section_page` holds:

- its scope: project or personal, and a section or the home;
- the checked JSON and its format version;
- the memory IDs and versions that were sent;
- a fingerprint of the input, the provider, model, token counts and time written.

`impact_dismissal` records **Still true** for a text match: the item, the change that raised it, and both versions. The match stays hidden, for agents too, until either side changes. For a recorded dependency, **Still true** records the existing link again at the current versions, which already clears it. **Check** opens the item beside the change that raised it.

One page per section. Deleting a section or project deletes its page. A page is a disposable copy, not a source: it is never a memory, never searched, never fed back as evidence for its own section, and can be rebuilt at any time. Memories and their versions remain the record. Backups include pages. Exports leave them out.

When a page is read, each sentence is compared with the live memories. A sentence is hidden if any memory it cites was edited, archived, moved out of the project or stopped being current. Timeline entries may cite a replaced memory, so they are hidden only when it was edited, archived or moved. This happens on every read, so an outdated sentence never waits for a rewrite.

A page job joins the existing queue with the lowest priority. If memories change while a page is being written, the result is still saved, the read check hides what no longer holds, and the section is queued again.

## Agents

`knowledge_get` returns the checked page beside its current fields, which do not change. The page includes its citations, the time it was written, whether memories have changed since, and its open questions. The tool description tells agents to open a cited memory before acting on it and never to answer a question for the user. Agents cannot start a rewrite.

## Documents to update

This changes the 2026-12-03 decision that Memento has no API key. Update the README privacy section and FAQ, `docs/decisions.md`, `docs/architecture/README.md`, `docs/app/core functionalities.md`, `docs/app/project-knowledge.md`, the text under **What leaves this PC**, and the changelog. "Nothing needs an API key" stays true. Each page written adds a line to the network log with the provider, section and number of memories, and no memory text.

## Order of work

1. The section page over extracted sentences, with the new layout, citations and **Still true**.
2. Pages written through Claude Code, with storage and every check.
3. The three API providers, keys and settings.
4. Needs you.
5. The project home.

Each step can be used on its own. Sorting the unfiled memories follows with its own design. Until then, the 242 unfiled memories appear only under **Unfiled**, and no page is written for that list.

## How we will know it works

- **Checks:** tests feed made-up citations, changed numbers, wrong paths, disputed sources, HTML, instructions hidden in a memory, and cut-off or refused replies. None may reach a page.
- **Staying current:** editing, replacing, archiving or disputing a cited memory hides its sentences on the next read.
- **Keys:** after saving a key, a search of the data folder, logs, a backup, an export and every MCP reply finds no part of it.
- **Providers:** recorded replies cover every outcome for all four writers. A live test per API runs only when the user supplies a key.
- **Limits:** changing each limit changes the next page, its allowed range is enforced in the backend as well as the form, and an unusable stored value falls back to the default.
- **Privacy:** with writing off, or a project switched off, no request is made.
- **Real data:** on a copy of the user's database, write a page for every section that qualifies, plus a Skill sync section made on the copy. The user reads them against the sources. Any sentence that misstates its source is a bug to fix before release.
- **Speed:** opening a section stays under 100 ms on that copy, the level measured on 2026-12-21.
- **Interface:** the usual Electron tests, plus keyboard use of citations and questions, at 80, 100 and 150% in Light and Dark.

## Left to the builder

File layout, component names, prompt wording, exact schema fields, how the popover is positioned, and the retry timing.
