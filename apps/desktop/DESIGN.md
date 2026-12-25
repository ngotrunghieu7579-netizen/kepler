---
name: "Memento desktop"
description: "Projects, knowledge and handoffs in a desktop workspace with dark and light themes."
colors:
  sheet: "#181818"
  side: "#060606"
  panel: "#0f0f0f"
  raised: "#212121"
  popover: "#1e1e1e"
  divider: "#202020"
  hairline: "#303030"
  line-strong: "#626262"
  text: "#ededed"
  body: "#e5e5e5"
  text-secondary: "#bcbcbc"
  tertiary: "#a2a2a2"
  muted: "#969696"
  primary: "#4f5bc9"
  primary-hover: "#4450b8"
  on-primary: "#ffffff"
  accent: "#8f99f2"
  warn: "#d99a1c"
  handoff-green: "#f5f5f5"
  handoff-purple: "#b0b0b0"
  failure: "#e65d62"
  group: "#171717"
  nav-active: "#1a1a1a"
  workflow-active: "#d99a1c"
  workflow-complete: "#5966d6"
  success: "#3fa267"
  danger: "#b53840"
  switch-off: "#717171"
  swatch-selected: "#454545"
  ramp-dusty-rose-icon: "#cf3f46"
  ramp-mauve-icon: "#cc5a26"
  ramp-moss-icon: "#b97f10"
  ramp-sage-icon: "#3f8a3a"
  ramp-steel-teal-icon: "#1f8a72"
  ramp-slate-blue-icon: "#2f74c8"
  ramp-iris-icon: "#6a5acd"
  ramp-plum-icon: "#bd3f74"
  ramp-glacier-icon: "#7d7d85"
typography:
  home:
    fontFamily: "Geist, Segoe UI Variable, Segoe UI, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 600
    lineHeight: 1.4
    letterSpacing: "0"
  project:
    fontFamily: "Geist, Segoe UI Variable, Segoe UI, system-ui, sans-serif"
    fontSize: "15px"
    fontWeight: 600
    lineHeight: 1.3
    letterSpacing: "-0.02em"
  row-title:
    fontFamily: "Geist, Segoe UI Variable, Segoe UI, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 500
    lineHeight: 1.4
  session-title:
    fontFamily: "Geist, Segoe UI Variable, Segoe UI, system-ui, sans-serif"
    fontSize: "14px"
    fontWeight: 500
    lineHeight: 1.4
  body:
    fontFamily: "Geist, Segoe UI Variable, Segoe UI, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 400
    lineHeight: 1.4
  tab:
    fontFamily: "Geist, Segoe UI Variable, Segoe UI, system-ui, sans-serif"
    fontSize: "13px"
    fontWeight: 500
  count:
    fontFamily: "Geist Mono, Cascadia Mono, Consolas, ui-monospace, monospace"
    fontSize: "11px"
    fontWeight: 400
    lineHeight: 1.4
rounded:
  button: "999px"
  dialog: "16px"
  menu: "10px"
  field: "8px"
  navigation: "6px"
  row-group: "8px"
  workspace: "12px"
  icon-picker: "12px"
spacing:
  titlebar-height: "40px"
  sidebar-width: "240px"
  workspace-inset: "8px"
  list-inset: "12px"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    rounded: "{rounded.button}"
    padding: "5px 12px"
  button-primary-hover:
    backgroundColor: "{colors.primary-hover}"
  button-secondary:
    textColor: "{colors.text}"
    rounded: "{rounded.button}"
    padding: "5px 12px"
  sidebar-current:
    textColor: "{colors.text}"
    backgroundColor: "{colors.nav-active}"
    rounded: "{rounded.navigation}"
    padding: "4px 9px"
  project-tab-current:
    textColor: "{colors.text}"
    backgroundColor: "{colors.raised}"
    typography: "{typography.tab}"
    height: "29px"
    rounded: "{rounded.button}"
    padding: "0 11px"
  knowledge-search:
    backgroundColor: "{colors.panel}"
    textColor: "{colors.text-secondary}"
    height: "30px"
    padding: "0 10px"
    rounded: "{rounded.navigation}"
  knowledge-filter-current:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.text}"
    height: "30px"
    padding: "0 10px"
    rounded: "{rounded.navigation}"
  icon-picker:
    backgroundColor: "{colors.popover}"
    rounded: "{rounded.icon-picker}"
    padding: "8px"
