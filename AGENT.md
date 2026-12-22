# Memento desktop interface

Aim for **99% visual similarity to Linear’s desktop UI** across Memento. Treat this as a design target. Verify each change in the actual app before claiming parity.

- Start with the corresponding Linear screen or interaction. Match hierarchy, density, type, spacing, contrast, icon scale, selection, and motion. Preserve Memento’s identity, terminology and workflows.
- Use compact, left-aligned lists. Keep the title readable and secondary details quiet. Align disclosure arrows in a leading gutter. Use indentation for nested sessions, with each child arrow under its parent’s icon and full-width selection backgrounds.
- Use the shared theme tokens, restrained surface changes, thin dividers, small corner radii and compact controls. Avoid decorative cards, heavy shadows and rows of pill buttons.
- Keep hover, active, selected and keyboard focus states distinct. Respect reduced motion and high contrast. Preserve keyboard navigation and accessible names.
- Check narrow and wide layouts with long titles, nested items, empty states and real interactions. Keep shared components consistent across views.

## Workspace and appearance

- Start at Home. Its cards are the one approved exception to the no-cards rule. Keep Favorites and project sections accessible from the sidebar. Project icons and colours follow the saved project across Home, the sidebar and menus.
- Use the [desktop design system](apps/desktop/DESIGN.md) and shared renderer tokens. Check Dark, Light and System, including changes to the system preference while the window is open.
- Verify 80%, 100% and 150% interface size. At 820 × 560, confirm the active Settings tab stays visible. Check Ctrl + wheel, Ctrl+0, ordinary scrolling and persistence across a restart.
- Keep the Memento name in user-facing copy. Preserve the existing data folder, Electron identity, MCP server name, CLI and environment variables unless a migration is explicitly approved.

## Checks and release notes

Use Node 24 and pnpm 12. Run `pnpm lint`, `pnpm typecheck`, `pnpm test`, then `pnpm build` before desktop end-to-end tests. Use isolated data and redirect agent profiles. See [development](docs/development.md) for package checks and GitHub publishing.

Update the changelog for user-visible changes. Keep previous release notes historical. Compare against the last shipped tag, including side-branch fixes. The maintainer chooses the version. A matching version tag publishes automatically, so wait for explicit release approval.
