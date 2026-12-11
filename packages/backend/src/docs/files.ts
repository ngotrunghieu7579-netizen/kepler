// File helpers for documents. The file on disk is the document's current version.
import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

export function hashText(s: string): string {
  return createHash("sha256").update(s, "utf8").digest("hex");
}

/** Writes a temp file in the same folder, then renames it over the target. */
export function writeFileAtomic(abs: string, content: string): void {
  const dir = dirname(abs);
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.${basename(abs)}.${randomUUID()}.tmp`);
  try {
    writeFileSync(tmp, content, "utf8");
    renameSync(tmp, abs);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

export function readFileIfExists(abs: string): string | null {
  try {
    return readFileSync(abs, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

/**
 * Renames a file or folder, creating the destination's parent folders. A rename that only
 * changes case goes through a temporary name so Windows applies the new case.
 */
export function movePath(from: string, to: string): void {
  mkdirSync(dirname(to), { recursive: true });
  if (from !== to && from.toLowerCase() === to.toLowerCase()) {
    const tmp = join(dirname(to), `.${basename(to)}.${randomUUID()}.tmp`);
    renameSync(from, tmp);
    renameSync(tmp, to);
    return;
  }
  renameSync(from, to);
}

export function pathExists(abs: string): boolean {
  return existsSync(abs);
}

/**
 * Why `rel` (a '/'-separated path under `dir`) can't be written as a document or made a folder:
 * one of its parent parts is a file, or the path itself is the other kind. Null when it can. The
 * sentence names only the relative path, never the data folder.
 */
export function pathBlocker(dir: string, rel: string, as: "document" | "folder"): string | null {
  const parts = rel.split("/");
  for (let i = 0; i < parts.length; i++) {
    const sub = parts.slice(0, i + 1).join("/");
    const stat = statSync(join(dir, ...parts.slice(0, i + 1)), { throwIfNoEntry: false });
    if (!stat) return null; // nothing there yet: the rest is created as needed
    const last = i === parts.length - 1;
    if (!last && !stat.isDirectory())
      return `"${sub}" is a document, so it can't hold other documents. Pick another path.`;
    if (last && as === "document" && stat.isDirectory())
      return `"${sub}" is a folder, so it can't be written as a document. Pick another path.`;
    if (last && as === "folder" && !stat.isDirectory())
      return `"${sub}" is a document, not a folder. Pick another path.`;
  }
  return null;
}

/** A file-system error as one sentence about `rel`, without the absolute path (B-11). */
export function fsErrorText(error: unknown, rel: string): string | null {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  switch (code) {
    case "ENOTDIR":
    case "EEXIST":
      return `A part of "${rel}" is a document, not a folder, so it can't hold other documents. Pick another path.`;
    case "EISDIR":
      return `"${rel}" is a folder, so it can't be read or written as a document. Pick another path.`;
    case "EPERM":
    case "EACCES":
    case "EBUSY":
      return `"${rel}" can't be changed right now: another program may have it open. Close it and try again.`;
    case "ENAMETOOLONG":
      return `"${rel}" makes a path too long for Windows. Pick a shorter path.`;
    default:
      return null;
  }
}
