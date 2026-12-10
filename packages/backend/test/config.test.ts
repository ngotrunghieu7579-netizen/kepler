import { mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  claudeHome,
  claudeProjectsDir,
  desktopConfigCandidates,
  findClaudePath,
  knownClaudeLocations,
  resolveClaudeBin,
} from "../src/claude-paths.js";
import { readConfig, writeBackupConfig, writeSummarizerModel } from "../src/config.js";
import { freshDataDir } from "./helpers.js";

const FAKE_HOME = join(tmpdir(), "fake", "claude");
const FAKE_USER = join(tmpdir(), "fake-user");
const FAKE_CMD = join(tmpdir(), "fake", "cmd.exe");

const DEFAULTS = {
  model: "haiku",
  idleHours: 2,
  maxChars: 400_000,
  backlogGapSeconds: 120,
  timeoutMs: 600_000,
};

describe("readConfig", () => {
  it("gives the defaults when there is no file", () => {
    expect(readConfig(freshDataDir())).toEqual({
      summarizer: DEFAULTS,
      backups: { daily: true, keep: 7 },
    });
  });

  it("applies a partial override and keeps the other defaults", () => {
    const dir = freshDataDir();
    writeFileSync(
      join(dir, "config.json"),
      JSON.stringify({
        summarizer: { model: "sonnet", idleHours: 0.5, claudePath: "C:/x/claude.exe" },
      }),
    );
    expect(readConfig(dir).summarizer).toEqual({
      ...DEFAULTS,
      model: "sonnet",
      idleHours: 0.5,
      claudePath: "C:/x/claude.exe",
    });
  });

  it("ignores values of the wrong type or out of range", () => {
    const dir = freshDataDir();
    writeFileSync(
      join(dir, "config.json"),
      JSON.stringify({
        summarizer: { model: 7, idleHours: -1, maxChars: "big", timeoutMs: 0, claudePath: "" },
      }),
    );
    expect(readConfig(dir).summarizer).toEqual(DEFAULTS);
  });

  it("gives the defaults for broken JSON and logs it", () => {
    const dir = freshDataDir();
    writeFileSync(join(dir, "config.json"), "{ not json");
    expect(readConfig(dir)).toEqual({ summarizer: DEFAULTS, backups: { daily: true, keep: 7 } });
    expect(readFileSync(join(dir, "logs", "config.log"), "utf8")).toMatch(/config\.json/);
  });

  it("gives the defaults for JSON that is not an object", () => {
    const dir = freshDataDir();
    writeFileSync(join(dir, "config.json"), "[1,2]");
    expect(readConfig(dir)).toEqual({ summarizer: DEFAULTS, backups: { daily: true, keep: 7 } });
  });
});

describe("claude home", () => {
  it("uses KEPLER_CLAUDE_HOME, else ~/.claude", () => {
    expect(claudeHome({ KEPLER_CLAUDE_HOME: FAKE_HOME })).toBe(FAKE_HOME);
    expect(claudeHome({ USERPROFILE: FAKE_USER, HOME: FAKE_USER })).toBe(
      join(FAKE_USER, ".claude"),
    );
    expect(claudeProjectsDir({ KEPLER_CLAUDE_HOME: FAKE_HOME })).toBe(join(FAKE_HOME, "projects"));
  });
});

