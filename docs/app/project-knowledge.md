# Project knowledge

Open a project from **All projects** or the sidebar. The overview brings together the project description, recent sessions, open work, a short knowledge digest and documents. The Knowledge tab opens the full section tree. **You & General** uses the same reader for personal knowledge. Ctrl+K still searches across projects.

## Start a workspace

New projects start blank unless you choose a blueprint. **Developer starter** is an editable collection of software topics. **From your agent** prepares a prompt with the project name, description and optional repository path. Copy it into an agent that can read the repository, paste the reply back into Memento and choose **Check proposal**. Review the tree before creating the project. Copying a prompt does not give an agent access to the repository or link the folder to the project. The agent you choose may send context to its provider.

Names are unique across the project so older topic hints remain usable. A blueprint can have 100 sections, 30 siblings at one level and five levels of nesting. These are creation limits. You can grow and reorganize the tree after creation, up to five levels deep.

Choose a section, then **More** (the three dots) to rename, move, merge, remove or add subsections. A merge moves children and keeps aliases. Removing a nested section moves its contents up one level. Removing a top-level section leaves its direct memories unfiled, drops their secondary listings and promotes its subsections. Undo is available while the organization still matches the result of your edit. It never restores or rewrites memory text.

## Read a section

Each section opens as one page, read from top to bottom. A parent includes its subsections. Each memory counts once, even if a secondary listing also matches.

- **The opening** is one current statement, followed by the rest grouped by implementation, decisions, constraints, limitations and open questions. **More statements** pages through the others.
- **Numbers after a sentence** are its sources. Point at one, or move to it with Tab, to preview the memory. **Open memory** in the preview leads to its editing, history and evidence. In the timeline, an earlier wording previews what the memory said then.
- **Which one holds?** appears when two memories disagree. Neither is used on the page until you choose **Compare and decide**.
- **Across sources** compares passages about the same subject.
- **How it got here** is a dated timeline of replaced approaches, changed answers and events. It shows the newest twelve, oldest first. **Show earlier changes** adds the rest, up to 200. A date is the day the memory was saved, or the day its session ended if it was imported later.
- **Possibly out of date** lists memories, documents and handoffs that rely on something that changed. **Check** shows the item beside the change. **Still true** clears it. Memento asks again only when what either side says changes. Pinning does not count. Review has the same two buttons. An item without **Still true** has to be updated at its source, for example a handoff that cites a changed memory.
- **Related sections** links to sections that share relationships or evidence.
- **All memories** at the end lists the newest 20 sources. **Open list** has them all. Enter a subject or phrase there to focus the page on matching records, including unfiled records when reading the whole project.

## Maintain a section

The amber line under the title says what needs a decision and opens Review. **More** has the rest. Press Esc or the back arrow to return to the page.

- **Review** shows disputed or potentially affected information. It also suggests recurring subjects. Review the name, parent and candidates before accepting. A proposal excludes strong matches to another existing section, following agent placement rules. Overlapping records start unchecked. For groups larger than 20, choose records explicitly. Search or page through all matches. A proposal alone makes no changes. Changing the hierarchy or editing a proposed memory while its dialog is open can invalidate an edit. Choose **Refresh changes** to reload the current sections without losing your draft name. Check the selection again before saving. Changed or unavailable candidates are deselected.
- **All memories** searches individual memories in this section. Double-click or press Enter to open one. Use the record views control for kinds, pinned memories and the archive. Large lists show 200 records at a time. Page Up and Page Down switch pages. Bulk selection applies to the visible page and clears when you turn the page. Session summaries remain available through All memories at the project root and through Sessions. They do not appear as independent claims in the digest.
- **Connections** shows relationships, shared evidence and navigation to related sections. Suggestions explain which evidence or wording two memories share. Open **Review link**, check both sources, choose the direction and relationship, then confirm. The app checks both versions before saving. Filing memories can offer a shortcut to review just their links. Open a source to inspect its complete trace, including files, commits, pull requests and URLs.
- **History** separates superseded approaches from edits to the underlying sources. An evolution can show the previous wording and the reason for the change. Open a source to inspect or restore individual versions.

**New memory** in a section preselects that section. Automatic placement keeps the existing topic hint and local embedding rules. **More** also lets you file existing memories, unfile them or list one in up to three secondary sections. Secondary listings point to the original.

## How the projection works

