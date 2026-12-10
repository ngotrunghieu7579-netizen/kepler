// Checks for values that arrive from outside (hook input, transcript file names, database
// rows) before they become a file name or a path under the data folder. Plain `node:path`
// only, so the hooks can use it.
import { resolve, sep } from "node:path";

/** Claude Code's session ids are UUIDs; anything with a separator, a dot or odd characters is not one. */
const SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/;

export function isValidSessionId(id: unknown): id is string {
  return typeof id === "string" && SESSION_ID.test(id);
}

/**
 * `relative` resolved under `dataDir`, or null when it would land outside it (`..`, an absolute
 * path to elsewhere). Case-insensitive on Windows.
 */
export function resolveInsideDataDir(dataDir: string, relative: string): string | null {
  return resolveInside(dataDir, relative);
}

/** `target` (relative to `rootDir`, or absolute) resolved, or null when it is not strictly inside `rootDir`. */
export function resolveInside(rootDir: string, target: string): string | null {
  const root = resolve(rootDir);
  const resolved = resolve(root, target);
  const fold = (p: string) => (process.platform === "win32" ? p.toLowerCase() : p);
  return fold(resolved).startsWith(fold(root.endsWith(sep) ? root : root + sep)) ? resolved : null;
}
