# Kepler desktop design references

Use **Linear exclusively** for the visual language and interaction patterns across Kepler desktop. Match the actual components, icons, colour placement and rounder shapes as closely as practical. Review the references before implementation.

## Agreed scope

- Cover the full desktop interface, including first run, Home, all seven project tabs, You & General, global browsers, 14 Settings sections, editors, overlays, help and recovery.
- Match individual components where they serve the same purpose. Check icon silhouette, stroke, fill, alignment, colour, location, keyboard behavior and what each action does.
- Use Linear’s rounded hierarchy throughout. Match pill tabs, circular icon buttons, softer selected rows, menus, grouped settings and dialog corners. Keep dividers straight where panes meet.
- Include hover, focus, disabled, active, loading, stale, empty, error, confirmation and undo states. Preserve Kepler’s real data, history, local operation, consent, recovery and destructive action safeguards.
- Treat 99% as the fidelity target. No score has been measured. Do not count an unrelated screenshot as proof that a Kepler-specific operation works.

## Approved references

- [26 Linear references and the component guide](./kepler-desktop-references/mobbin.md) replace the earlier cross-product shortlist. Use the three dark screens for colour and materials. Use the remaining screens and flows for placement, control shape and action order.
- [All 72 coverage checks](./kepler-desktop-references/coverage.md) now link exclusively to Linear. Check the same memory or session in global, project and standalone views.

Option 1 approved. Adopt the dark surfaces, rounded components and selective colour of Linear. Use indigo for primary actions, enabled switches and completed work, yellow for active work, green for connected services and red for failures or destructive confirmation. Preserve project colours, agent marks and Git and test colours. See [Kepler's design guide](../../apps/desktop/DESIGN.md).

## Example walkthrough

Open Handoffs from the project’s pill tabs. Find a draft by its dashed ring and label. After publication, the open state uses a hollow circle. A real claim changes it to a half-filled circle. Completion shows a checked circle. The owner, remaining tasks and Git status stay distinct even when the row is compact.

The existing [handoff component](../../apps/desktop/src/renderer/src/sheets/handoffs/Marks.tsx) renders these states. The host still supplies ownership, counts and permissions. The UI must never infer that a task was completed or a pull request merged from a colour.

## Review method

1. Match each Kepler view to its numbered source. Record the comparable parts, the states to test and any required differences.
2. Compare screenshots at the same content width and scale. Check type, spacing, icon bounds, colour placement, corner curves, selection and panel edges. Exclude different content and native Windows controls from pixel comparisons.
3. Verify keyboard and pointer behavior, narrow panes, large text, reduced motion, forced colours, interrupted operations and focus restoration. Check that the tour points to Memories in the sidebar.
