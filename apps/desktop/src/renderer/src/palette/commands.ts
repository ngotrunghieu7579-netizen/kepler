// What the palette can do besides finding things: commands, and the Settings sections it can open.
import type { Dispatch } from "react";
import { AGENT_INFO, CONNECT_CLIENTS } from "../data/agents";
import { connectAllAndShow } from "../data/connect";
import type { RpcClient } from "../rpc";
import type { Action } from "../state/app-state";
import { TOUR_COPY } from "../tour/tour-copy";
import type { SettingEntry } from "./group";

export interface Command {
  id: string;
  title: string;
  /** More words that find it besides its title (never shown). */
  keywords?: string;
  run(dispatch: Dispatch<Action>, rpc: Pick<RpcClient, "call">): void;
}

/**
 * Connect your agents is Settings' "Connect all installed": it connects every agent on this PC that
 * isn't connected and opens Settings → Connected agents, where the progress and the result show.
 * With every agent on this PC connected it only opens that section.
 */
export const COMMANDS: Command[] = [
  {
    id: "manage-projects",
    title: "Manage projects",
    keywords: "restore projects",
    run: (dispatch) => dispatch({ type: "openSheet", sheet: "projects" }),
  },
  {
    id: "browse-memories",
    title: "All memories",
    keywords: "library",
    run: (dispatch) => dispatch({ type: "openSheet", sheet: "list" }),
  },
  {
    id: "browse-sessions",
    title: "All sessions",
    run: (dispatch) => dispatch({ type: "openSheet", sheet: "sessions" }),
  },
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
    id: "connect-agents",
    title: "Connect your agents",
    keywords: `connect ${CONNECT_CLIENTS.map((c) => `${AGENT_INFO[c].name} ${AGENT_INFO[c].keywords}`).join(" ")}`,
    run: (dispatch) =>
      connectAllAndShow(() => dispatch({ type: "openSheet", sheet: "settings", target: "agents" })),
  },
  {
    id: "tour",
    title: TOUR_COPY.command,
    keywords: TOUR_COPY.commandKeywords,
    run: (dispatch) => dispatch({ type: "startTour" }),
  },
];

/**
 * Every Settings section, by the id `openSheet("settings", id)` lands on, in the order the sheet
 * shows them, under the headings its index groups them by.
 */
export const SETTINGS: SettingEntry[] = [
  { section: "agents", title: "Connected agents", group: "Agents" },
  { section: "handoff-access", title: "Handoff permissions", group: "Agents" },
  { section: "appearance", title: "Appearance", group: "General" },
  { section: "summaries", title: "Summaries", group: "General" },
  { section: "background-work", title: "Background work", group: "General" },
  { section: "search-model", title: "Search model", group: "General" },
  { section: "conflicts", title: "Conflict detection", group: "General" },
  { section: "desktop-instructions", title: "Claude Desktop instructions", group: "Setup" },
  { section: "ignored-folders", title: "Ignored folders", group: "Setup" },
  { section: "import", title: "Import history", group: "Setup" },
  { section: "data-folder", title: "Data folder", group: "Your data" },
  { section: "backup", title: "Backup", group: "Your data" },
  { section: "outbound", title: "What leaves this PC", group: "Your data" },
  { section: "updates", title: "Updates", group: "App" },
  { section: "about", title: "About", group: "App" },
];