---

# Memento desktop design system

## Overview

Use the [Linear reference catalogue](../../docs/plans/kepler-desktop-references/mobbin.md) for desktop controls and the [coverage list](../../docs/plans/kepler-desktop-references/coverage.md) for review. The shared values live in [tokens.css](src/renderer/src/tokens.css).

All projects opens on a table of projects, activity, counts and last session dates. Switch between all, active and open-work views, filter by agent and order by recent session, name or memory count. Requests for attention and recent sessions have separate collapsible groups. Each project keeps its chosen symbol and colour in every view.

## Colors

Project, action and status colours share one deep jewel palette. Project colours use the same values in both themes and keep at least 3:1 contrast on their main surfaces. Accent text is lighter in Dark so it stays readable.

Dark is the default. Light uses cool neutral surfaces and darker foregrounds. System follows the operating system. Test both themes at 80%, 100% and 150%, including the narrow Settings tab strip. See [Appearance](../../docs/specs/2026-12-20-appearance-design.md).

In Dark, the sidebar uses #060606 and the inset workspace uses #0f0f0f. Dark grouped rows use #171717. Active views use #212121. Keep selected rows neutral and pair status with a label or distinct glyph. Use indigo for primary actions and enabled switches. The disabled state of a control is distinct from an available switch in the off position.

Use a dashed circle for drafts, an outline for open work, a half-filled yellow circle for in-progress work and an indigo circle with a white check for completion. Display task counts independently. Use green for confirmed connections and red for failure and destructive confirmation.

Keep agent logos in their brand colours. Open pull requests, passing tests and created files use green. Merged pull requests use purple. Closed pull requests, failed tests and deleted files use red. Leave unverified results neutral.

Project icons keep their symbol and colour. Existing deep-ocean projects share the Blue swatch. The slashed circle restores the default grey.

| Picker label | Stored key |
| --- | --- |
| Red | dusty-rose |
| Orange | mauve |
| Yellow | moss |
| Green | sage |
| Teal | steel-teal |
| Blue | slate-blue |
| Purple | iris |
| Pink | plum |
| No colour | glacier |

## Typography

Geist carries page names, controls and reading text. Geist Mono sets counts, times, paths and key hints. Use 13px for everyday labels, 12px for supporting information and 14–15px for the main toolbar. Give readers a larger title and a comfortable line length.

## Layout

- The page header doubles as the native drag region. Keep space for window controls and make every button and field clickable. The 180–380px resizable sidebar gives direct access to search, compose, projects, memories, sessions, handoffs, skills and personal knowledge. The Workspace menu opens shared actions. Settings floats above the dimmed workspace. Its searchable sidebar and content pane scroll independently. Closing it restores the previous workspace and keyboard focus.
- Keep project breadcrumbs and actions together above one row of text tabs and view controls. Hide counts as the pane narrows. Overview keeps editable project information and open work together. On wide screens a collapsible right column shows knowledge and documents. On narrow screens the same content follows the session list.
- Pair a resizable grouped list with a reader. Use the pane button to show or hide the preview. Below 650px of combined list and reader width, open records in place. Back to list restores focus. Keep document history beside its reader in wide panes.
- Show the Knowledge topic column on request where space permits. Secondary topics refer to the same memory. Preserve each project's filters, selected record, preview preference and scroll position for the window session.

## Shapes and interaction

Use 12px corners on the workspace and settings groups, 10px on menus, 8px on fields and group strips, 6px on navigation items and 16px on dialogs. Keep adjoining panes square at the divider. Round view selectors and workspace action buttons fully. Settings uses 8px corners for actions, a 20px outer radius and a maximum size of 904 by 700px. Use short shadows only for floating surfaces. Respect reduced motion and Windows contrast themes.

