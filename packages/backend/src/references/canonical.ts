// Whether a local path names its file directly: no junction, symbolic link or other redirect on
// the way (final review I3). A grant covers a path as written, so a path that resolves elsewhere is
// treated as outside every grant. `relative`, not string equality, so the letter case or an 8.3
// short name on Windows doesn't refuse a legitimate path. Throws when the path does not exist.
// A leaf: Handoffs and memory references both use it.
import { realpathSync } from "node:fs";
import { relative } from "node:path";

// macOS exposes temporary files through /var and /tmp. Accept only the
// exact system mapping, never a further redirect within an approved path.
export function canonicalFile(path: string): boolean {
  const actual = realpathSync.native(path);
  return (
    relative(path, actual) === "" ||
    (process.platform === "darwin" && /^\/(var|tmp)\//.test(path) && actual === `/private${path}`)
  );
}
