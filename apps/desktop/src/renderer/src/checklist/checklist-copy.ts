// Every word the Get started card says.
import { modifier } from "../data/platform";

export type ChecklistItemId = "connect" | "session" | "memory" | "search" | "planet";

export interface ChecklistItem {
  id: ChecklistItemId;
  /** The item's line. "Ctrl K" in it is drawn as a key cap. */
  text: string;
}

export const CHECKLIST_ITEMS: readonly ChecklistItem[] = [
  { id: "connect", text: "Connect an AI app" },
  { id: "session", text: "Start a session in an AI app" },
  { id: "memory", text: "Save your first memory" },
  { id: "search", text: `Search with ${modifier} K` },
  { id: "planet", text: "Open a project" },
];

export const CHECKLIST_COPY = {
  /** The card's name, and its heading until everything is done. */
  title: "Get started",
  allDone: "All done",
  allDoneLine: "Memento is set up. This card goes away on its own.",
  count: (n: number, of: number) => `${n} of ${of}`,
  show: "Show the list",
  hide: "Hide the list",
  dismiss: "Dismiss Get started",
  /** The toast after a dismiss, with Undo. */
  dismissed: "Hid Get started",
  /** Settings → About's row, while it is dismissed with something left. */
  settingsTitle: "Get started",
  settingsText: "The card of first things to do, at the bottom right of All projects.",
  settingsButton: "Show it again",
  shownAgain: "Get started is back on All projects.",
  /** Read before a ticked item's line. */
  done: "Done:",
  /** The key cap inside "Search with Ctrl K". */
  key: `${modifier} K`,
} as const;