- **Home actions.** New project opens a focused dialog. Choose the project icon, enter the name and optional description, then use the primary Create project action.
- **Navigation.** Expand a project in the sidebar to reach each tab. A star beside the breadcrumb moves the project into Favorites, a local preference. A cube opens All projects. Stacked layers open Memories. Use folder icons for folders, page icons for documents and the user's chosen symbol for each project.
- **Picker.** Nine swatches sit above search and eight columns of icons. Pick for me chooses one of the eight colours and a symbol. Reset restores the original pair. Escape returns focus to the trigger.
- **Knowledge.** Filter by type, pinned or changed status, topic and author. Remove active filters individually. Display controls grouping by topic, type or author, ordering and visibility of the topic index.
- **Menus.** Open a project’s shortcuts with right-click, the ellipsis or Shift F10. Use Up and Down to move and Right to open a submenu. Left and Escape step back. Checked choices keep a visible check. Open the submenu on the side with room and keep focus within reach of the invoking control.
- **Focus.** Buttons and tabs use a 2px white outline. Fields use a 1px inset focus line and a system outline in forced colours. Destructive confirmations begin on Cancel.

## Do's and Don'ts

### Do

- **Do** keep the same project symbol and colour in every view.
- **Do** pair a status with text or a distinct symbol.
- **Do** show empty activity days and missing sessions honestly.

### Don't

- **Don't** add a Memento logo, app name or generic More destination to the title bar or sidebar.
- **Don't** turn the legacy deep-ocean mapping into another colour.
- **Don't** add sample counts or speculative actions to the desktop views.

## Desktop motion

Keyboard shortcuts and pointer actions share one transition. Focus and interaction move to the
destination immediately, including when a shortcut interrupts an exit. Use a critically damped
spring beneath stationary labels to follow selection. Retain velocity when redirecting. Use a
short fade when a reader changes records and leave typing, data refreshes and dragging alone.
With reduced motion, skip travel and scaling and keep feedback through focus, selection and fades.

## Mac glass

Every floating surface on Mac shares one material from `glass-motion.css` and the `--mac-*` tokens: menus, popovers, tips, notices and dialogs. Lists, readers and the attachment viewer stay solid. `data-solid` keeps a dialog out.

- Fade the glass element itself, never something around it. An ancestor with opacity, a filter or a mask cuts the blur off.
- Give a surface that holds its own menus `data-glass-pane`. Its glass is a layer behind the contents, so menus inside it still blur and keep window coordinates.
- Settings lets more of the workspace through with `--mac-clear` and `--mac-clear-blur`. Keep the shared layout, cards and blur radius, and keep help text at 4.5:1 with pure white behind the window.
- Call `leaveBehind()` as a dialog unmounts. Focus returns at once while a copy fades.
- Use `--mac-chosen` for a selected tab, filter or row and `--mac-hover` for its neighbours, so selected stays stronger than hover in both themes.
- Glass goes on what floats or can be clicked: menus, dialogs, selected rows, buttons, fields and cards. Section headings, table headers and tags stay flat, or they read as buttons.
- Style dropdowns through the shared `select` rules. They stay native selects, and `dropdownKeys.ts` keeps their keys from the window.

Motion on Mac has one tool for each kind of change. Reduce Motion keeps the fades and drops the movement.

| Change | Use |
| --- | --- |
| Selection moves in a list | `ListGlide`, last inside the scrolling box |
| A section opens or closes | `Collapse`, or `data-fold` when it stays on the page. `details` need nothing |
| A tab or section changes | `data-arrive="page"` with `useTravel` for the direction |
| A side pane is toggled | `data-pane-in` with `useToggled` |
| A label or icon changes in place | `data-swap` on the button and a `key` on what changes |

## Library maintenance

Settings → AI keeps the mode, sorting consent, token usage and daily allowance together. The library preview opens on demand, even in Local mode. Separate questions, suggestions and activity. Use the existing two-memory dialog for individual decisions. Keep tracked comparisons visible in progress even after another decision hides them. Only confirmed disputes, working-copy checks and important disagreements contribute to the alert badge.
