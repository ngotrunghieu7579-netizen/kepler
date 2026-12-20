# Desktop interface audit against [PR 52](https://github.com/ngotrunghieu7579-netizen/kepler/pull/52)

Baseline taken before implementation on 19 December. The renderer at localhost:5299 runs the unfinished feat/redesign-shell checkout on e9fb8bb. The reference is the published HTML and screenshots at ee5ab56. The separate local prototype contains later edits. Keep working project icons, agent marks and resizing from the existing port. The prototype's presentation toolbar, sample numbers, proposed actions and fake window controls do not belong in the app.

## Remnants found before implementation

| Area | Current port | Reference and action |
| --- | --- | --- |
| Window | Black title bar with planet logo, large centered search box and agent warning next to brand. No path. | Compact navigation with back and breadcrumb. Put identity, search and job status in the sidebar. The later request removes the name and logo entirely from the chrome. |
| Navigation | Handoffs is global. Library duplicates project content. Personal space is buried. New memory dominates the footer. | All projects, Skills, project shortcuts, You & General and Settings. Keep full library and archive tools reachable as secondary actions. |
| Home | Four large totals. Needs you handles conflicts and drafts only. No new handoff. Cards repeat descriptions. | Compact activity summary, attention rows, new handoff, recent work on cards and session summaries. |
| New project and management | Plus opens an unrelated Active/Archived table with a spinning star, orbit swatches and About me galaxy. | Focused form with the same project icon as the rest of the app. Keep archive and restore. |
| Project header | Duplicate Projects sheet title, close X and back button. Open documents dominates. | Project identity, linked paths, agents and handoff action. Project settings available separately. |
| Overview | KPI strip, bar and donut charts and agent table. | Recent sessions with output, knowledge, activity, open work and documents alongside. |
| Project tabs | Overview, Memories, Sessions, Settings. | Overview, Sessions, Knowledge, Handoffs, Code, Skills, Docs. Keep keyboard access. |
| Knowledge and reader | Statistics tiles and a flat list. Old stellar marks in filters, linked facts and editor. | Group by topic where known. Filter facts, show provenance, retain history, comparison, editing and links. |
| Sessions | Three panes with an extra project rail and animated stars. Summary and memory tabs split related results. | Session feed and direct session reading with real summary, context, outputs and optional transcript. Preserve cross-project search, archive and filing. |
| Project settings | Orbit colour, planets and dust, Surface selector exposing the icon key, archive copy referencing Space. | Use the shared icon picker. Keep briefing, pins, folders and archive controls. |
| Documents | Separate Projects sheet, redundant heading and different navigation. | Project Docs destination with working tree, editor, history and recycle controls. |
| Handoffs | Global status and project rails beside a narrow list and reader. Even the empty state is duplicated. | Group work within the selected scope, then open one full detail page. |
| Handoff detail | Seven tabs including Changes, Attachments and Skills. No continuous lifecycle, action area or side summary. | Four lifecycle stages, next action, Overview, Tasks, Code, Context and History. Group resources under Context and retain confirmations. |
| New handoff | Editor squeezed beside two unrelated columns. No live prompt or length preview. | Full composer and side preview with task and fact selection. |
| Skills | Agent filters sit below a long category list. Search is in the sidebar. Dense inspector defaults to raw file. | Search and filter across the top, categories, rows and structured details with usage, installs and versions. |
| General | About me is a synthetic star at the bottom of the legacy table. | Personal facts, unfiled sessions, general handoffs and Desktop instructions in one place. |
| Settings | Graphics quality and contrast open first. Old index, island borders and a ringed planet on Updates. | Agents first, remove graphics from index and search, flatten groups, keep real controls and licence information. |
| Palette, pickers, status | Search grows out of the old title bar, swatches and galaxy icons disagree with the sidebar. | Independent search dialog, consistent project marks, job popover anchored near footer. |
| Setup and tour | Legacy scene-specific steps and rail targets remain in source. | Projects-first guidance and working targets, preserving opt-in steps. |
| Shared styling | Mixed black surfaces, square inset panes, selected rings, inconsistent page margins, headings and active tabs. | Geist and Geist Mono, dark surfaces, thin dividers, compact controls, underlined tabs and semantic status colours. |

## Evidence and limits

Inspected the running sample home, icon picker, new project, project tabs, documents, handoffs and composer, Skills, Sessions, Memories, new memory, search and job status. Opened all fifteen Settings sections, including Graphics, Summaries, Background work, Search model, Conflict detection, Connected agents, Handoff permissions, Desktop instructions, Ignored folders, Import, Data folder, Backup, Network, Updates and About. The sample store initially contained no handoffs. Detail, first-run, tour and conditional controls also required source review. No real agent connection, history import, recovery action or installation was needed.

A description inside a stored memory may refer to the galaxy. User content must remain unchanged. Only display data available from the app. Transcript pushes, issues and tags, direct replies to agents and automatic filing suggestions are proposals in PR 52.

## Result after the port

The running desktop renderer now uses the projects-first layout. The sidebar starts with Search. It has no More entry or product branding. Ctrl K opens Manage projects, All memories and All sessions. Ctrl N still creates a memory. Project names, technical connection identifiers and paths retain their stored values. The browser sandbox uses Desktop app as its example project.

The requested picker replaces the ten orbit swatches with Red, Orange, Yellow, Green, Teal, Blue, Purple, Pink and No colour. The last option has a crossed circle and gives icons a neutral grey. Stored values are unchanged. Both legacy blues display the same blue. No project migration is needed.

The desktop app loads topics, session commits, pull requests and skill usage from local records. Home and project summaries read beyond the first handoff page when necessary. Session details can display the recorded briefing. Docs, archived content, bulk management and handoff permissions retain the app's existing controls. Project settings sit behind the gear. Handoffs show their parent, lifecycle, actions and progress, with attachments and skills under Context. The composer previews its actual note and selected work. The final clipboard prompt still uses the existing retrieval and claim procedure.

The published prototype includes sample-only data and actions. Direct replies to an agent, inferred filing, and extraction of pushes, tags and issues are outside this implementation. GitHub data appears only where available. There is no simulated agent response, repository status, or permission change.

The browser pass used 1400 × 880 and 900 × 620 layouts. The Electron project test exercises all seven destinations, session return, draft creation and return, knowledge filtering and reading, the exact swatch values and project icon persistence. Separate Electron tests cover documents, handoff ownership and attachments, skill history and session skill details. The old scene code is still present but does not mount.
