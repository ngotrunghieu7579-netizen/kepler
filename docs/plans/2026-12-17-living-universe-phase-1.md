# Phase 1 implementation plan — spatial architecture

**17 December 2026.** Implemented on the living-universe branch. The checklist below describes the full acceptance target. See the implementation record for verification limits.

Give Space three independent environments in one existing React Three Fiber canvas. Enter a project or About me, enter a topic, then open a memory in List and return without losing position. Retire both right-hand surfaces from Space while retaining all organization and reading capabilities.

## Scope and conventions

Baseline is public Kepler main `bba50d5` including enhanced memory (#42). Compare subsequent changes before applying line references. Renderer paths below are relative to `apps/desktop/src/renderer/src/`, tests to `apps/desktop/test/`. New filenames are proposed. Use TypeScript, the current React reducer and TanStack Query, CSS tokens, native buttons, the shared project icons and existing local host calls. Keep Three.js imports behind the lazy Space boundary. No new package, schema, MCP change, data migration, version change or remote service.

**User decisions.** Each planet is one topic. Individual memories live inside it. Loose memories remain directly reachable from the system. Navigation is semantic. Space has no right-hand information panel. Full memories open in List with the correct item selected. Keep persistent navigation state.

**Engineering choices.** Ship three independently composed views, one mounted at a time. Reuse art and a shared renderer. Keep organizer tools in a List subpage. Persist only the validated spatial path and bounded view preferences locally across restarts. These choices can be revised without changing stored knowledge.

**Overrides of the December 14 design.** Retire a continuous flight through the entire model, reader-driven camera movement and reserved right width. Keep horizontal rotation where useful, existing pitch as a starting value, local zoom, explicit links, motion controls and topic governance. Preserve the rail, List fallback, projects, sessions, skills, handoffs, conflict review, onboarding and recovery. No new formation algorithm, evolving materials, historical anatomy, map interpolation or broad renderer rewrite in this phase.

## Execution order

Build in independently testable slices. Keep the current user path available until its replacement works. Add tests with each slice. Switch the default only when both the new destinations and the new scene host are wired.

### 1. Index the snapshot by meaning

**Depends on** nothing. Add `space/knowledge.ts` with pure selectors and `test/knowledge.test.ts`. Start from `space/galaxy/dynamics.ts:116–164` and `packages/backend/src/ops-app-only/space.ts:74–95,139–141,277–301`.

- Take a single `SpaceScene`. Index owner, topics by owner, memory by ID, home by memory, primary members, loose members, secondary entries and explicit adjacency. Use tagged IDs or separate maps. A null project ID is About me. No owner on a galaxy route means overview. Never confuse the two.
- The host's `planets` are projects and `moons` are active memories. Preserve original project order for `projectStarIndex`, existing created-time/ID tie breaking for members and persisted topic slots. No valid home in the same owner means loose. Ignore dangling or cross-owner memberships and invalid secondary refs. Missing optional `galaxy` means no known topics or links. Keep empty named topics.
- Index each unique unordered active memory pair once. Derive counts across projects and topics and a lookup for destinations outside the current view. Omit self-edges. Do not count secondary entries again, infer direction or use the thresholded project arcs. Queries and mutations stay outside geometry. Memoize by snapshot, never by the animation clock.
- Test personal, empty, missing, reordered, loose, secondary, same-topic and cross-project fixtures, malformed refs and a changed dependency. Freeze the fixture to catch mutation. No renderer imports in the index.

### 2. Make one reducer authoritative

**Depends on** 1. Add `state/space-route.ts` and extend `state/app-state.ts:8–26,205–216,266–299,333–455,502–544`. Test with `test/app-state.test.ts` and a route table. Use a union that cannot represent a planet without an owner.

```ts
type Owner = string | null // project ID or About me
type SpaceRoute =
  | { level: "galaxy" }
  | { level: "system"; owner: Owner }
  | { level: "planet"; owner: Owner; topicId: string }
```

Derive the path from the leaf. Keep one optional inspection (body or pair), return-focus ID, a monotonically increasing navigation sequence and a separate List request. Retire parallel state in `space/SpaceCanvas.tsx:41–107` and `space/galaxy/Atlas.tsx:112–196` at cutover. Adapt legacy `focusProject`, `focusSun`, `focusedProjectId`, project stepping and search callers at the boundary. Do not maintain a second mutable route in legacy `focus` or `nav.to`.

| Event | Result |
| --- | --- |
| Activate star or cloud | Enter that system. A direct project command chooses its system from any valid origin. |
| Activate topic | Validate owner and enter the topic. A loose group expands locally, never creates a topic. |
| Activate a memory, including a secondary entry or external endpoint | Open that ID in List. Preserve source route and focus. No camera movement under the sheet. |
| Hover, focus or F | Explain or frame an existing target within bounds. A pair inspection names both endpoints even across scenes. Never travel on hover. |
| Back or Escape in Space | Dismiss transient inspection or expanded group first, then planet → system → galaxy. At galaxy clear residual search lighting. One action per press. |
| Rail Space or Home | Rail from a sheet returns to the saved scene. Rail while already in Space or Home in Space explicitly resets to default galaxy and clears saved framing. Brackets still traverse projects in the existing order. |
| Fresh snapshot | Keep a valid path through rename or reorder. Missing topic → owning system. Missing project → galaxy. Removed member or pair clears its inspection. Never follow a moved memory silently. |

Unify key ownership in `shell/useShortcuts.ts:70–120`, `shell/back-steps.ts` and the reducer. Remove Atlas's duplicate capture listener (`space/galaxy/Atlas.tsx:320–369`). Respect modal, setup, tour, menu, palette, activity, edit and nested sheet precedence. Preserve Space-to-pause outside controls and native button activation. Guard IME, inputs, modifiers, key repeats and handled events. Register new actions in the setup and tour block lists. Make visible Back and the keyboard take the same step.

### 3. Make an exact memory a List destination

**Depends on** 2. Work in `state/app-state.ts:337–415,458–475`, `shell/Stage.tsx`, `sheets/MemoryBrowser.tsx:142–190,303–364,396–443,716–805`, `panel/ReadingPanel.tsx:56–140,211–327` and `shell/Shell.tsx:59–75`.

1. Make a full open one reducer action carrying ID, optional edit/link intent and request sequence. Set `sheet: "list"` and the selected ID atomically. Keep `sheetTarget` for places. A memory ID there is interpreted as a project. Guard dirty drafts before changing anything, including rail navigation and closing List. Cancel leaves everything intact. Confirm replays the pending action once.
2. Resolve a request separately from ordinary row browsing. Use `useMemory(id)` for the requested record and `useMemories` for rows. Choose the active project, About me or Archived from the record. Temporarily clear conflicting search, source, pin and bulk selection. Keep the previous filters for returning to normal browsing. Never let the first-row effect override a pending target. Drive chosen row, accessible selection, scroll and reader from the same ID. Repeated requests for the same ID must refocus it. Ignore stale responses after a newer action or close.
3. Handle the 50,000-row cap (`packages/backend/src/ops/memory.ts:701–752`). If a valid detail is outside the returned rows, include one deduplicated temporary row from that detail for this request. A deleted or inaccessible target instead gets an explicit unavailable state with Back. Failed reads get Retry. Never present an adjacent record as the requested one.
4. Extract the existing full reader content into a List-owned detail component. Replace the abbreviated preview on explicit open, keeping a single reader. At narrow widths use the whole sheet with Back to results. Retain normal single-click row selection and keyboard movement without starting reference checks on every arrow press. Preserve edit, draft restore, link picker, merge, pin, version comparison and restore, session provenance, connections, archive, undo and guarded Delete forever. Keep `useRefreshReferences` scoped to deliberate full opens. Remove global panel sizing and remaining `--panel-room` offsets from Stage, Settings and toast once migrated.
5. Route full opens from Atlas, MoonMenu, HomeOverlay, Ctrl+K, linked memories, project/session pages and saved new memories through the same command. Preserve edit/link intent once. A close with a spatial origin returns to that scene and trigger. Within List return to results. From another sheet preserve a return target for the source page. A chain of memory links retains the original return destination. When a memory opens from Organize topics, return to that page and its scoped selection first. Explicit sheet changes clear stale return targets. Without WebGL, stay in List. Retire `useRefocusOnOpen` for memory reads.

Test a non-pinned result, slow initial rows, two fast requests, identical IDs, conflicting filters, archive/delete during load, inaccessible IDs, narrow layout, direct edit and link, dirty cancellation and all return paths. Extend `memory-browser.test.tsx` and migrate relevant `reading-panel.test.tsx` cases.

### 4. Move topic tools before removing MapPanel

**Depends on** 1–3. Extract the actions in `space/galaxy/MapPanel.tsx:98–195,299–389,451–562` to a List-owned `sheets/TopicOrganizer.tsx` with a small query/mutation hook. Open **Organize topics** from the system, planet and List place controls, scoped to the current owner and optional topic. Use a normal nested sheet page with Back. Keep it usable without WebGL. Keep graph and shader modules out of the List bundle.

- Provide all memories, pinned, session summaries, loose members, topic members and secondary entries with home labels. Preserve show-more, selection, create, rename, split, merge, move, ungroup, add/remove secondary, Find similar, explicit linked destinations and undo. Use existing host `listTopics` and `editTopic` with the same project scoping, errors and validation. Suggestions require an explicit filing action. Missing embeddings cannot disable manual organization.
- Preserve the current topic form and any picks while reading a memory, then revalidate them against the current owner on return. Keep undo IDs per owner above the unmounting page, session-only, bounded to 20 with existing conflict handling. Await invalidation of `keys.spaceScene()` after edits. Apply responses only to the requesting owner and page generation. Reconcile navigation against fresh data. After a merge, explain any fallback and offer the surviving topic.
- Keep comparison accessible directly in Space through focused-object links. For an off-scene endpoint show a labelled destination at the local boundary with its project, topic or loose status and exact title. Opening it goes to List. Back drops comparison without changing ownership or inventing a second body.
- Test every old organizer action, undo through a scene round trip, stale tokens, empty owners, no results and mutation failure before removing the old surface.

### 5. Mount one independent environment at a time

**Depends on** 1–2. Integrate with 3–4 before cutover. Keep `App.tsx:13–75` and `space/SpaceCanvas.tsx` as lazy loading, data and recovery boundaries. Extract a shared host from `space/galaxy/Atlas.tsx:398–485`. Mount only the active scene under the existing demand-driven Canvas with its own local layout and a matching DOM layer. Keep `space/galaxy/Runtime.tsx` quality measurement and context watcher mounted. A normal route change must never recreate the WebGL context.

Add three pure layout functions and three small view components under `space/scenes/`. Each layout consumes just its scope and returns positioned items with stable keys, valid actions, explicit edges, labels and fit bounds. Keep mutable projection data owned by the active view. Do not pass an incomplete Galaxy to helpers that require parent bodies, orbital planes or a light source. Extract the projection and material inputs they actually use. A planet view can use simple marks and DOM labels without constructing a hidden solar system. A small discriminated switch suffices. Avoid a plugin framework.

| Scene | First usable composition | Exclude |
| --- | --- | --- |
| Galaxy | Existing inclined project field and personal cloud. Use project placement and aggregate cross-project streams. Size from active counts. Keep overview search and project access. | Per-memory DOM targets, topic orbits and memory simulation. |
| System | Local origin at the project star or cloud. Reuse existing topic slots and bounded radii temporarily, with labelled topics and a separate selectable group of loose memories. Provide a direct path to each loose ID, including when there are zero topics. | Other systems and assigned memory swarms. No Phase 2 layout solver. |
| Planet | Replace the exterior with an upright, still field of individually titled memory marks in stable reading order, local links on focus and a separate “Also here” set of labelled references. Use measured rows or arcs and paged groups where crowded. | Giant exterior sphere, background project field, fixed detail pane and fabricated anatomy. |

Split `space/galaxy/dynamics.ts:326–386,399–501` so building a root no longer requires populating every descendant. In `space/galaxy/Layer.tsx:104–150,185–207,267–357` and `space/galaxy/Field.tsx:724–845`, iterate only the active layout. Retain projected native buttons, collision handling, `Tip`, `DependencyRings`, shared `Globe` materials where applicable and quality-based textures. Separate the galaxy-only dust pass from local views. Share assets loaded with `useLoader`. Dispose scene-owned buffers and listeners on exit without disposing cached maps. Keep the existing frame priority and one invalidation chain.

For crowded targets use a named “Show N more” action with keyboard paging and focus return. Never rely on waiting for orbital motion. Keep the current target visible during keyboard use. Project search matches onto visible ancestors without leaking hidden targets into Tab order. Keep dependency warnings in words and in the accessible name or description. Empty projects and topics explain the absence and offer Add memory or Organize. Loading, stale, offline and failed snapshots stay distinguishable from empty.

### 6. Bound the camera and make travel interruptible

**Depends on** 2 and 5. Refactor `space/galaxy/camera.ts:65–108,156–208,253–345,397–end`, `space/galaxy/Atlas.tsx:113–132,199–320` and `space/galaxy/Layer.tsx:151–188`. Remove panel measurement, the implicit 400-pixel reservation, reader tracking and the assumption that every pivot belongs to one world. Measure the actual viewport and any remaining overview overlay. Use the same content rectangle for fitting, projection, picking and labels.

- Fit the local bounds on entry, accounting for label margins and the current aspect ratio. Normalize zoom to that fit. Start with a minimum of 1× and provisional maxima of 2× for galaxy and 3× for system. Start planet at 1× with no orbit or wheel zoom, using group navigation for overflow. Tighten maxima to respect near clipping and keep the active anchor reachable. Expose Reset view without changing level.
- Route wheel, pinch, F, restored state and resize through one clamp. Keep the pivot inside the local bounds, reject non-finite values and zero-area fits, wrap yaw and keep 20° elevation for the two exterior views. Keep horizontal drag, drag threshold and click suppression. Clear pointer capture, wheel aim, hover, screen rects, stale time deltas and obsolete targets on change or cancellation.
- Use a short fade through the existing void with the path stable. Keep the new path and a Back control usable if assets are slow. On load failure, fall back to List through the existing error boundary. Swap views once, fit before showing the incoming targets and signal readiness after the first projected frame. A new action cancels the previous transition by sequence number. Back and Home stay available. Ignore obsolete callbacks. Do not tween coordinates across unrelated layouts or run two render loops.
- Reduced motion cuts immediately. With pause, allow explicit camera input while stopping ambient motion. Stop continuous redraw under a sheet, while stopped or idle, with the existing first-run welcome exception. Redraw on demand for data, focus and size changes. Do not set global React state per frame.
- Announce the new level and name once. On entry focus the path heading or first meaningful control. On return restore the source button after projection, or the nearest valid ancestor if it disappeared. Rebind `screen-rects.ts`, `dev-hook.ts` and `space/galaxy/dev-points.ts` to the active scene. The welcome spotlight must still find its project or example.

### 7. Restore the last valid place and cut over

**Depends on** 1–6. Add `space/view-state.ts` and coordinate restoration above Atlas generation resets. Follow guarded local storage in `components/sizes.ts:15–34` and Electron profile separation in `apps/desktop/src/main/data-dir.ts:46–end`. Keep memory-only fallback if storage is unavailable.

- Store one versioned record per profile containing the route and at most its three ancestor/current view frames keyed by level and IDs. Save normalized zoom, yaw and relative pivot only where supported. Save at committed navigation and gesture end, with a final page-hide flush. Keep transient layer focus and paging in memory on a List round trip. No titles, bodies, query strings, drafts, undo IDs, selection history, raw world coordinates or frame timestamps.
- Parse defensively, validate version, shape, owner and topic membership, and clamp to current bounds. Defer hydration until the first successful snapshot and setup/tour completion. Never overwrite saved state with startup defaults, a loading/error result or a forced tour. Explicit user navigation wins over late hydration. Repair invalid routes to the nearest surviving ancestor and drop stale frames. Reopening starts in Space when available, never in an editor.
- Preserve the last valid route across context loss. Keep the stopped canvas listening for restoration and List usable. A restored context must respect an open sheet or draft. Re-enter only on explicit return. Chunk failure or absent WebGL must leave List, organization and full reading usable.
- Cut over the shell, remove unused MapPanel mounting, measurements, duplicate key handlers and stale reader offsets. Review `shell/Rail.tsx`, `first-run/`, `checklist/GetStarted.tsx`, the tour and `apps/desktop/src/main/dev-checks.ts` for old controls. Update user-facing help, current behaviour docs and Unreleased when the feature actually lands. Do not delete unrelated legacy files.

### 8. Prove the complete flow

**Depends on** 1–7. Extend `galaxy.test.ts`, `app-state.test.ts`, `memory-browser.test.tsx`, `space-stopped.test.ts`, `space-chunk-failure.test.tsx`, `space-dev-hook.test.tsx` and `e2e/space.spec.ts`. Replace assertions about the retired panel and its resize grip with equivalent user outcomes. Keep regression coverage from `e2e/dependency-ring.spec.ts`, `connections.spec.ts`, `edit-change.spec.ts`, `history-timeline.spec.ts`, `session-skills.spec.ts`, `project-page.spec.ts` and `smoke.spec.ts` in the same directory.

Use Node 24 and the pinned pnpm from repository root. Install dependencies if absent. Build the backend before desktop tests in a fresh checkout. Run only on temporary data with client paths redirected by the sandbox fixtures.

```powershell
pnpm --filter @kepler/backend build
pnpm --filter @kepler/desktop exec vitest run test/galaxy.test.ts test/app-state.test.ts test/memory-browser.test.tsx
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm --filter @kepler/desktop test:e2e
```

Record commit, machine, WebGL availability, tier, viewport and motion setting. Compare the same synthetic stores before and after. Include empty, About me only, one loose memory, a named empty topic, overlapping secondary listings, cross-owner links and a dense case with 100 projects and 10,000 memories. Vary unrelated projects while keeping one selected topic fixed. Measure active DOM targets, frame time, draw calls, entry time, GPU resource counts after warm-up and after 20 round trips. Capture all three scenes and List at the smallest supported window and a wide window. Report skipped WebGL cases separately. A fallback pass cannot verify the scenes.

## Acceptance checklist

- [ ] **AC-1 · steps 1, 5** One home body per memory. Secondary entries open the same ID. Loose items are reachable directly. No phantom topics or links.
- [ ] **AC-2 · steps 2, 5, 6** Project, topic and memory are reachable by click and keyboard without scrolling. Each level changes layout, targets and available actions. Wheel and pinch never change level.
- [ ] **AC-3 · steps 2, 6, 7** Back, Escape, Home, repeated shortcuts and rapid reversal have one deterministic result. No input reaches a covered or outgoing scene. Focus returns visibly.
- [ ] **AC-4 · steps 3, 7** No Space side panel or blank reservation. List selects, reveals and reads the requested ID under delayed, filtered, capped and repeated loads. Missing targets cannot open a different memory.
- [ ] **AC-5 · steps 3, 4** Reading, editing, provenance, references, dependency warnings, topic actions, undo and draft guards remain reachable. No reference refresh from spatial navigation.
- [ ] **AC-6 · steps 2, 6, 7** Sheet return, reload and relaunch restore valid framing. Corrupt storage, deleted topic, merged topic, archived project and temporary host failure recover as specified.
- [ ] **AC-7 · steps 5–8** Verify manually and in sandbox where possible. Readable names, no pointer-only action, no clipped controls, still reduced motion, working pause, onboarding and recovery. No-WebGL List works without importing the scene.
- [ ] **AC-8 · steps 5, 6, 8** One canvas and one active frame chain. Unrelated memory growth adds no planet targets. Idle still scenes settle, resource counts stabilize after warm-up and measured regressions are investigated before acceptance.
- [ ] **AC-9 · step 8** Record test results, skips and remaining risks. Review the diff for Phase 2–6 work, schema changes or unrelated edits. Revert only this feature’s slices in reverse order if rollback is needed. The optional local view key is safe to ignore.

## Decisions log

When a settled decision changes this plan, append a dated line here with the decision and why. Update the [design](../specs/2026-12-17-living-universe-design.md) and [repository decisions](../decisions.md) for product changes. Keep implementation evidence separate from design intent.

## Implementation record — 17 December 2026

- Kept the existing reducer focus vocabulary for compatibility. Topic selection is now reducer state. SpaceCanvas validates the route against the current owner. Atlas restores local zoom and yaw. The two exterior layouts share a camera and canvas. MemoryField replaces that layer with readable, paged topic content. No GPU context is created for the interior.
- The full reader mounts inside List. Opening another sheet dismisses it through the draft guard. An originating project stays mounted but inactive during reading so its active tab and local search survive. TopicOrganizer reuses MapPanel controls as a List page, with a data-only index instead of creating a hidden galaxy.
- Tests cover topic changes and undo, secondary listings, direct List selection, reload, cross-project search return, project-tab restoration, live archive and WebGL loss. The 100-project fixture checks the number of scene nodes and direct lookup for 10,000 memories. It is a model test, not a graphics benchmark.
- Further validation should profile repeated transitions on physical GPUs, verify contrast themes and assistive technology, and measure large system pickers. The local view records store yaw and zoom but omit the moving pointer pivot. Compare the next layout against these results before changing placement in Phase 2.
- Verification on the branch passed build and typecheck. The desktop suite passed 1,356 tests with nine skips. The five targeted backend suites passed 100 tests. Electron passed 13 tests with the opt-in local conflict model test skipped. A separate Electron regression passed 20 reduced-motion round trips with the same canvas, topic restoration after closing and reopening the app, and fallback to the galaxy after corrupt route storage.
