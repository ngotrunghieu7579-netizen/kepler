# Changelog

What changed in each release of Memento, newest first. Changes that are merged but not released yet
wait under **Unreleased**; when you make a release, give that section the new version and date.
Sort each release under `### New`, `### Changed` and `### Fixed` (also `### Removed`, `### Known
issues`): the release workflow copies the section into the GitHub release, and the website turns
those headings into coloured tags. A tag with no section here makes no release.

## Unreleased

### Fixed

- Session titles now skip pasted attachment details and use the actual request. Memento recovers older clipboard titles from saved transcripts when possible.
- Beta 4 now finds Beta 4.1 through Check for updates. Future builds report when GitHub has no compatible release instead of saying the app is up to date.

## 0.1.0-beta-4.1 (2026-12-26)

### Changed

- On Mac, search fields use the native macOS search control and focus ring. Links and controls follow your system accent. Success, warning and error indicators use the Mac system colours.
- On Mac, sidebar names are larger and clearer. List selections have rounder corners and icons have thinner outlines. Projects start with neutral icons. Choose a colour in the icon picker to show it again. Existing project symbols and colours are saved.
- On Mac, keyboard hints are larger. Hover or focus Back, Search and New memory to see their shortcuts.
- On Mac, the dark workspace uses a softer charcoal background. The main sidebar meets the workspace at a thin divider and picks up colours from behind the window through the native macOS sidebar blur. With Reduce Transparency or Increase Contrast on, it is solid.
- On Mac, Search opens as a floating Liquid Glass panel over the window. It closes when you click elsewhere.
- On Mac, Settings has its own window with the same translucent sidebar and rounded workspace as the main window. The compact index keeps all 14 pages in reach. ⌘W or Escape closes it.
- On Mac, the undo message, the update notice and the Get started card float on glass. They never take the keyboard from what you are doing.
- On Mac, menus are the system's own. A two-finger tap opens one on projects, sessions, memories, handoffs, skills and documents, with the actions you had to open the item for before. Shift+F10 opens it from the keyboard. The ••• buttons, filters and view options use the same menus.
- On Mac, a two-finger tap on text offers Look Up, spelling, Cut, Copy and Paste.
- On Mac, questions such as Delete forever are system alerts attached to the window. Return and Escape both give the safe answer.
- On Mac, the menu bar has Settings, New Memory, Search and Undo.

### Fixed

- Beta builds with a patch number now check the same update channel as previous betas.

### Known issues

