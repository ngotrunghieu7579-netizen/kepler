# Kepler’s living universe

**Design direction, 17 December 2026. Phase 1 implemented on the living-universe branch.** The user set the six phases and confirmed that one planet represents one topic. The implementation choices below are recommendations. The [Phase 1 plan](../plans/2026-12-17-living-universe-phase-1.md) defines the first deliverable. The [December galaxy](2026-12-14-knowledge-galaxy-design.md) remains the record of shipped behaviour. Where they differ, use this document for new spatial work. Retain the [interface conventions](2026-12-14-interface-design.md), [secondary topic rules](2026-12-15-topic-secondary-references-design.md) and existing data safeguards.

## Phase 1 implementation

The renderer keeps one canvas for the galaxy and local system. Entering a topic suspends the 3D layer and displays an accessible DOM and SVG map in the same space. The central topic uses the existing WorldMark. Branches show membership, while Links names actual related records. The current exterior layout still uses topic slots. Identity evolution, new formations and historical exploration remain later work.

The reducer retains the existing project focus names for compatibility and adds a topic ID. The List request carries its return sheet. React Activity preserves a covered project page. The stored route and two local camera records contain IDs, zoom and yaw. Exact moving pivots and temporary inspection are session-only. The system draws at most 60 loose bodies and keeps the full set in Find in system. Topic pages show 18 entries at a time. The [plan](../plans/2026-12-17-living-universe-phase-1.md) records verification and remaining limits.

## What the user should be able to do

Find a project, recognize what knowledge lives there, follow an actual connection and read the exact memory. Return to the same place without retracing a flight. A person who never uses a wheel, never hovers and has animations disabled must be able to do this too.

**Knowledge determines what exists.** A new project can be empty. It has a name and a way to add a first memory. It acquires no invented satellites. Saving an ungrouped decision makes that decision reachable immediately. Filing it creates or joins a topic by the existing rules. A second listing adds a way in. A link can connect two previously separate projects. Each step has a visible cause the user can inspect. Borrow this growth principle from Mindcorpus and keep Kepler’s own visual language.

| Place | Question | Visible structure and action |
| --- | --- | --- |
| Galaxy | Where have I been working, and which projects connect? | One star per active project plus the About me cloud. Project names, distinct memory totals and aggregates of actual links. Enter a star or cloud. |
| Solar system | What does this project contain? | A local field of named topic planets, counts and loose memories. Enter a topic or open a loose memory directly. A dense group can expand in place. |
| Planet | What makes up this topic? | Change to a local view of the individual memories. Show legible titles, kind, pins, dependency changes and explicit relationships on inspection. Clearly distinguish secondary entries and show their homes. Open a memory. |
| List (sheet heading Memories) | What exactly was recorded, and can I change it? | Select the same ID in the existing List. Full text, edit, history, references and destructive actions live here. Closing returns to the spatial origin. This is a sheet, never a fourth camera depth. |

A user's path might be **Galaxy → Kepler → Rendering → Quality tiers → Memories**. In Rendering, “Quality tiers” can point to “Reduced motion is respected” in Accessibility. Show the other topic by name. Opening the destination in Memories and returning must still land in Rendering. Listing “Quality tiers” under a second topic changes neither its home nor its contribution to counts.

## Public main before Phase 1

Inspected at `bba50d57f75dd89f0aeb0cf13dc63c67b014d812`. These are source observations, not measured frame rates. Paths under the renderer start at `apps/desktop/src/renderer/src/`. Follow imports from `App.tsx` before using older files with similar names.

| Area | Evidence and consequence |
| --- | --- |
| Host snapshot | `packages/backend/src/ops-app-only/space.ts` reads one transaction. `SpaceScene.planets` are projects, `sun` is personal, `moons` are active non-summary memories. Older orbit coordinates, tiers and arcs remain in the payload. The current renderer reconstructs placement. Retain wire compatibility. |
| Relationships | `galaxyData` includes topics, home memberships, secondary refs and distinct unordered active memory pairs. It drops direction, kind and repeated edges. `arcs` has a three-link threshold and omits personal endpoints. Derive visible counts from pairs. Use detail reads to name a relationship or its direction. |
| Live data | `data/queries.ts` invalidates `spaceScene` on relevant changes. `space/galaxy/dynamics.ts` builds stars and assigns members, then `layout` populates mutable bodies, lanes, satellites and streams for the whole graph. `advance` moves them. Rebuilding every body and projecting every target on every level works against scale. |
| Rendering | `App → Shell → SpaceCanvas → Atlas → Layer` uses React Three Fiber with a demand-driven Canvas. Layer advances time, solves the camera, projects and culls bodies, places DOM targets and rings, and chooses detailed meshes. `Field` batches particles and draws filaments. `Globe` combines shared WebP maps and shaders. `Runtime` watches context loss and quality. Reuse these capabilities selectively. |
| Navigation | `state/app-state.ts` calls overview “system”, a project “planet” and personal “sun”. `SpaceCanvas` separately owns topic, belt, comparison and undo. `Atlas` owns inspection, ephemeral bookmarks and a capture-phase Escape listener. `refocus.ts` can move focus on reader open. These independent paths can disagree after a sheet, remount or deletion. |
| Screen space | `MapPanel` is an organizer with suggestions, session entries, related pairs and undo. `Shell` also mounts a global `ReadingPanel`. Atlas measures it, `cameraGoal` assumes room for a project pane even with zero reader width, and List has its own abbreviated reader. Hiding a div would leave a displaced camera, broken selection and lost controls. |

