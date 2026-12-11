// G-29: files a killed host or worker leaves behind are removed at the next host start.
import { existsSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { removeLeftovers } from "../src/ops-app-only/leftovers.js";
import { freshDataDir } from "./helpers.js";

describe("removeLeftovers (G-29)", () => {
  it("removes a day-old partial backup and summarizer run files, and keeps the rest", () => {
    const dataDir = freshDataDir();
    const backups = join(dataDir, "backups");
    const summarizer = join(dataDir, "summarizer");
    mkdirSync(backups, { recursive: true });
    mkdirSync(summarizer, { recursive: true });
    const now = new Date("2026-12-09T12:00:00Z");
    const old = new Date(now.getTime() - 25 * 3_600_000);
    const file = (dir: string, name: string, at: Date) => {
      const path = join(dir, name);
      writeFileSync(path, "x");
      utimesSync(path, at, at);
      return path;
    };
    const stale = [
      file(backups, "kepler-20261208-110000-000.db.partial", old),
      file(summarizer, "mcp-s1-123-1-ab.json", old),
      file(summarizer, "settings-s1-123-1-ab.json", old),
    ];
    const kept = [
      file(backups, "kepler-20261209-115900-000.db.partial", now), // a backup being made now
      file(backups, "kepler-20261208-110000-000.db", old), // a real backup
      file(summarizer, "mcp-s2-123-1-cd.json", now), // a summary running now
      file(summarizer, "notes.json", old), // not Kepler's run file
    ];
    expect(removeLeftovers(dataDir, now)).toBe(3);
    for (const p of stale) expect(existsSync(p)).toBe(false);
    for (const p of kept) expect(existsSync(p)).toBe(true);
  });

  it("does nothing in a data folder without those folders", () => {
    expect(removeLeftovers(freshDataDir())).toBe(0);
  });
});
