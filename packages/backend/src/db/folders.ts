// Folder keys and cwd matching. Plain functions, no zod and no ops/: the hook fast path uses this.
import path from "node:path";
import { KeplerError } from "../errors.js";
import type { Db } from "./connection.js";

const WINDOWS_PATH = /^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/]+[\\/]+[^\\/]+)/;

/**
 * A folder's display path and its key for comparing. The path's own shape decides the rules: a
 * drive letter or a UNC share is a Windows path (on any machine, so a key always describes itself);
 * a path from `/` is a macOS path, taken everywhere but on Windows, which refuses it as before.
 * Keys are lower case on both: NTFS and APFS (as macOS formats it) ignore case.
 */
export function normalizeFolder(
  input: string,
  platform: NodeJS.Platform = process.platform,
): { key: string; path: string } {
  if (platform !== "win32" && !WINDOWS_PATH.test(input)) {
    if (!input.startsWith("/")) {
      throw new KeplerError(
        "invalid",
        `"${input}" is not an absolute folder path. Start with a slash (/Users/…).`,
      );
    }
    const resolved = path.posix.resolve(input);
    const display = resolved.length > 1 ? resolved.replace(/\/+$/, "") : resolved;
    return { key: display.toLowerCase(), path: display };
  }
  if (!WINDOWS_PATH.test(input)) {
    throw new KeplerError(
      "invalid",
      `"${input}" is not an absolute folder path. Start with a drive letter (C:) or a UNC share (two slashes, server, share).`,
    );
  }
  const resolved = path.win32.resolve(input);
  const display =
    resolved.length > path.win32.parse(resolved).root.length
      ? resolved.replace(/[\\/]+$/, "")
      : resolved;
  return { key: display.toLowerCase(), path: display };
}

/** True when child is the same folder as parent or inside it. Both are keys (either platform's). */
export function folderContains(parentKey: string, childKey: string): boolean {
  if (childKey === parentKey) return true;
  const sep = parentKey.startsWith("/") ? "/" : "\\";
  const prefix = parentKey.endsWith(sep) ? parentKey : `${parentKey}${sep}`;
  return childKey.startsWith(prefix);
}

/**
 * The project whose linked folder holds cwd (longest match wins, archived projects are skipped),
 * or {ignored: true} when an ignored folder is longer than any such match, or null.
 */
export function matchProjectForCwd(
  db: Db,
  cwd: string,
): { projectId: string } | { ignored: true } | null {
  const { key } = normalizeFolder(cwd);
  const linked = db
    .prepare(
      `select pp.key, pp.project_id from project_path pp
       join project p on p.id = pp.project_id where p.archived = 0`,
    )
    .all() as { key: string; project_id: string }[];
  const ignored = db.prepare("select key from ignored_path").all() as { key: string }[];

  let best: { len: number; projectId: string } | null = null;
  for (const r of linked) {
    if (folderContains(r.key, key) && (!best || r.key.length > best.len)) {
      best = { len: r.key.length, projectId: r.project_id };
    }
  }
  const longestIgnored = Math.max(
    -1,
    ...ignored.filter((r) => folderContains(r.key, key)).map((r) => r.key.length),
  );
  if (longestIgnored > (best?.len ?? -1)) return { ignored: true };
  return best ? { projectId: best.projectId } : null;
}