### Recent changes to preserve

- The knowledge galaxy (#25, then `0918ca4`) already introduced project stars, topic planets, a personal cloud, project navigation and link-aware placement. The older project-as-planet model and `PlanetList.tsx` are misleading starting points.
- Topic governance (#33) and secondary topics (#35) keep one home and up to three additional same-owner listings. User choices and controlled topic creation take precedence over inferred similarity. Contradiction review (#34) remains an explicit decision. Handoffs (#36) remain a separate destination.
- Enhanced memory (#42) added provenance, reference history, session evidence, the richer reader and dependency markers. See `packages/backend/src/types.ts` (`MemoryTrace`), `ops/trace.ts` under that source root and `panel/Connections.tsx`. A revision can change wording while an evolution changes the answer. Preserve this distinction and the hollow ring plus accessible words for a changed dependency.
- Session skills are evidence from recorded sessions. A session can lack attribution, skill ID or known version. A commit recorded during a session is distinct from a reference cited by a memory. Do not infer use from an installed skill, timestamps, text resemblance or shared project. Missing evidence stays unknown.

## Architecture for all six phases

Use one local store and one semantic route. Convert a successful snapshot to an immutable index keyed by stable IDs. Derive one active scene from that index and the route. Each scene owns its composition, dimensions, allowed targets, framing, label policy and empty state. A common host owns the GPU context, input normalization, motion preference, quality, asset lifetime and failure recovery. Scene geometry, frame time and screen coordinates never become memory records.

Keep **route**, **temporary inspection**, **camera framing** and **List selection** separate. The route chooses the environment. Inspection explains an item or a pair. Camera controls operate within the current environment. List gets an explicit memory ID. Only a deliberate Enter, Back, Home or direct navigation command changes spatial level. A changing zoom value, late network result or background save cannot initiate travel.

Retain the dark field, restrained materials, recognizable project identities, existing tokens, readable upright DOM type and clear keyboard focus. Let labels displace ornamental detail. At rest show the path and the names needed for the next choice. On focus or hover reveal the evidence next to the object. On a crowded view group and disclose the remainder with exact counts and a keyboard path to every member. Avoid a permanent inspector, floating dashboard or wall of text. Use shared ProjectSystem icons for project pickers with the original project order and the personal cloud for About me. Preserve texture credits.

### What changes the picture

| Input | Meaningful visual use | Guardrail |
| --- | --- | --- |
| Stable typed ID | Seed a persistent silhouette, axis and material family | Keep names, timestamps, project order and orbit slots out of the seed. Current `Globe` uses slot and star index for surface choice. Decouple that in Phase 3. |
| Distinct active home members and kind mix | Bounded extent and material proportions | Secondary listings, summaries and archived entries add no mass. Keep empty named topics recognizable. |
| Explicit pairs | A visible stream, local grouping or boundary destination | Each pair counts once per aggregate. Proximity and optional similarity convey no asserted link. |
| Evolutions, references and sessions | Later, explainable strata and landmarks with a path to the evidence | Keep wording edits separate. A missing trace cannot be counted as zero. |
| Activity | A bounded temporary change in emphasis | Quiet knowledge retains identity and position. Freeze input time in tests. No continuous rearrangement. |

Phase 1 needs only existing snapshot fields and existing user-initiated detail reads. `SceneMoon` exposes creation time, not per-memory last activity or history. Project activity can include summary changes. For later evolution, first measure missing aggregates and their cost. If necessary add a versioned, batched, read-only projection of local facts with explicit availability. Never request every memory’s trace on a frame, on hover or on project entry. Opening a full reader can invoke the existing GitHub reference refresh under user settings. Spatial browsing must never trigger that refresh.

## Delivery sequence

1. **Spatial architecture.** Prove the three independent environments, reversible navigation, constrained framing, restoration, List targeting and organizer parity. Reuse existing art. See the [execution plan](../plans/2026-12-17-living-universe-phase-1.md).
2. **Solar system.** Replace the temporary system arrangement only. Explore stable local neighborhoods from topic membership and cross-topic pairs, with a clear loose-memory area. Use depth and occlusion sparingly. Compare sparse, disconnected and densely linked projects. A new peripheral item must leave unrelated groups recognizable. Prefer bounded deterministic placement over a constantly running force simulation.
3. **Procedural evolution.** Derive a versioned identity from topic ID and separate it from mutable traits. Test reorder, rename, unrelated edits, split, merge and restore. Preserve surviving IDs, assign new seeds to new IDs and show a small local change when a relevant fact changes. Require an explanation for every prominent trait.
4. **Planet exploration.** Build on the local memory view. Explore a section through the topic where selecting a member unfolds its chronology, references and attributed sessions in place. Reveal session skills only with evidence. Test the path from an evolution to a source and back with partial and missing data. Keep full text in Memories.
5. **Visualization spectrum.** Interpolate positions and emphasis for the same visible IDs toward a readable analytical layout. Keep the route, selected item, filters, focus and explicit edges. Provide keyboard endpoints and reduced-motion changes. Do not build a second graph or interpolate unrelated camera worlds.
6. **Refinement.** Profile CPU projection, DOM count, draw calls, texture memory, input latency, cold entry, repeat travel and context recovery. Tune measured bottlenecks. Check keyboard, contrast, reduced motion and smaller windows at each phase, then repeat across the full spectrum.

Advance when the current phase’s user paths work with real data shapes in a sandbox. No release, migration, new provider, embedding model, physics engine or new renderer is required for Phase 1. Defer art choices and performance targets that depend on measurements until their phase.
