// File helpers for documents. The file on disk is the document's current version.
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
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
