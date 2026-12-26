// The Mac's own menus for the page: the page sends plain rows, macOS draws them, and the page hears
// which one was chosen. A row can't carry a role, a key or anything that runs here.
import type { BrowserWindow, MenuItemConstructorOptions, Menu as MenuType } from "electron";
import type { MenuRequest, MenuRow } from "../shared/native";

const MOST_ROWS = 1000;
/** Longer than this a title is cut, so one long name can't make a menu as wide as the screen. */
const LONGEST = 72;

const bad = () => new Error("Unknown menu");
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

function parseRows(value: unknown, nested: boolean): MenuRow[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MOST_ROWS) throw bad();
  return value.map((row: unknown): MenuRow => {
    if (!isObject(row)) throw bad();
    if (row.type === "separator") return { type: "separator" };
    if (typeof row.label !== "string" || !row.label) throw bad();
    if (row.submenu !== undefined) {
      if (nested) throw bad();
      return { label: row.label, submenu: parseRows(row.submenu, true) };
    }
    if (typeof row.id !== "string" || !row.id) throw bad();
    return {
      id: row.id,
      label: row.label,
      enabled: row.enabled !== false,
      ...(typeof row.checked === "boolean"
        ? { checked: row.checked, radio: row.radio === true }
        : {}),
    };
  });
}

/** Where the menu opens and in which window. Throws for anything that isn't a menu. */
export function parseMenu(value: unknown): MenuRequest {
  if (!isObject(value) || !isObject(value.at)) throw bad();
  const { x, y, panel } = value.at;
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw bad();
  if (panel !== undefined && typeof panel !== "string") throw bad();
  return {
    items: parseRows(value.items, false),
    at: { x: x as number, y: y as number, panel },
  };
}

function menuLabel(label: string): string {
  const text = [...label.replace(/\s+/g, " ")];
  const short = text.length > LONGEST ? `${text.slice(0, LONGEST - 1).join("")}…` : text.join("");
  // Electron reads a single & as the mark of a Windows access key and drops it.
  return short.replaceAll("&", "&&");
}

export function menuTemplate(
  rows: readonly MenuRow[],
  choose: (id: string) => void,
): MenuItemConstructorOptions[] {
  return rows.map((row): MenuItemConstructorOptions => {
    if ("type" in row) return { type: "separator" };
    if ("submenu" in row)
      return {
        label: menuLabel(row.label),
        enabled: true,
        submenu: menuTemplate(row.submenu, choose),
      };
    return {
      label: menuLabel(row.label),
      enabled: row.enabled,
      ...(row.checked === undefined
        ? { type: "normal" }
        : { type: row.radio ? "radio" : "checkbox", checked: row.checked }),
      click: () => choose(row.id),
    };
  });
}

/** Shows the menu; resolves with the id of the row chosen, or null when it was closed. */
export function popupMenu(
  menu: Pick<typeof MenuType, "buildFromTemplate">,
  window: BrowserWindow,
  request: MenuRequest,
  zoom: number,
): Promise<string | null> {
  return new Promise((resolve) => {
    menu.buildFromTemplate(menuTemplate(request.items, resolve)).popup({
      window,
      // The page measures in its own zoomed pixels.
      x: Math.round(request.at.x * zoom),
      y: Math.round(request.at.y * zoom),
      // macOS may report the menu closed before it reports the click: the click goes first.
      callback: () => setTimeout(() => resolve(null), 60),
    });
  });
}
