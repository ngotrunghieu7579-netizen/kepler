// Open the file (area 1, CF-7): when one of Claude's settings files can't be read, the window
// offers to open it. Only those files, by name, are ever opened, so a path the renderer was
// tricked into sending can't run a program.
import { realpathSync, statSync } from "node:fs";
import { basename, isAbsolute } from "node:path";
import { shell } from "electron";
import { isNetworkPath } from "./folders";

/**
 * The files a connect failure or warning can name for Open the file: Claude Desktop's config,
 * Claude Code's settings.json and its .claude.json (connect/apply.ts readJsonObject's callers).
 */
const CONFIG_FILE_NAMES = new Set(["claude_desktop_config.json", "settings.json", ".claude.json"]);

/** An existing local file with one of those names. Links are followed before the check. */
export function isOpenableConfigFile(path: unknown): path is string {
  if (typeof path !== "string" || path === "" || isNetworkPath(path) || !isAbsolute(path)) {
    return false;
  }
  try {
    const real = realpathSync(path);
    if (isNetworkPath(real)) return false;
    return CONFIG_FILE_NAMES.has(basename(real).toLowerCase()) && statSync(real).isFile();
  } catch {
    return false;
  }
}

/** Opens the file in the program Windows uses for it. Throws, with a sentence for the person, when it can't. */
export async function openConfigFile(path: unknown): Promise<void> {
  if (!isOpenableConfigFile(path)) throw new Error("That settings file isn't there any more.");
  // Windows' own reason (an error number) means nothing to the person.
  const failure = await shell.openPath(realpathSync(path));
  if (failure) {
    throw new Error("Windows couldn't open that file.");
  }
}
