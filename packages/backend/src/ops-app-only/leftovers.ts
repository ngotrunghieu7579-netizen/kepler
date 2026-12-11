// Files a host or worker killed mid-operation leaves behind (G-29): a backup's .partial copy (one
// full database each) and the summarizer's per-run config files. The host removes them when it
// starts, once they are a day old, so nothing still in use is touched.
import { readdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";

const MAX_AGE_MS = 24 * 3_600_000;

const LEFTOVERS: { dir: string; name: RegExp }[] = [
  { dir: "backups", name: /^kepler-.+\.db\.partial$/ },
  { dir: "summarizer", name: /^(mcp|settings)-.+\.json$/ },
];

/** Removes leftovers older than a day. Never throws. Returns how many files it removed. */
export function removeLeftovers(dataDir: string, now: Date = new Date()): number {
  let removed = 0;
  for (const { dir, name } of LEFTOVERS) {
    let names: string[];
    try {
      names = readdirSync(join(dataDir, dir));
    } catch {
      continue; // no such folder
    }
    for (const file of names) {
      if (!name.test(file)) continue;
      const path = join(dataDir, dir, file);
      try {
        if (now.getTime() - statSync(path).mtimeMs < MAX_AGE_MS) continue;
        unlinkSync(path);
        removed++;
      } catch {
        // Gone already, or in use: the next start tries again.
      }
    }
  }
  return removed;
}