- If Beta 4 reports that you’re up to date, download Beta 4.1 from the [release page](https://github.com/ngotrunghieu7579-netizen/memento/releases/tag/v0.1.0-beta-4.1).

## 0.1.0-beta-4 (2026-12-25)

### New

- **Memento for Apple silicon Macs** is available as a DMG and ZIP alongside the Windows installer. The Mac app is signed ad hoc and has not been notarized by Apple. macOS may block it from opening.

### Fixed

- On Mac, file grants and linked personal skills now work through the system aliases `/var` and `/tmp`.
- On Windows, reinstalling Memento stops its own MCP servers so you can keep Claude open. You may need to reconnect Memento afterward.
- Mac shortcuts now accept Command for search, new memories, Settings, undo, saving multiline project fields and scrolling to zoom. Shortcut hints show ⌘.
- Settings, delete confirmations and recovery now say “this Mac” on macOS.
- Handoffs show thumbnails for high-resolution screenshots up to 2 MiB, 8.5 million pixels and 4096 pixels per side.

## 0.1.0-beta-3 (2026-12-24)

**Project knowledge you can read as pages, your choice of AI, and handoffs that stay up to date.** Beta 2 does not offer this update by itself, so install this installer over your existing Memento. Your library stays in place.

### New

- **Experimental passage search.** Agent search and maintenance can find individual statements inside long memories. Both use a shared local index and keep the original notes intact. Each feature is off by default during evaluation.

- **Second check for memory conflicts.** When AI maintenance flags conflicts or replacements, a separate call checks whether the facts can coexist. If the checks pick opposite winners, Memento keeps both notes without asking you to review them until one changes. Verification counts toward the daily call limit.

- **Evidence for memory reviews.** AI checks now compare complete notes, including the ends of long memories. Memento validates citations for both sides, shows the changed passage in reviews and keeps unsupported answers out of the comparison history. A resumed session can save a changed fact under its original heading.

- **Library maintenance.** Choose Local, AI-assisted or Autonomous in Settings → AI. Preview existing reviews locally, back up and track repairs, or undo a verified duplicate or version change. Automatic sorting has a separate switch. Pre-save comparisons now count toward the daily limit.

- **Project knowledge.** Start blank, edit a developer blueprint or review a proposal from your own agent. Organize nested sections and follow a local summary back to the exact memory versions that support it. Review emerging subjects, disputed claims and the impact of changed evidence. Connected agents can read the same view with `knowledge_get`.
- **Safer workspace updates.** Checkout comparisons preserve spaces in folder names. When another client changes the project, refresh the organization dialog in place and review your selections before saving.
- **Subject summaries and evidence review.** Focus a digest on a phrase across filed and unfiled memories, compare conflicting checkout instructions, and confirm suggested links. Review every proposed filing and see which items overlap. Changes to evidence appear before possible text matches, with a warning when a scan is incomplete.
- **A page for each section.** Knowledge opens as one page to read, without tabs. Numbers after each sentence preview the memory it came from. A dated timeline shows how the section got here. Under Possibly out of date, compare an item with what changed, then choose Still true to clear it. Review, Connections, History and All memories are in the More menu.
- **Every memory in its workspace.** Open Knowledge, then More → All memories in a project or You & General to search, edit, bulk-organize and restore individual memories. This replaces the global Memories page. Ctrl+K still searches across projects.
- **Failed approaches.** An agent can record an approach that was tried and ruled out, with why it failed and the decision it led to. Search finds it by what was tried, by the error text or by meaning, and marks it as a failed approach so it never reads as advice. Briefings label it, knowledge pages show it as ruled out, and picking up a handoff shows up to three related ones from the same project. When one no longer applies, archive it with a reason: it leaves all of these, and its history stays. Memento never records one by itself, and automatic library maintenance never replaces one. The desktop app tags failed approaches in memory lists, search and links, and shows why they failed.
- **Files a memory relies on.** An agent can now say which files a memory depends on. When one changes or goes missing, the memory is marked for a recheck in search, briefings, its Connections, handoffs and **Possibly out of date**. **Still true** clears it until the file changes again. Nothing is edited for you, and only files an agent has access to are read.
- **What to recheck in a handoff.** Opening a handoff, or picking one up from an agent, now starts with what may no longer hold: linked memories that changed, were replaced or archived, disagree with another memory, or rely on something that changed. One cause gives one item. Nothing is decided or edited for you, and agents are told to ask you about a disagreement.
- **Subagents under their session.** Expand a session to read the subagents it started, including work delegated between Codex and Claude Code.
- **Choose your AI.** **Settings → AI** holds one provider and one model for every AI job: Claude Code on your subscription (the default), or Anthropic, OpenAI or Google with your own API key. Keys are kept only in the operating system's credential store. If a provider fails, the work waits and nothing is sent to another company. A daily limit (200 calls unless you change it) covers conflict checks, sorting and skill checks.
- **AI conflict and outdated-fact checks.** Turn on **Check for conflicts and sort memories** to have your provider compare saved memories. It is off until you turn it on, because saved memories leave your computer. What it finds is a suggestion that only you can confirm. Until then nothing is marked disputed and agents are not told.
- **AI sorting.** With the same switch, memories that local sorting left unsorted are filed into your existing sections when the model is sure. **Undo** takes a sort back.
- **Summarize all.** **Settings → Summaries** shows how many finished sessions have a summary and can queue the rest, whatever their age.

- **Handoffs that stay up to date.** When Claude Code finishes a turn that changed files or made a commit, Memento asks it to bring the handoff for that work up to date before it stops. Turns that change nothing end as before. If Claude Code shows as out of date in **Settings → Connected agents**, reconnect it, then start a new session.

### Changed

- **Deeper colours.** Project colours, buttons, links and status colours use a richer, darker palette that stays clear in both Dark and Light. Your projects keep the colours you picked, in their new shades.
- **Resize and close the side panels.** Drag the edge of the lists and side columns in Skills, Knowledge, Documents, a project's overview, New memory and a handoff. Buttons hide the preview in Skills, Sessions and memory lists, the document list, and Knowledge's section list. With a preview hidden, choosing an item opens it over the list or on its own page. Memento remembers each size and what you closed.
- **Claude is one agent.** Claude Code and Claude Desktop now show as Claude in Settings, session and memory lists, filters, charts, Skills and "Saved by" lines. In Connected agents, each Claude app keeps its own row under Claude, so you still connect, restart or disconnect each one separately. Claude counts as connected when either app is. Your saved memories and sessions are unchanged.
- **Fewer stops, fuller handoffs.** When memories disagree, agents still show you both and ask, but carry on with work that does not depend on the answer. Handoffs now keep every finding, decision and open problem instead of trimming them for length.
- **Copy prompt leads an open handoff.** Edit it, tick tasks, attach files or mark it complete directly. Once an agent picks it up, only that agent changes it.
- **A simpler welcome.** The first step now sits on the same card as the rest of setup, and says that AI summaries send transcripts to the provider you choose.
- **Summaries and skill checks use the model you choose.** The model returns the summary and memories, and Memento saves them itself. It no longer gets Memento's tools.

### Fixed

- **Claude Code with an API key.** Setup no longer says Claude Code is signed out when it works with an API key or a cloud provider. It explains that Memento won't spend that key on session summaries, and what to do instead. A key kept in Claude Code's settings no longer shows as ready.
- **Small windows.** New memory no longer draws its choices over the text box and Save, and Save stays in view. The Skills header stays on one line. The undo message is no longer cut off, or drawn over an open memory. A session's page no longer scrolls sideways when its project has a long name.
- Handoffs show the agent's name (Claude) instead of its internal id (claude-code).
- Library maintenance checks for edits before skipping a duplicate or counting a replacement as resolved. Grouped repairs respect conflicts on either side. Permanently deleted notes leave no maintenance undo entry. Invalid sorting settings keep AI sorting off.
- **Missing briefings.** A session that started while Memento's library was locked for a moment could get no memories. It now waits a little longer and shows them.
- **The old name in a failed briefing.** When Memento can't read its library as a session starts, the note to the agent now says Memento instead of Kepler.
- **Codex settings on Connect and Disconnect.** Connect keeps the options and variables you added to Memento's entry in Codex's config.toml. Both leave neighbouring comments, multi-line text and line endings alone, and refuse a file whose text never ends.
- **Settings after a failed Connect.** Undoing a failed Connect no longer discards changes made to the same settings file in the meantime. If both changed the same setting, yours stays and a backup is kept beside the file.
- **Folders with a `$` or a backtick.** Memento's Claude Code hooks now run when its path or your library's path contains one. Reconnect Claude Code once if you were affected.
- **Selection in the light theme.** Selected and hovered rows were white on white in Sessions, Handoffs, Skills, Documents and memory lists. They now stand out.
- **Outcomes in the session list.** Sessions with a recorded model show their project and summary or status again. Search still finds a model by name, and subagents still name theirs.
- **The Get started card.** It had stopped appearing after setup. It is back on All projects, and opening a project ticks its last item.
- **Sessions that were never summarized.** A session whose Codex file was archived before it closed is now closed from Memento's own copy. Only Memento's own AI runs are skipped, not every session inside the data folder. A session with no messages is no longer counted as missing a summary.

### Removed

- **The Claim and Release buttons on a handoff.** Agents still claim a handoff themselves, so two never work on the same one.
- **The local conflict-detection model.** It is no longer downloaded or run. In testing it found none of 31 known pairs. Its unconfirmed suggestions are cleared. Confirmed conflicts stay.

### Known issues

- **Beta 2 does not offer beta 3.** Its update check says it is up to date. Download the beta 3 installer and run it over your existing Memento.
- **Connect and Disconnect changed in this release.** Automated tests cover them, but they have not been tried by hand in the installed app. Tell us if a client's settings look wrong afterwards.

## 0.1.0-beta-2 (2026-12-20)

**Skill Sync, models that install themselves, and fewer ways for a background task to go wrong.** Beta 1 cannot offer this update by itself, so install this installer over your existing Memento. Your library stays in place.

### New

- **Skill Sync.** Sync personal skills between Claude Code, Codex and the shared .agents folder on this computer. Choose Sync now or automatic syncing while Memento is open. Sync starts off. A check beside the agent logos confirms all three folders match, including scripts and assets. Missing or outdated copies and conflicting edits are marked in the list.
- **Linked skills count as copies.** Skill Sync recognizes a linked installation when it points to the same skill in another personal folder.

### Changed

- **Memento installs its local models by itself.** The installer downloads the search model
  (about 130 MB) and the conflict-detection model (about 355 MB) from Hugging Face. If one is
  missing or damaged later, or the install was offline, the app downloads it again in the
  background and retries every 10 minutes. A download cut off by closing Memento or the installer
  starts again cleanly instead of leaving a broken model. The **Search model** page in Settings is gone, and
  first-run setup shows search by meaning installing instead of asking you to turn it on.
- **One conflict-detection model, on by default.** Conflict detection now uses the multilingual
  mDeBERTa model, the only tested one that handles more than English. It raised the fewest false
  alarms across English, Vietnamese and mixed memories, but can miss real disagreements. It
  turns on by itself once the models are installed. Settings → Conflict detection keeps
  **Turn off** and **Turn on**, and an earlier Turn off is respected. Libraries that used the
  English-only model move to the multilingual one, and their memories are checked again.

### Fixed

- **Update checks keep working on every Memento beta.** Memento's beta tags use a hyphen (beta-1, beta-2), which electron-updater treats as a channel of its own. The fix that kept beta 1 on the beta channel now covers every hyphenated beta, so a beta 2 install says it is up to date instead of showing an error.
- **One backup at a time.** The automatic backup check no longer starts a second backup while the
  first is still being written, which could leave two backups made moments apart.

### Known issues

- **Beta 1 does not offer beta 2.** Install the beta 2 installer manually. Updates from beta 2 onward need a tag electron-updater can follow; the next release may use a different tag format.
- **Skill Sync is tested against copied files, not against each agent.** The tests prove the folders match and the list refreshes; they do not prove that Codex or Claude Code loads a copied skill. Tell us if one does not.

## 0.1.0-beta-1 (2026-12-20)

**First release under the Memento name.** Memento continues Kepler with a new desktop icon and a workspace built around projects. Existing libraries stay in place. If you use Kepler, install this beta manually. Earlier versions may skip it in update checks.

### New

- **Appearance.** Choose Light, Dark or System, adjust pointer cursors and resize the interface in Settings or with Ctrl and the mouse wheel. Ctrl+0 restores 100%.
- **All projects.** Find work that needs attention and see your latest sessions. Search and
  sort projects, filter for recent activity or open handoffs, and compare activity over seven days.
- **Project icons you choose.** Each project has an icon and a colour, picked from 40 filled
  icons and eight colours or a neutral option. Click a project's icon in the sidebar or project list to change it, or let
  Memento pick one. Agents can set it too (`project_update`, as `surface`).
- **Memories remember how they changed.** Each edit is a revision (better wording) or an
  evolution (the answer changed, with a reason). History shows evolutions as a timeline with the
  small revisions folded between them, and you pick the kind when you edit.
- **Evidence stays with the memory.** Agents can attach PRs, commits, files, links, documents,
  skills, handoffs and other memories. The reading panel's **Connections** shows each one with its
  state when it was recorded and now. When you have given that agent access to the folder, a
  small file is copied into Memento and a large one is referenced where it is; otherwise Memento
  keeps only the file's path. Links are never fetched: a web link asks before it opens.
- **Sessions and skills behind a memory.** Each version records the session it came from when
  Memento can tell for certain. **From the session** lists the skills that session used, with the
  exact version when the text matches.
- **Dependencies.** A memory can depend on another. When that one's answer changes, briefings and
  search say "dependency changed".
- **What a session did and was told.** Claude Code sessions record the exact briefing they
  received; Claude Code and Codex sessions record the commits and PRs they made. Agents read them
  through `memory_trace` and `session_get`.

### Changed

- **All projects replaces the galaxy view.** Open a project from the sidebar or return to a recent session from the home screen.

- **Smoother navigation.** Selection highlights follow rapid arrow presses. Search, Settings,
  and the memory editor open with the same motion from shortcuts and clicks. Memento respects
  your system’s reduced motion preference.

- **Settings.** Find a section by typing its name or a control in the new floating window. Close it to return to the same workspace. Gemini and Antigravity now use their full-colour marks.
- **Project shortcuts.** Star a project to move it into Favorites, expand it in the sidebar to open a tab, and search documents by title or folder.

- **A project workspace.** Keep the project open while reading sessions, reviewing handoffs
  or editing documents. Resize the list, browse with the arrow keys and press Enter to expand
  the selected item. Memento remembers your place when you switch projects in the same window.
- **Knowledge by topic.** Browse a memory in any of its topics, read its history alongside
  the list and group records by topic, type or author. Filter by who saved a memory, its topic,
  whether it is pinned and whether it has changed.
- **Handoff pages.** Review progress, tasks, code, context and history together. See a live
  preview as you draft the note for the next agent.
- **Desktop navigation.** Open Memories, Sessions, Handoffs and Skills directly from the
  sidebar. Right-click a project to jump to its sections or change its icon. The project
  overview now shows properties, resources and expandable records together. Filter handoffs
  by project and status.
- **Reading and editing.** Show or hide the project preview, remove filters individually and
  compare document history beside the current text when the window is wide enough.
- **Clearer controls.** Rounded tabs and grouped settings make the active view easier to
  spot. Indigo marks primary actions and enabled switches. Task status uses both shape and
  colour. Project icons, agent logos, pull requests and test results keep their colours.
- **For MCP clients:** a new tool, `memory_trace`, shows how a memory came to be, now or at an
  earlier version. `memory_update` takes optional `change`, `session_id` and `references`;
  `memory_save` takes optional `session_id` and `references`; `memory_history` takes
  `change`, `offset` and `limit`; `session_get` takes `include_briefings`; links gain the
  kinds `depends_on` and `supports`; `memory_get` may add one `note` line. Calls made the old
  way answer as before.

### Fixed

- **Opening existing libraries.** Memento now opens session databases from previews using versions 21 and 22. If the original Beta 1 reports newer data, download and run the refreshed installer manually. Keep your data folder in place.
- **Handoffs made by Codex through T3 Code show the Codex logo.** The creator row used to show a
  plain "c" when Codex reported itself as `codex-mcp-client`.
- Citing a changed PR or a large file again keeps the earlier evidence in history. Confirming
  a dependency again clears its warning in the open app.
- Memento scans previously saved Codex sessions for commits and PRs. It recognises multiline
  commands and skips failed commands that print an existing PR link.

## 0.1.0-beta.3.2.5 (2026-12-17)

### Changed

- **Updates show their progress.** After you click Restart, a small installer window stays in
  front with a progress bar until Kepler opens again, instead of a minute with nothing on screen.
  It asks nothing: the click on Restart is enough. The update to this version still installs
  without a window, because the version you have running starts it; the next one shows it.
- **Updates and installs are quicker.** Kepler leaves out the files it never uses, so the
  installer writes about a third as many. On a test PC an update went from 77 seconds to 30.

### Fixed

- **After an update, Claude no longer talks to the old Kepler.** An update now closes the copies
  of Kepler that Claude Desktop, Claude Code and Codex run in the background, as it was meant to.
  Before, they kept running the previous version until you restarted those apps. As before,
  restart Claude Desktop after an update, and run `/mcp` in an open Claude Code session.
- **"Kepler is running" now comes up when it should.** Installing or uninstalling by hand while
  Kepler or a Claude app is using it now says what to close. Before, the installer couldn't see
  Kepler running and went ahead anyway.

## 0.1.0-beta.3.2.4 (2026-12-17)

### New

- **Contrast slider.** Settings → Graphics quality has a Contrast slider from 0% to 150%. 0% is
  the standard look; moving it up makes darks blacker and text brighter. It is saved on this
  computer and **Reset** puts it back.

### Changed

- **Pure black look.** The window is now true black, like T3 Code, with plain grey panels,
  menus and lines in place of the slightly blue near-black.
- **Agent logos in their own colours.** Claude, Codex, Cursor, GitHub Copilot, Gemini CLI,
  Antigravity and Zed show their brand colours wherever their logo appears: Skills, Sessions,
  Settings, Handoffs and the project page.

## 0.1.0-beta.3.2.3 (2026-12-16)

### New

- **Personalized handoff prompts.** Copy prompt now includes a note from the previous agent about
  where to resume and what to verify. Edit or clear the note in the handoff editor. Successors
  start with a blank note. Handoffs without a note use the standard prompt.

## 0.1.0-beta.3.1.2 (2026-12-15)

### New

- **Pick up unfinished work in Handoffs.** Save the goal, progress, decisions, blockers and next
  steps in a project or General. Filter by project or status and see who created the handoff,
  who has claimed it and which tasks remain.
- **Continue in another agent.** Choose **Copy prompt** on an open handoff and paste it into a
  connected agent. The prompt includes the handoff ID and instructions for retrieving the latest
  revision. The agent uses its own access and claims the work before updating it. History keeps
  earlier revisions and links to follow-up handoffs.
- **Keep evidence with the work.** Attach local copies or link files, URLs, memories and skills.
  Preview supported images, documents, logs and media in Kepler. In **Handoff permissions**,
  choose which projects each connection can access and which linked files it can read.
- **See linked GitHub pull requests.** Open a PR from the list or reader. Status checks are on
  by default and send the repository owner, name and PR number to GitHub without signing in,
  even for private repository links. Kepler caches the last known status locally. Turn checks
  off in **Handoff permissions** to keep links offline.
- **One memory, more than one topic.** A memory that belongs to two subjects, such as a deploy
  failure caused by a database migration, keeps its home topic and can be listed in up to three
  other topics as well, without a copy. Select memories in a topic and choose **Also list in…**;
  each topic shows them under **Also in this topic**, with Remove. Agents can do the same with
  `topic_edit add_secondary` or `memory_save` `also_topics`, only for topics that already exist.

## 0.1.0-beta.3.1.1 (2026-12-15)

### New

- **Check memories for conflicts on your device.** In Settings → Conflict detection, choose a
  smaller English model or a multilingual model for English and Vietnamese. Kepler checks existing
  memories, then new and edited ones in the background. Checks span all topics and the asteroid
  belt within a project. General memory stays separate.
- **Review both sides from the top bar.** Compare the original text, sources, dates and available
  session context. Amber highlights important possible conflicts and red marks confirmed ones.
  Confirm a conflict, dismiss a false alarm, leave it open or decide how to resolve it. Kepler
  records your decision and reason. Neither claim wins automatically.
- **Resolve conflicts in chat.** Agents receive warnings on relevant reads and briefings and are
  asked to show you both claims. The new `memory_review` tool applies your decision after you choose.

### Changed

- **Agents keep topics tidy instead of multiplying them.** When Claude Code, Codex, Claude Desktop
  or the session summarizer saves a memory, Kepler files it under an existing topic whose name (or
  old name) matches, or whose memories it clearly resembles. If no topic fits clearly, the memory
  waits in the asteroid belt, still fully searchable. Saving no longer creates topics, so agents
  can't end up with Auth, Login and Authentication side by side. Renamed and merged topics remember
  their old names. Memories you write in the app are filed the same way once Kepler has read them.
  Agents can create or rename topics only if you turn on **Settings → Agents → Let agents name
  topics**.
- **For MCP clients:** the `topic` argument of `memory_save` is now a hint and never creates a
  topic; the result says where the memory went and why (`topic.status`, `by` or `reason`).
  `topic_edit new` and `rename` need the user's permission, `new` needs the ids of the memories that
  start the topic, and both are refused for a name a topic has or had. `topic_list` shows each
  topic's old names as `aliases`.

### Fixed

- If automatic filing fails, the memory stays in the asteroid belt. Editing it later no longer
  retries the failed assignment. The memory remains searchable and eligible for conflict checks.
- Linking a folder through an agent cannot move disputed memories out of review. Archiving a
  project hides its alerts while keeping those memories protected from agent edits.

## 0.1.0-beta.3 (2026-12-14)

### New

- **Organize memories by topic.** Create, rename, split and merge topics inside a project or About me.
  Move memories individually or in groups and undo recent edits. With the local search model installed,
  Find similar suggests groups for review. Existing memories keep their text and history.
- **Agents can file memories too.** MCP clients can inspect topics with `topic_list`, organize them
  with `topic_edit` and pass a topic name to `memory_save`.
- **Browse your installed skills.** The new Skills page brings together skills from Claude Code,
  Codex, shared agent folders, projects and Claude plugins. Search with / or filter by category,
  agent or plugin. Compare versions line by line, see where each copy is installed and open its folder.
  Resize the panes or press Ctrl+B to collapse the sidebar.
- **Keep a local skill library.** Kepler watches skill folders, checks periodically and keeps version
  history without modifying your source files. Rescan on demand, change categories, archive and
  restore entries or permanently remove a library copy after uninstalling the skill everywhere.
  MCP clients can search, list, read and categorize skills.

### Changed

- **Explore the galaxy.** Personal memories sit in the central cloud. Projects are stars, topics are
  planets and filed memories are moons. The asteroid belt holds unassigned memories. Dust streams
  show links. Drag to rotate, zoom toward a target and press Esc to step back. The resizable side
  panel groups topics, sessions and linked memories.
- **Compare projects.** Expand multiple rows to compare activity and memory types. Animated project
  icons match the galaxy across Projects, project creation, Settings, Memories and Sessions.
  They respect reduced motion.
- **See project activity at a glance.** Overview shows pinned memories, session summaries, documents
  and last activity. Compare 7, 30 or 90 days with the previous period. Select a bar or a segment
  of the memory type chart to open the matching memories.
- **Read memories and sessions side by side with their lists.** Drag the dividers or use the arrow keys
  to adjust pane widths. Double-click to reset. The memory reader keeps editing controls in reach
  and shows briefing status, sources, dates and links.
- **Find a conversation faster.** Filter Sessions by agent and project, collapse date groups and
  switch between the summary, transcript and saved memories. Search inside a transcript, jump between
  prompts, expand tool steps or copy a resume command for Claude Code or Codex.
- **A sharper desktop layout.** A compact title bar, left navigation rail, tighter corners, clearer
  borders and custom resize grips carry through the app. Antigravity now uses its own logo.
- **Track updates in Settings.** See the current version, release channel, check schedule, download
  progress and installation method. Open release notes or restart when an update is ready.

### Fixed

- Linked skills refresh across agents even when the watched folder is itself a link.
- Activity charts count memories saved by hand and keep local dates aligned across clock changes.
- Settings keeps keyboard focus during saves, supports arrow navigation and announces results to
  screen readers. Long paths wrap and failed backup retention changes can be retried.
- Removed the white edge around Search everything and stray focus frames on status text.

## 0.1.0-beta.2.3 (2026-12-12)

### New

- **Connect Cursor, GitHub Copilot, Gemini CLI, Antigravity and Zed.** Kepler's memory now works
  in five more coding agents, on Windows and on a Mac. Settings → Connected agents lists each agent
  on your PC with Connect, Reconnect or Disconnect, and Connect all connects every one at once.
  Kepler keeps your other servers and comments in their settings files and backs each file up
  first.
- **A guided first run.** Kepler opens with a short welcome over your space, then connects your AI
  apps, turns on summaries and the search model, and tells you where things stand. Nothing on these
  screens shows code, file paths or settings files.
- **Show me around.** A five-stop tour of the space, search, the dock and the status. It is offered
  after setup and can be opened again from Ctrl+K or Settings → About.
- **Get started.** A small checklist ticks itself as you connect an app, start a session, save a
  memory, search and open a planet. Hide it any time; Settings → About brings it back.

- **Share an anonymous daily usage count (opt-in).** A new checkbox in **Settings → Updates**, off
  unless you turn it on. When it is on, the installed app sends, once a day, only its version and
  Windows or Mac to the Kepler website, so active installs can be counted. No ID, nothing about you
  or your memory. Each send is listed under **What leaves this PC**, and a failure is ignored.
- **Memories that disagree are flagged instead of one winning silently.** When two memories say
  different things, for example "this project uses Postgres" and "this project uses SQLite", Claude
  can link them with a new `conflicts_with` link. Search then shows both sides on each result, and
  the briefing at the start of a session lists the pair, with a note to ask you which one is right
  instead of picking one. Choosing a winner (a "replaces" link from the right memory) ends the
  conflict, and so does removing the link or archiving either memory. Nothing is hidden or deleted.
  In the app, the link shows as "Conflicts with" in a memory's links.

### Changed

- **Connecting your agents is one plain list.** Each agent shows what it gains and one button.
  "What does connecting change?" explains it in a few sentences instead of showing the file
  changes.
- **Settings is calmer.** Every page uses the same rows, rare options sit under More options, and
  no page shows file paths.
- **A memory that was replaced no longer shows up in search or the briefing.** When a newer
  memory replaces an older one (a "supersedes" link, for example "SQLite replaces Postgres"), the
  older one is left out of search and of the briefing Claude gets at the start of a session, so
  Claude no longer finds the old fact next to the new one. Nothing is deleted: the old memory keeps
  its history and still opens from the list. A pinned memory is never hidden; it shows which memory
  replaced it. If the newer memory is archived or the link is removed, the old one comes back.
  Claude can still ask for replaced memories when it needs them (`include_superseded`).

## 0.1.0-beta.2.2 (2026-12-11)

### New

- **Kepler on a Mac (experimental).** A first build for Macs with Apple silicon (M1 and later), as
  a `.dmg` and a `.zip`. It keeps its data in `~/Kepler`, connects Claude Code and Claude Desktop as
  on Windows, and says "Terminal" where Windows says "PowerShell". It is not signed by Apple, so
  the first time, open it with right-click, Open (or allow it in System Settings, Privacy &
  Security). It tells you when a new version is out and opens its page, but does not install
  updates itself. It was built and checked automatically, but has not yet been tried on a real Mac.
  Intel Macs and Linux are not supported yet.

### Fixed

- **The new-memory page follows the accessibility rules.** Its text fields and the project page's bars keep a visible focus ring, the tick is no longer drawn in the accent alone, presses and transitions use the motion tokens, and the edges show in Windows' contrast themes.
- **Choosing another sheet from the dock while a new memory has text now asks before discarding it,** then switches. Before, the dock did nothing visible while the new-memory page was open.

## 0.1.0-beta.2.1 (2026-12-11)

A small release.

### Fixed

- **Opening Kepler during an update no longer ends on "Kepler's back end stopped".** The update
  installs silently and takes a minute or two. A Kepler opened during that time could start before
  all of its files were in place, give up, and show the crash screen. It now keeps trying until the
  install is done, and the installer reopening Kepler starts it again. The crash screen's details
  also name the actual error.

### Changed

- The Kepler website now shows a new release within seconds of it being published, instead of
  within the hour. Its download button, version and changelog all follow at once.

## 0.1.0-beta.2 (2026-12-11)

### New

- **A new memory has its own page.** Writing a memory no longer happens in the side panel: it
  opens a wide page with the title and text on the left (Write and Preview), and on the right the
  kind as tiles, the project as chips, Pinned, and links to other memories. Save with the button
  or Ctrl+Enter. Your draft is kept while you write, and closing it with text in it still asks first.
- **Each project has its own page,** with four tabs. **Overview** shows totals, a chart of memories
  added by each agent, and recent activity. **Memories** can be filtered by kind, agent and search.
  **Sessions** is a day-by-day timeline. **Settings** holds the name, look, briefing, pinned
  memories, documents and linked folders.

### Changed

- Many fixes from the beta review: connecting to Claude, first run, the memory tools Claude uses,
  keyboard and screen-reader use, the space, and Settings.
- **Settings → Updates** is its own page, with just one button: **Check for updates**, or
  **Restart to update** once a new version has downloaded.
- The update pop-up now appears as soon as a new version is found ("Kepler X is available.
  Downloading… N%"), and then says "Kepler X is ready. Restart to update". Dismissing it while it
  downloads still lets the "ready" one come up.

### Fixed

- **Moving your data from Loom no longer moves a folder that isn't Kepler's.** Windows ignores
  letter case in folder names, so a project folder called `kepler` in your user folder is the same
  folder as Kepler's data folder, `%USERPROFILE%\Kepler`. In 0.1.0-beta.1, the first start moved
  such a folder aside to `Kepler.pre-migration-<time>` before copying the Loom data in. Nothing was
  deleted, but a project could seem to have disappeared. Now Kepler only moves aside a folder that
  holds nothing but its own files. Otherwise it stops, names the files it found, and asks you to
  move that folder first. Your Loom data is never changed.
  If 0.1.0-beta.1 moved a folder of yours, it is beside your user folder as
  `Kepler.pre-migration-<time>`: move it wherever you like, under any name other than `Kepler`.

## 0.1.0-beta.1 (2026-12-10)

First public release, for Windows 11. The installer is not signed yet.

### New

- One shared, local memory for Claude Code, Claude Desktop and Codex, shown as a solar system.
- In-app updates: Kepler finds new releases on GitHub, downloads them in the background, and
  installs them only when you click **Restart**.
