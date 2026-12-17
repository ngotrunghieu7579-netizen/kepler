# Kepler interface

**Agreed.** Sharpen the desktop interface across views. Preserve the dark palette and galaxy artwork.

**Builder.** Use 6 px corners for floating windows and the search palette, 4 px for panes and menus, 3 px for buttons, 2 px for rows and small controls, and 1 px for bars. Keep flush edges square and circular marks round.

Use 1 px borders (#35373D) between surfaces and quieter dividers (#282A30) within them. Remove bevels and inset shadows from fields. Use short shadows on floating surfaces and crisp outlines on fixed panes. Keep keyboard focus and selected rows distinct, including in Windows contrast themes.

Use weight 600 for detail headings and section captions, 500 for navigation rows. Keep the existing type sizes, spacing and hit areas. The renderer defines these shared values in tokens.css.

## Reading and resizing

> The [living universe design](2026-12-17-living-universe-design.md) changes the planned home of the full reader to List and retires the Space topics panel. The resizing rules below describe the current app.

**Agreed.** Improve the Memories reader, make more panes resizable and replace the white resize bar with a custom grip.

**Builder.** Keep project identity and Edit at the top while the memory scrolls. Show kind and briefing status together, then the memory, attribution and dates. Show link titles and destinations. Memory links open in the reading panel and session links go to Sessions. Documents retain the existing text-only treatment.

Two short grooves mark a resizable edge. Drag anywhere along the edge to resize. A thin neutral guide follows the pointer. Arrow keys move the focused edge, Shift increases the step, Home and End reach the limits, and Enter or double-click restores the default. Widths persist locally and fit the available room without overwriting preferences on a smaller screen.

The Sessions project rail and session list resize independently. Hide their controls as each pane folds away. The Space topics panel resizes from the left and the camera uses the remaining width. The Memories list can narrow to 268 px by dragging and keeps at least 300 px for the reader.

## Settings and updates

**Builder.** Updates pairs a monochrome orbital illustration with the build, current status and applicable action. The browser preview links to Kepler releases and explains desktop update behaviour. Builds with checks enabled show release channel, check schedule, last confirmed status, installation method and release notes. The usage count remains optional.

## Conflict alerts

**Agreed, 2026-12-15.** A top-bar widget opens [conflict review](2026-12-15-local-contradictions-design.md) over the current page. Amber identifies possible conflicts and coral identifies confirmed conflicts. An icon, count and label carry the meaning without color. The detector and download controls stay in Settings.