describe("resolveClaudeBin", () => {
  const dir = freshDataDir();
  const exe = join(dir, "claude.exe");
  const cmd = join(dir, "claude.cmd");
  const mjs = join(dir, "fake-claude.mjs");
  for (const f of [exe, cmd, mjs]) writeFileSync(f, "");
  const noWhere = () => [];
  const cfg = (claudePath?: string) => ({ ...DEFAULTS, ...(claudePath ? { claudePath } : {}) });

  it("spawns an .exe directly", () => {
    expect(resolveClaudeBin({ KEPLER_CLAUDE_BIN: exe }, cfg(), noWhere)).toEqual({
      command: exe,
      prefixArgs: [],
    });
  });

  it("runs a .cmd through cmd.exe /d /s /c", () => {
    expect(resolveClaudeBin({ KEPLER_CLAUDE_BIN: cmd, ComSpec: FAKE_CMD }, cfg(), noWhere)).toEqual(
      {
        command: FAKE_CMD,
        prefixArgs: ["/d", "/s", "/c", cmd],
      },
    );
    expect(resolveClaudeBin({ KEPLER_CLAUDE_BIN: cmd }, cfg(), noWhere)?.command).toBe("cmd.exe");
  });

  it("runs an .mjs through the current node", () => {
    expect(resolveClaudeBin({ KEPLER_CLAUDE_BIN: mjs }, cfg(), noWhere)).toEqual({
      command: process.execPath,
      prefixArgs: [mjs],
    });
  });

  it("tries KEPLER_CLAUDE_BIN, then the config, then where", () => {
    expect(resolveClaudeBin({ KEPLER_CLAUDE_BIN: exe }, cfg(mjs), () => [cmd])?.command).toBe(exe);
    expect(resolveClaudeBin({}, cfg(mjs), () => [cmd])?.command).toBe(process.execPath);
    expect(resolveClaudeBin({}, cfg(), () => [cmd, exe])?.command).toBe(exe);
  });

  it("prefers the first .exe, then .cmd, among several `where` lines", () => {
    expect(resolveClaudeBin({}, cfg(), () => [cmd, mjs, exe])?.command).toBe(exe);
    expect(resolveClaudeBin({}, cfg(), () => [mjs, cmd])?.prefixArgs).toEqual([
      "/d",
      "/s",
      "/c",
      cmd,
    ]);
  });

  it("skips a missing config path and falls back to where", () => {
    expect(resolveClaudeBin({}, cfg(join(dir, "gone2.exe")), () => [exe])?.command).toBe(exe);
  });

  it("treats KEPLER_CLAUDE_BIN as authoritative: set but missing means null, never the real claude", () => {
    const where = () => [exe];
    expect(
      resolveClaudeBin({ KEPLER_CLAUDE_BIN: join(dir, "gone.exe") }, cfg(exe), where),
    ).toBeNull();
    // An empty value counts as unset.
    expect(resolveClaudeBin({ KEPLER_CLAUDE_BIN: "  " }, cfg(), where)?.command).toBe(exe);
  });

  it("returns null when nothing is found", () => {
    expect(resolveClaudeBin({}, cfg(), noWhere)).toBeNull();
  });

  it("does not throw when where fails", () => {
    expect(
      resolveClaudeBin({}, cfg(), () => {
        throw new Error("boom");
      }),
    ).toBeNull();
  });
});

describe("knownClaudeLocations (Claude Code not on PATH)", () => {
  const put = (file: string) => {
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, "");
    return file;
  };

  it("finds nothing in an empty environment, so tests never see this PC", () => {
    expect(knownClaudeLocations({})).toEqual([]);
  });

  it("finds the native installer's, winget's and npm's copies, in that order", () => {
    const root = freshDataDir();
    const env = {
      USERPROFILE: join(root, "user"),
      LOCALAPPDATA: join(root, "local"),
      APPDATA: join(root, "roaming"),
    };
    expect(knownClaudeLocations(env)).toEqual([]);
    const npm = put(join(env.APPDATA, "npm", "claude.cmd"));
    const winget = put(join(env.LOCALAPPDATA, "Microsoft", "WinGet", "Links", "claude.exe"));
    const native = put(join(env.USERPROFILE, ".local", "bin", "claude.exe"));
    expect(knownClaudeLocations(env)).toEqual([native, winget, npm]);
  });

  it("finds the newest copy inside Claude Desktop (MSIX and classic)", () => {
    const root = freshDataDir();
    const env = { LOCALAPPDATA: join(root, "local"), APPDATA: join(root, "roaming") };
    const msix = join(env.LOCALAPPDATA, "Claude-Data", "claude_abc", "claude-code");
    put(join(msix, "2.1.99", "aaa", "claude.exe"));
    const newest = put(join(msix, "2.1.336", "d582", "claude.exe"));
    mkdirSync(join(msix, "2.1.400"), { recursive: true }); // an unfinished download: no exe
    const classic = put(join(env.APPDATA, "Claude", "claude-code", "2.0.1", "claude.exe"));
    expect(knownClaudeLocations(env)).toEqual([newest, classic]);
  });

  it("is the last resort: after KEPLER_CLAUDE_BIN, the chosen path and `where`", () => {
    const root = freshDataDir();
    const env = { USERPROFILE: join(root, "user") };
    const native = put(join(env.USERPROFILE, ".local", "bin", "claude.exe"));
    const onPath = put(join(root, "path", "claude.exe"));
    const chosen = put(join(root, "chosen", "claude.exe"));
    const none = () => [];
    expect(findClaudePath(env, {}, none)).toBe(native);
    expect(findClaudePath(env, {}, () => [onPath])).toBe(onPath);
    expect(findClaudePath(env, { claudePath: chosen }, () => [onPath])).toBe(chosen);
    // KEPLER_CLAUDE_BIN stays authoritative: missing means none, never the installed one.
    expect(
      findClaudePath({ ...env, KEPLER_CLAUDE_BIN: join(root, "gone.exe") }, {}, none),
    ).toBeNull();
    expect(resolveClaudeBin(env, {}, none)?.command).toBe(native);
  });
});

