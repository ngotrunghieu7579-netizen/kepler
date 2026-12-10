import { existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { claudeProjectsDir, resolveClaudeBin } from "../src/claude-paths.js";
import { openStore } from "../src/db/open.js";
import { runKepler } from "./cli.js";
import { freshDataDir } from "./helpers.js";

const insideTmp = (p: string): boolean => {
  const rel = relative(tmpdir(), p);
  return !rel.startsWith("..") && !isAbsolute(rel);
};

describe("test environment (final review, Important 2)", () => {
  it("points the Claude files, the claude program and the Desktop config at nothing real", () => {
    expect(insideTmp(claudeProjectsDir())).toBe(true);
    expect(readdirSync(process.env.KEPLER_CLAUDE_HOME as string)).toEqual([]);
    expect(existsSync(process.env.KEPLER_CLAUDE_BIN as string)).toBe(false);
    expect(resolveClaudeBin(process.env, {}, () => ["C:\realclaude.exe"])).toBe(null);
    expect(insideTmp(process.env.KEPLER_DESKTOP_CONFIG as string)).toBe(true);
  });

  it("a worker started without any override sweeps an empty Claude home, not ~/.claude/projects", () => {
    const dir = freshDataDir();
    const r = runKepler(["worker", "--drain"], { dataDir: dir });
    expect(r.code).toBe(0);
    const store = openStore({ dataDir: dir });
    try {
      const sessions = store.db.prepare("select count(*) as n from session").get() as { n: number };
      const jobs = store.db.prepare("select count(*) as n from job").get() as { n: number };
      expect(sessions.n).toBe(0);
      expect(jobs.n).toBe(0);
    } finally {
      store.close();
    }
    expect(
      existsSync(join(dir, "transcripts")) ? readdirSync(join(dir, "transcripts")) : [],
    ).toEqual([]);
  });
});
