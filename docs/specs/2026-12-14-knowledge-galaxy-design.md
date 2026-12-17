# Kepler’s knowledge galaxy

> This describes the previous galaxy. For the current navigation, follow the [living universe design](2026-12-17-living-universe-design.md) and [Phase 1 plan](../plans/2026-12-17-living-universe-phase-1.md). They supersede the single continuous view, reader flight and Space panel for new work. Topic ownership and safeguards still apply.

Agreed on 2026-12-14. This design replaces the single solar system in the desktop space.

## What the map means

The galaxy is the knowledge graph. Related projects form clusters. Each project is a star, each semantic topic a planet, and each assigned memory a moon. Project stars orbit a luminous central dust cloud. This cloud represents personal memories under **About me**. It opens into the same topic and memory controls as a project. Memory kind remains a filter and a field. A topic can contain decisions, preferences and facts together. Sessions and documents remain accessible through the app.

Keep the reference composition of one connected galaxy. View a thin disc through an inclined perspective camera, with stable stellar neighbourhoods and a slow collective turn. Stars sit at slightly different heights. Each topic has a separate, non-crossing inclined ellipse around its star. Inner planets complete a revolution sooner. Each planet carries a compact group of orbiting moons with clearance from adjacent paths. Moon inclinations are relative to the planet’s orbital plane. Stars, planets and moons spin independently. Keep the paths implicit. A star stays larger than its planets in world space.

Use placement, local lighting and colour to communicate ownership. Reserve soft streams of grains for explicit relationships. A shared stream between projects summarizes linked memories. Resolve topic relationships in context and the exact endpoints of an individual link on inspection. Never connect bodies just because they pass near one another. Keep the dark field softly lit around stars, with little haze. A sparse layer of distant dust fills the background. Use blue-white, ivory and pale copper starlight with muted mineral and ice tones for the planets.

Show project names at galaxy scale, topic names after focusing a star, and individual titles on inspection. Pan, zoom and focus without losing the path back. The List, keyboard navigation, search and reader remain available. Reduced motion cuts directly between views. An arrival may briefly light up its branch. Never rearrange the whole map just because one memory arrived.

## Surface and light

Agreed direction on 2026-12-14. Keep stars and planets quiet at overview scale. Reveal fine detail only when the user zooms close. Use a smooth transition based on the projected size of each body. A project view can therefore show a detailed planet alongside simpler moons. Keep labels upright and readable at every scale.

| Layer | From a distance | Up close |
| --- | --- | --- |
| Star | Small soft core, short halo and a pool of local light | Rotating photosphere, granulation, darker spots and an irregular corona |
| Planet | A softly shaded sphere lit by its project | A rotating rocky, banded or icy surface and a thin illuminated limb |
| Moon | Resolve a family into individual bodies only when there is room | Rotating cratered stone with relief and a shaded night side |
| Dust | Narrow streams and diffuse specks from actual links | Grains thin out to keep the surface readable. Highlight only the requested relationship. |

Review settings, subject to tuning: increase detail across 32–115 CSS pixels of projected radius for stars, 16–78 for planets and 8–44 for moons. Use stable, distinct inclinations and spin periods for each body. The project star sets the light direction even as the surface moves. These are illustrative timescales. Keep all bodies still under reduced motion. Stop drawing when no rotating detail or camera movement can be seen.

Agreed on 2026-12-14. Keep a fixed camera elevation of **20°** at every scale. Use **160% depth** and **2× simulation speed** by default. Horizontal dragging rotates the camera around the active centre. Vertical dragging leaves the angle unchanged. Scroll and pinch to zoom. Click a body to follow it during an eased glide. Hover or keyboard-focus a body and press **F** to frame it. **Esc** steps back. A moon comes to rest beside the memory reader. Changing simulation speed leaves camera timing unchanged.

Depth controls the thickness of the disc independently of the fixed viewing angle. At overview scale the pivot is the personal memory cloud. Zoom moves this centre progressively toward the area under the pointer. Faster input has bounded acceleration. Nearby stars, then planets, then individual moons receive a gentle pull as they become distinguishable. Keep exact hits and deliberate slow movements precise.

## Growth