describe("desktopConfigCandidates", () => {
  function touch(file: string, mtimeSec: number): void {
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, "{}");
    utimesSync(file, mtimeSec, mtimeSec);
  }

  it("lists existing configs newest first, then the rest in the fixed order", () => {
    const root = join(tmpdir(), `kepler-desktop-${Date.now()}`);
    const local = join(root, "Local");
    const roaming = join(root, "Roaming");
    const live = join(local, "Claude-Data", "claude_abc", "claude_desktop_config.json");
    const pkg = join(
      local,
      "Packages",
      "Claude_xyz",
      "LocalCache",
      "Roaming",
      "Claude",
      "claude_desktop_config.json",
    );
    const plain = join(roaming, "Claude", "claude_desktop_config.json");
    touch(live, 1_000);
    touch(pkg, 3_000);
    touch(plain, 2_000);
    // A Claude-Data folder with no config file yet.
    mkdirSync(join(local, "Claude-Data", "claude_empty"), { recursive: true });

    const found = desktopConfigCandidates({ LOCALAPPDATA: local, APPDATA: roaming });
    expect(found.map((c) => c.path)).toEqual([
      pkg,
      plain,
      live,
      join(local, "Claude-Data", "claude_empty", "claude_desktop_config.json"),
    ]);
    expect(found.map((c) => c.exists)).toEqual([true, true, true, false]);
    expect(found[0]?.mtimeMs).toBe(3_000_000);
    expect(found[3]?.mtimeMs).toBeNull();
  });

  it("offers the %APPDATA% path even when nothing exists", () => {
    const root = join(tmpdir(), `kepler-desktop-none-${Date.now()}`);
    const found = desktopConfigCandidates({
      LOCALAPPDATA: join(root, "Local"),
      APPDATA: join(root, "Roaming"),
    });
    expect(found).toEqual([
      {
        path: join(root, "Roaming", "Claude", "claude_desktop_config.json"),
        exists: false,
        mtimeMs: null,
      },
    ]);
  });

  it("uses only KEPLER_DESKTOP_CONFIG when it is set", () => {
    const file = join(freshDataDir(), "d.json");
    expect(desktopConfigCandidates({ KEPLER_DESKTOP_CONFIG: file, APPDATA: "nope" })).toEqual([
      { path: file, exists: false, mtimeMs: null },
    ]);
  });
});

describe("config writers (R25: a config.json that is not a JSON object is never replaced)", () => {
  const file = (dir: string) => join(dir, "config.json");

  it("writeBackupConfig refuses broken JSON and JSON that is not an object, and leaves the file as it was", () => {
    for (const text of ['{ "summarizer": { "claudePath": "C:/x/claude.exe" ', "[1,2]", "null"]) {
      const dir = freshDataDir();
      writeFileSync(file(dir), text);
      expect(() => writeBackupConfig(dir, { keep: 3 })).toThrow(/config\.json/);
      expect(readFileSync(file(dir), "utf8")).toBe(text);
    }
  });

  it("writeBackupConfig creates a missing file", () => {
    const dir = join(freshDataDir(), "new");
    expect(writeBackupConfig(dir, { keep: 3 })).toEqual({ daily: true, keep: 3 });
    expect(JSON.parse(readFileSync(file(dir), "utf8"))).toEqual({
      backups: { daily: true, keep: 3 },
    });
  });

  it("writeSummarizerModel changes only summarizer.model and keeps every other key", () => {
    const dir = freshDataDir();
    writeFileSync(
      file(dir),
      JSON.stringify({
        appearance: "dark",
        summarizer: { claudePath: "C:/x/claude.exe", idleHours: 3 },
        backups: { keep: 2 },
      }),
    );
    writeSummarizerModel(dir, "sonnet");
    expect(JSON.parse(readFileSync(file(dir), "utf8"))).toEqual({
      appearance: "dark",
      summarizer: { claudePath: "C:/x/claude.exe", idleHours: 3, model: "sonnet" },
      backups: { keep: 2 },
    });
    expect(readConfig(dir).summarizer.model).toBe("sonnet");
  });

  it("writeSummarizerModel refuses a config.json that is not an object", () => {
    const dir = freshDataDir();
    writeFileSync(file(dir), "{ not json");
    expect(() => writeSummarizerModel(dir, "sonnet")).toThrow(/config\.json/);
    expect(readFileSync(file(dir), "utf8")).toBe("{ not json");
  });
});
