// The folder actions the window may ask of the shell: pick a folder to link, show a linked folder
// in Explorer, and pick claude.exe when Kepler cannot find Claude Code. Nothing else is opened: no
// URLs, no files, no programs.
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { type BrowserWindow, dialog, shell } from "electron";

/**
 * A network or device path: one that starts with two slashes or two backslashes (a UNC share,
 * or the long-path and device prefixes). Windows connects to the server just to look at one,
 * and may send the user's credentials with it, so these are refused before the file system is
 * touched.
 */
export function isNetworkPath(path: string): boolean {
  return /^[\\/]{2}/.test(path);
}

/** An absolute, local path that is a folder on disk right now. A file would be run, not shown. */
export function isOpenableFolder(path: unknown): path is string {
  if (typeof path !== "string" || path === "" || isNetworkPath(path) || !isAbsolute(path)) {
    return false;
  }
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** What the folder is for: linking it to a project, or exporting everything into it. */
export type FolderPurpose = "link" | "export";

const PICKERS: Record<FolderPurpose, { title: string; network: string }> = {
  link: {
    title: "Link a folder",
    network: "Network folders can't be linked. Pick a folder on this computer.",
  },
  export: {
    title: "Export into a folder",
    network: "Memento doesn't export to network folders. Pick a folder on this computer.",
  },
};

export function isFolderPurpose(value: unknown): value is FolderPurpose {
  return value === "link" || value === "export";
}

/** The folder the person picked, or null if they cancelled. Throws, with a sentence, for a network folder. */
export async function pickFolder(
  win: BrowserWindow | null,
  purpose: FolderPurpose = "link",
): Promise<string | null> {
  const picker = PICKERS[purpose];
  const options = {
    title: picker.title,
    properties: ["openDirectory" as const, "createDirectory" as const],
  };
  const result = win
    ? await dialog.showOpenDialog(win, options)
    : await dialog.showOpenDialog(options);
  const picked = result.canceled ? null : (result.filePaths[0] ?? null);
  if (picked !== null && isNetworkPath(picked)) throw new Error(picker.network);
  return picked;
}

/**
 * Opens a file picker for `claude.exe`, for a PC where Kepler can't find Claude Code by itself. The
 * chosen file, or null if cancelled. The back end checks it again before remembering it.
 */
export async function pickClaudeExe(win: BrowserWindow | null): Promise<string | null> {
  const mac = process.platform === "darwin";
  const options = {
    title: mac ? "Locate Claude Code (claude)" : "Locate Claude Code (claude.exe)",
    defaultPath: join(homedir(), ".local", "bin"),
    // On a Mac the program has no extension, so there is nothing to filter by.
    filters: mac ? [] : [{ name: "Claude Code", extensions: ["exe"] }],
    properties: ["openFile" as const, ...(mac ? (["showHiddenFiles"] as const) : [])],
  };
  const result = win
    ? await dialog.showOpenDialog(win, options)
    : await dialog.showOpenDialog(options);
  const picked = result.canceled ? null : (result.filePaths[0] ?? null);
  if (picked !== null && isNetworkPath(picked))
    throw new Error(`Choose a ${mac ? "claude" : "claude.exe"} on this computer.`);
  return picked;
}

/** Shows a folder in Explorer. Throws, with a sentence for the person, when it isn't a local folder. */
export async function openFolder(path: unknown): Promise<void> {
  if (typeof path === "string" && isNetworkPath(path)) {
    throw new Error("Network folders can't be opened from here.");
  }
  if (!isOpenableFolder(path)) throw new Error("That folder isn't there any more.");
  const failure = await shell.openPath(path);
  if (failure) throw new Error(failure);
}