An ungrouped memory is an asteroid in its project's belt. When related memories form a topic, keep the same memories, IDs and history, and give the planet a free lane. Its memories become moons. More memories add moons and increase planet size, with a cap. More distinct topics extend the system. New projects expand the galaxy. Relationships between projects create bridges and clusters. Show similarity separately from explicit links and do not invent permanent links from proximity.

Initial tuning for review, measured in distinct active memories, excluding session summaries:

| Body | Tiers |
| --- | --- |
| Topic | 1–2 ungrouped by default, 3–5 small, 6–15 established, 16–40 large, 41–100 major. Above 100 consider a split only for distinct subtopics. |
| Project | 0–10 protostar, 11–50 young, 51–200 established, 201–500 developed, 501–2,000 giant, above 2,000 supergiant. |

Use logarithmic scaling within visual bounds. Project identity sets colour, accumulated knowledge sets size and surface complexity, and recent activity adds brightness. Quiet projects keep their size, colour and position. At high density show aggregates until zoomed in. The galaxy has no level gates.

## Shared control

Agents file new memories into existing topics under one back-end rule ([topic governance](../app/core%20functionalities.md#topics)): by a topic's name or old name, or by clear meaning, otherwise the memory stays in the belt. Naming topics is the user's call; agents may create or rename them only when the user turns that on in Settings. Every organization action is available to the user. Both use the same underlying operations and see the same resulting structure. Creating, naming, renaming, assigning, moving, ungrouping, merging, splitting, linking and correcting groupings must be possible without an agent. The user can organize a single memory before a threshold is reached.

Retain stable topic IDs, attribution and reversible changes. Respect manual placement and names on subsequent passes. Keep established branches below a threshold rather than oscillating as memories are archived or restored. Merging topics never merges the memory records themselves. If the local model is missing, keep existing topics and manual controls usable.

## Implementation

- Hold the personal cloud at the centre when turning the overview. At closer scales rotate about the active star, planet or moon, including the weighted focus of scroll zoom. Dragging changes only the azimuth. Zoom moves the pivot. The reader pauses the simulation after the glide. Escape unwinds the view one step at a time.
- Draw streams only from explicit links between two active memories. Aggregate across projects or topics until a link is inspected. Session summaries stay in their own list.
- Migration 0009 stores topics, project-local orbit slots, attribution and one membership per memory. No existing memory is assigned on migration. A project change releases its memory to the new belt. Archiving hides a memory and restoring it in the same project restores the assignment.
- Use `memory_save` with an optional `topic` name, `topic_list` to see the project or personal cloud and `topic_edit` to create, split, rename, move, merge or undo. Both the desktop and agents call the same operations. Undo is guarded against conflicting edits and is limited to the caller's tokens among the last 20 edits per project. The desktop keeps its tokens during the session.
- The belt's **Find similar** and `topic_list` with `suggest` use the most recent 256 loose memories with local search vectors. A suggestion needs three or more members with pairwise cosine similarity of at least 0.65. This is a starting point for review. Selecting a suggestion leaves the database unchanged until someone files it. The editor can assign any number of memories manually. A user can create a planet immediately; a memory save by an agent never does.
- The illustrated growth tiers above are design targets. The current view bounds logarithmic sizes and hides distant moons as they become hard to distinguish. It does not infer a link from proximity, automatically rename topics or sweep existing memory stores.

## Verification

Run the galaxy and topic tests in the desktop and backend packages. After building, the desktop space end-to-end tests exercise camera rotation, organization, reload, search, archive and WebGL recovery in a sandbox. The development bridge in `apps/desktop/scripts/dev-bridge.mjs` opens a separate sample database.

## Memories sidebar and Space panel

**Agreed.** The Memories sidebar uses the animated project stars and personal cloud from Projects. The Space panel uses graphics and counts to reduce repeated text.

**Builder.** The focused project’s star or cloud heads the panel. Topics and All memories show totals. Each topic has a planet with up to three moon marks and an exact memory count. The asteroid belt has its own ring. Pinned memories start expanded. Sessions and linked memories open on request at project level. Within a topic, links start expanded. Each source title appears once above its linked destinations. A destination icon identifies its topic or project, with its name available on hover and in the accessible label. Undo appears after an edit.
