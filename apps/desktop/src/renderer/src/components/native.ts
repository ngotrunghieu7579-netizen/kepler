// The page's side of the Mac's own menus and alerts. On Windows (and in a browser preview) nothing
// here applies: ActionMenu and ConfirmDialog draw their own, as before.
import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";
import { isValidElement } from "react";
import type { AlertRequest, MenuPoint, MenuRow } from "../../../shared/native";
import { currentPlatform } from "../data/platform";
import type { MenuAction, MenuEntry } from "./ActionMenu";

export const nativeMenus = () =>
  currentPlatform() === "darwin" && window.kepler?.popupMenu !== undefined;
export const nativeAlerts = () =>
  currentPlatform() === "darwin" && window.kepler?.showAlert !== undefined;

/** The panel window an element is in, by name; undefined in the main window. */
export function panelOf(node: Node | null | undefined): string | undefined {
  const view = node?.ownerDocument?.defaultView;
  return view && view !== window ? view.name || undefined : undefined;
}

function rowsOf(entries: readonly MenuEntry[], runs: Map<string, () => void>): MenuRow[] {
  const action = (item: MenuAction, id: string): MenuRow => {
    runs.set(id, item.run);
    return {
      id,
      label: item.label,
      enabled: !item.disabled,
      ...(item.checked === undefined ? {} : { checked: item.checked, radio: !!item.radio }),
    };
  };
  return entries.flatMap((item, i): MenuRow[] => [
    ...(item.separator && i > 0 ? [{ type: "separator" as const }] : []),
    "choices" in item
      ? { label: item.label, submenu: item.choices.map((c, j) => action(c, `${i}.${j}`)) }
      : action(item, String(i)),
  ]);
}

/** Opens a Mac menu and runs what was chosen, once the menu has gone. */
export async function openNativeMenu(entries: readonly MenuEntry[], at: MenuPoint): Promise<void> {
  // An empty group ("Move to" with nowhere to go) is left out: macOS would show an empty submenu.
  const shown = entries.filter((e) => !("choices" in e) || e.choices.length > 0);
  if (!shown.length) return;
  const runs = new Map<string, () => void>();
  const chosen = await window.kepler.popupMenu?.({ items: rowsOf(shown, runs), at });
  if (chosen) runs.get(chosen)?.();
}

/** Opens a Mac menu under a button, the way a pull-down button does. */
export function openNativeMenuUnder(anchor: HTMLElement, entries: readonly MenuEntry[]) {
  const r = anchor.getBoundingClientRect();
  return openNativeMenu(entries, { x: r.left, y: r.bottom + 4, panel: panelOf(anchor) });
}

/**
 * What a row needs to open its menu on a two-finger tap (or Shift+F10, see useShortcuts). The
 * entries are read at the tap, so a caller can choose the row first. Empty on Windows.
 */
export function contextMenu(entries: () => readonly MenuEntry[]): {
  onContextMenu?: (event: ReactMouseEvent<HTMLElement>) => void;
} {
  if (!nativeMenus()) return {};
  return {
    onContextMenu: (event) => {
      event.preventDefault();
      event.stopPropagation();
      const at = { x: event.clientX, y: event.clientY, panel: panelOf(event.currentTarget) };
      void openNativeMenu(entries(), at);
    },
  };
}

let alerts = 0;
/** An alert waits for an answer: no shortcut fires behind it. */
export const nativeAlertOpen = () => alerts > 0;

/** Resolves with the index of the button pressed; the last one when the alert can't be shown. */
export async function askNative(request: AlertRequest): Promise<number> {
  alerts++;
  try {
    return (await window.kepler.showAlert?.(request)) ?? request.buttons.length - 1;
  } finally {
    alerts--;
  }
}

/** The words of a dialog's body, for an alert, which shows plain text only. */
export function plainText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(plainText).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) return plainText(node.props.children);
  return "";
}
