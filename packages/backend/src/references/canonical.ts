// Whether a local path names its file directly: no junction, symbolic link or other redirect on
// the way (final review I3). A grant covers a path as written, so a path that resolves elsewhere is
// treated as outside every grant. `relative`, not string equality, so the letter case or an 8.3
// short name on Windows doesn't refuse a legitimate path. Throws when the path does not exist.
// A leaf: Handoffs and memory references both use it.
import { lstatSync, realpathSync } from "node:fs";
import { dirname, relative } from "node:path";

// macOS exposes temporary files through /var and /tmp. Accept only the
// exact system mapping, never a further redirect within an approved path.
export function macSystemPath(path: string): string {
  return process.platform === "darwin" &&
    /^\/(var|tmp)\//.test(path) &&
    !path.split("/").includes("..")
    ? `/private${path}`
    : path;
}

export function canonicalFile(path: string): boolean {
  const actual = realpathSync.native(path);
  return relative(path, actual) === "" || actual === macSystemPath(path);
}

/**
 * Whether the folders above a path are reached directly: the nearest one that exists must be
 * canonical. Checked before anything is said about the path itself, so a path through a junction
 * or link tells nothing about what lies behind it, not even whether it exists or is a folder.
 * A junction that leads nowhere counts as a redirect too.
 */
export function canonicalFolder(path: string): boolean {
  for (let dir = dirname(path); ; ) {
    let exists = true;
    try {
      lstatSync(dir);
    } catch {
      exists = false;
    }
    if (exists) {
      try {
        return canonicalFile(dir);
      } catch {
        return false;
      }
    }
    const up = dirname(dir);
    if (up === dir) return false;
    dir = up;
  }
}