The host and MCP read the same SQLite snapshot. Migration 23 adds a nullable parent to existing topics. Old topics become roots. Membership, aliases, secondary references, links, version history, sessions, handoffs and document files stay in place. There is no generated document to overwrite. Cross-process writes refresh the visible digest through the change log. Inactive sections are computed when requested.

The initial summary is extractive. It ranks local source statements using pins, explicit evidence, repetition, type and position, and favors coverage of different sections. It keeps adjacent qualifications and short supporting explanations together. It considers the entire memory body. Each page shows up to five statements per facet, or eight with a subject selected, and up to five citations per statement. Short subject summaries combine passages from up to three distinct sources. Each passage keeps its own citation. The selection uses repeated title phrases, technical terms, evidence and decisions. A shared subject alone does not establish agreement. Facet and recurring-term heuristics work best with concise English records. Open All memories for the full text or for details omitted from the digest. No external summarizer runs to assemble these views.

An active replacement, even for a pinned record, moves the earlier claim out of current understanding. Archiving the replacement or removing the link re-evaluates that decision. A live conflict withholds both sides. A suggestion from the [AI check](conflicting-memories.md) changes no page until you confirm it. Migration 24 schedules a check of existing project and personal records for incompatible working folder instructions. This runs once after all schema updates in the same transaction. A local text rule also checks new and updated memories, even when AI checks are off. Choose **Compare and decide** in Review to see both records. Your decision applies to those revisions and stays when AI checks are turned on or off. This rule never changes a folder link. No rule chooses a winner or expires a memory based on age.

An evolution past a dependency's recorded version can affect its dependents and their dependents. Supporting document revisions, changed memory or skill references and changed handoff revisions can also prompt a check. Review the source, then update the decision or choose **Still true**. Still true records the link again at the current versions. For a text match, migration 25 adds a table that remembers which match you cleared and at which versions. Agents cannot clear a text match. An agent can record a dependency again with `memory_link`, which also clears its warning. Handoffs that still cite a changed memory are flagged separately. File and repository inspections remain in the individual reference trace. Similarity and shared evidence never write a link.

The additional scan for old technology names checks a bounded set of recent evolutions and replacements against indexed memories, documents and open handoffs. Direct evidence comes first. The scan alternates between the most recent 32 evolutions and 32 replacements and gives each change a turn before checking additional terms, up to 128 checks. Matches are grouped by previous source version. Review reports skipped changes, terms or results over eight per resource type and term. A mention may be intentional, for example in migration notes. This scan can miss indirect references or ordinary words. It never edits files or invalidates a claim on its own.

## Connected agents

The existing MCP server name and commands remain compatible. Restart an already connected client after updating its server binary to pick up the new tools.

| Goal | Tool |
|---|---|
| Read a project or personal knowledge | `knowledge_get` with optional `project`, `section`, `limit` and `offset`. Omit the project for personal knowledge. Use a section ID or `unfiled`. Use `subject` to focus the digest, `statementOffset` to page each facet and `briefOffset` to page across subjects. Page lists and proposal sources with `offset` and `limit`. Check `scan.partial` before interpreting an empty review. |
| Search strictly within the selected project or personal scope | `memory_search` with `section` set to `all`, `unfiled` or a section ID. Omitting `section` keeps the existing search behavior. |
| Check the evidence | `memory_get`, `memory_trace`, `memory_history` and the relevant document, session or handoff tool. Handoff access follows the connection's grants. |
| Confirm a suggested link | After the user chooses the relationship, call `memory_link` with `from`, `to`, `kind` and `expected` containing `projectId` and the two version numbers as `from` and `to`. |
| Update the source | `memory_save` with an exact `section_id` or an optional `topic` name hint. Use `memory_update` with the expected timestamp and record `change: "evolution"` with a reason when the answer changed. |
| Create a project | `project_create` with optional `blueprint` containing an array of objects with `name` and optional `children`. The project and its sections are written atomically. |
| Organize the tree | `topic_list` and `topic_edit`. Pass `parentId` for `new` or `reparent`, or null for a root. Pass the `structure` token as `expectedStructure` and relevant ID/version pairs as `expectedVersions` to guard an edit. Undo uses the returned `undoId`. |

**Settings → Agents → Let agents manage topics** controls structural edits and nonempty blueprints. The preference reuses the existing topic naming setting. Agents can still file memories under existing sections when it is off. Creating a section in an existing project as an agent requires starting memory IDs and passes through topic governance. The app allows users to start an empty section. A conflict resolution still requires the user's decision.
