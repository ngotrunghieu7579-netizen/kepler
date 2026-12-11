// What the palette can do besides finding things: commands, and the Settings sections it can open.
import type { Dispatch } from "react";
import type { RpcClient } from "../rpc";
import type { Action } from "../state/app-state";
import type { SettingEntry } from "./group";

export interface Command {
  id: string;
  title: string;
  run(dispatch: Dispatch<Action>, rpc: Pick<RpcClient, "call">): void;
}

/**
 * Connect always shows its diff first, so these open the Settings section that runs it; the
 * palette never writes a client's config itself.
 */
export const COMMANDS: Command[] = [
  { id: "new-memory", title: "New memory", run: (dispatch) => dispatch({ type: "newMemory" }) },
  {
    id: "show-archived",
    title: "Show archived memories",
    run: (dispatch) => dispatch({ type: "openSheet", sheet: "list", target: "archived" }),
  },
  {
    id: "open-settings",
    title: "Open settings",
    run: (dispatch) => dispatch({ type: "openSheet", sheet: "settings" }),
  },
  {
    id: "connect-claude",
    title: "Connect to Claude",
    run: (dispatch) => dispatch({ type: "openSheet", sheet: "settings", target: "claude" }),
  },
];

/**
 * Every Settings section, by the id `openSheet("settings", id)` lands on, in the order the sheet
 * shows them, under the headings its index groups them by.
 */
export const SETTINGS: SettingEntry[] = [
  { section: "graphics", title: "Graphics quality", group: "General" },
  { section: "summaries", title: "Summaries", group: "General" },
  { section: "background-work", title: "Background work", group: "General" },
  { section: "search-model", title: "Search model", group: "General" },
  { section: "claude", title: "Claude", group: "Claude", short: "Connection" },
  {
    section: "desktop-instructions",
    title: "Claude Desktop instructions",
    group: "Claude",
    short: "Desktop instructions",
  },
  { section: "ignored-folders", title: "Ignored folders", group: "Claude" },
  { section: "import", title: "Import", group: "Claude", short: "Import history" },
  { section: "data-folder", title: "Data folder", group: "Your data" },
  { section: "backup", title: "Backup", group: "Your data" },
  { section: "outbound", title: "What leaves this PC", group: "Your data" },
  { section: "updates", title: "Updates", group: "Kepler" },
  { section: "about", title: "About", group: "Kepler" },
];
