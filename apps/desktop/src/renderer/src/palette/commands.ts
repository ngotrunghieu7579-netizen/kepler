// What the palette can do besides finding things: commands, and the Settings sections it can open.
import type { Dispatch } from "react";
import { connectAndShow } from "../data/connect";
import type { RpcClient } from "../rpc";
import type { Action } from "../state/app-state";
import type { SettingEntry } from "./group";

export interface Command {
  id: string;
  title: string;
  run(dispatch: Dispatch<Action>, rpc: Pick<RpcClient, "call">): void;
}

/**
 * Connect to Claude is the same one tap as Settings' button and the chip's (CF-16): it starts the
 * connect store's run and opens Settings → Claude, where the progress and the result show. With
 * every Claude app on this PC connected it only opens that section.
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
    run: (dispatch) =>
      connectAndShow(() => dispatch({ type: "openSheet", sheet: "settings", target: "claude" })),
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
  // Agents, not Claude: Codex connects here too (decisions, 2026-12-11). Each entry has one name,
  // the same in the index, on its page and in the palette.
  { section: "claude", title: "Connections", group: "Agents" },
  { section: "desktop-instructions", title: "Claude Desktop instructions", group: "Agents" },
  { section: "ignored-folders", title: "Ignored folders", group: "Agents" },
  { section: "import", title: "Import history", group: "Agents" },
  { section: "data-folder", title: "Data folder", group: "Your data" },
  { section: "backup", title: "Backup", group: "Your data" },
  { section: "outbound", title: "What leaves this PC", group: "Your data" },
  { section: "updates", title: "Updates", group: "Kepler" },
  { section: "about", title: "About", group: "Kepler" },
];
