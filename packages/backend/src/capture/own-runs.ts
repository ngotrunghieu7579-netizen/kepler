// The folders Memento's own AI runs work in. A session started there is Memento talking to itself:
// it is never captured or summarized, or summaries would loop. The user's own work elsewhere in
// the data folder is a session like any other.
import { join } from "node:path";
import { aiRunDir } from "../ai/claude-code.js";
import { folderContains, normalizeFolder } from "../db/folders.js";

/** True when `cwd` is one of those folders or inside one. Case-insensitive on Windows. */
export function isOwnRun(cwd: string | null | undefined, dataDir: string): boolean {
  if (!cwd) return false;
  // "summarizer" and "skill-review" are where older versions ran.
  const folders = [join(dataDir, "summarizer"), join(dataDir, "skill-review"), aiRunDir(dataDir)];
  try {
    const key = normalizeFolder(cwd).key;
    return folders.some((f) => folderContains(normalizeFolder(f).key, key));
  } catch {
    return false; // a relative cwd or an odd data folder: not ours to skip
  }
}
