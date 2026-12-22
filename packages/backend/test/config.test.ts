import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  claudeHome,
  claudeJsonFile,
  claudeProjectsDir,
  desktopConfigCandidates,
  findClaude,
  findClaudePath,
  knownClaudeLocations,
  locateClaude,
  resolveClaudeBin,
} from "../src/claude-paths.js";
import { readConfig, writeAiConfig, writeBackupConfig } from "../src/config.js";
import { appendLog } from "../src/logs.js";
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

const AI_DEFAULTS = {
  provider: "claude-code",
  model: "haiku",
  upkeep: null,
  callsPerDay: 200,
};

const SKILL_DEFAULTS = { haikuReview: true, reviewsPerDay: 30 };

describe("readConfig", () => {
  it("gives the defaults when there is no file", () => {
    expect(readConfig(freshDataDir())).toEqual({
      ai: AI_DEFAULTS,
      summarizer: DEFAULTS,
      backups: { daily: true, keep: 7 },
      skills: SKILL_DEFAULTS,
      topics: { agentsMayCreate: false },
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
    expect(readConfig(dir)).toEqual({
      ai: AI_DEFAULTS,
      summarizer: DEFAULTS,
      backups: { daily: true, keep: 7 },
      skills: SKILL_DEFAULTS,
      topics: { agentsMayCreate: false },
    });
    expect(readFileSync(join(dir, "logs", "config.log"), "utf8")).toMatch(/config\.json/);
  });

  it("logs a broken config once, however often it is read (G-30)", () => {
    const dir = freshDataDir();
    writeFileSync(join(dir, "config.json"), "{ not json");
    for (let i = 0; i < 5; i++) readConfig(dir);
    const lines = readFileSync(join(dir, "logs", "config.log"), "utf8")
      .trim()
      .split("\n");
    expect(lines).toHaveLength(1);
  });

  it("lets agents create topics only for a real true (issue #28)", () => {
    const dir = freshDataDir();
    for (const [value, expected] of [
      [true, true],
      ["true", false],
      [1, false],
      [undefined, false],
    ] as const) {
      writeFileSync(
        join(dir, "config.json"),
        JSON.stringify({ topics: { agentsMayCreate: value } }),
      );
      expect(readConfig(dir).topics.agentsMayCreate).toBe(expected);
    }
  });

  it("gives the defaults for JSON that is not an object", () => {
    const dir = freshDataDir();
    writeFileSync(join(dir, "config.json"), "[1,2]");
    expect(readConfig(dir)).toEqual({
      ai: AI_DEFAULTS,
      summarizer: DEFAULTS,
      backups: { daily: true, keep: 7 },
      skills: SKILL_DEFAULTS,
      topics: { agentsMayCreate: false },
    });
  });
});

describe("writeAiConfig", () => {
  it("another provider gets its own default model and has not been agreed to", () => {
    const dir = freshDataDir();
    writeAiConfig(dir, { upkeep: "claude-code" });
    expect(readConfig(dir).ai.upkeep).toBe("claude-code");
    expect(writeAiConfig(dir, { provider: "openai" })).toMatchObject({
      provider: "openai",
      model: "gpt-6-luna",
      upkeep: null,
    });
  });
});

describe("claude home", () => {
  it("uses KEPLER_CLAUDE_HOME, else ~/.claude", () => {
    expect(claudeHome({ KEPLER_CLAUDE_HOME: FAKE_HOME })).toBe(FAKE_HOME);
    expect(claudeHome({}, FAKE_USER)).toBe(join(FAKE_USER, ".claude"));
    expect(claudeProjectsDir({ KEPLER_CLAUDE_HOME: FAKE_HOME })).toBe(join(FAKE_HOME, "projects"));
  });

  it("honours CLAUDE_CONFIG_DIR, with .claude.json inside it, below KEPLER_CLAUDE_HOME (CF-4, CF-44)", () => {
    const user = {};
    const moved = join(FAKE_USER, "claude-config");
    expect(claudeHome({ ...user, CLAUDE_CONFIG_DIR: moved })).toBe(moved);
    expect(claudeProjectsDir({ ...user, CLAUDE_CONFIG_DIR: moved })).toBe(join(moved, "projects"));
    expect(claudeJsonFile({ ...user, CLAUDE_CONFIG_DIR: moved })).toBe(join(moved, ".claude.json"));
    expect(claudeJsonFile(user, FAKE_USER)).toBe(join(FAKE_USER, ".claude.json"));
    // A sandbox: `claude` gets KEPLER_CLAUDE_HOME as CLAUDE_CONFIG_DIR, so .claude.json is inside it too.
    expect(claudeHome({ ...user, CLAUDE_CONFIG_DIR: moved, KEPLER_CLAUDE_HOME: FAKE_HOME })).toBe(
      FAKE_HOME,
    );
    expect(claudeJsonFile({ ...user, KEPLER_CLAUDE_HOME: FAKE_HOME })).toBe(
      join(FAKE_HOME, ".claude.json"),
    );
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

  it("never runs a .cmd through cmd.exe: one it can't read to a program counts as not found", () => {
    expect(
      resolveClaudeBin({ KEPLER_CLAUDE_BIN: cmd, ComSpec: FAKE_CMD }, cfg(), noWhere),
    ).toBeNull();
    expect(resolveClaudeBin({}, cfg(), () => [cmd])).toBeNull();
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

  it("prefers the first .exe among several `where` lines, then a script", () => {
    expect(resolveClaudeBin({}, cfg(), () => [cmd, mjs, exe])?.command).toBe(exe);
    expect(resolveClaudeBin({}, cfg(), () => [mjs, cmd])?.prefixArgs).toEqual([mjs]);
  });

  it("merges `where` with the usual install places: a native claude.exe beats npm's .cmd on PATH", () => {
    const native = join(freshDataDir(), "claude.exe");
    writeFileSync(native, "");
    expect(
      findClaude(
        {},
        cfg(),
        () => [cmd],
        () => [native],
      )?.path,
    ).toBe(native);
  });

  describe.runIf(process.platform === "win32")(
    "an npm .cmd shim, in a folder with a space (CF-1)",
    () => {
      /** npm's own shim text for a package whose bin is `target` (relative to the shim's folder). */
      const npmShim = (target: string) =>
        [
          "@ECHO off",
          "GOTO start",
          ":find_dp0",
          "SET dp0=%~dp0",
          "EXIT /b",
          ":start",
          "SETLOCAL",
          "CALL :find_dp0",
          "",
          'IF EXIST "%dp0%\\node.exe" (',
          '  SET "_prog=%dp0%\\node.exe"',
          ") ELSE (",
          '  SET "_prog=node"',
          "  SET PATHEXT=%PATHEXT:;.JS;=;%",
          ")",
          "",
          `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${target}" %*`,
          "",
        ].join("\r\n");
      const npmDir = () => {
        const dir = join(freshDataDir(), "John Smith", "AppData", "Roaming", "npm");
        mkdirSync(join(dir, "node_modules", "@anthropic-ai", "claude-code", "bin"), {
          recursive: true,
        });
        return dir;
      };

      it("runs the claude.exe it wraps, directly", () => {
        const dir = npmDir();
        const target = join(
          dir,
          "node_modules",
          "@anthropic-ai",
          "claude-code",
          "bin",
          "claude.exe",
        );
        writeFileSync(target, "");
        const shim = join(dir, "claude.cmd");
        writeFileSync(shim, npmShim("node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"));
        expect(
          findClaude(
            {},
            cfg(),
            () => [shim],
            () => [],
          ),
        ).toEqual({
          path: shim,
          shim,
          source: "found",
          bin: { command: target, prefixArgs: [] },
        });
      });

      it("runs the cli.js it wraps with the node beside it, else the one on PATH, else this runtime", () => {
        const dir = npmDir();
        const cli = join(dir, "node_modules", "@anthropic-ai", "claude-code", "cli.js");
        writeFileSync(cli, "");
        const shim = join(dir, "claude.cmd");
        writeFileSync(shim, npmShim("node_modules\\@anthropic-ai\\claude-code\\cli.js"));
        // No node anywhere: this process's own runtime.
        expect(resolveClaudeBin({ KEPLER_CLAUDE_BIN: shim, PATH: "" }, cfg(), noWhere)).toEqual({
          command: process.execPath,
          prefixArgs: [cli],
        });
        const pathDir = join(freshDataDir(), "node dir");
        mkdirSync(pathDir);
        writeFileSync(join(pathDir, "node.exe"), "");
        expect(
          resolveClaudeBin({ KEPLER_CLAUDE_BIN: shim, PATH: pathDir }, cfg(), noWhere),
        ).toEqual({
          command: join(pathDir, "node.exe"),
          prefixArgs: [cli],
        });
        writeFileSync(join(dir, "node.exe"), "");
        expect(
          resolveClaudeBin({ KEPLER_CLAUDE_BIN: shim, PATH: pathDir }, cfg(), noWhere),
        ).toEqual({
          command: join(dir, "node.exe"),
          prefixArgs: [cli],
        });
      });

      it("really runs: `claude plugin …` arguments with spaces reach the program whole", async () => {
        const dir = npmDir();
        const cli = join(dir, "node_modules", "@anthropic-ai", "claude-code", "cli.js");
        writeFileSync(cli, "process.stdout.write(JSON.stringify(process.argv.slice(2)));");
        const shim = join(dir, "claude.cmd");
        writeFileSync(shim, npmShim("node_modules\\@anthropic-ai\\claude-code\\cli.js"));
        const loc = await locateClaude({ KEPLER_CLAUDE_BIN: shim, PATH: "" }, cfg());
        if (!loc) throw new Error("not found");
        const args = ["plugin", "marketplace", "add", join(dir, "a folder", "claude-plugin")];
        const out = execFileSync(loc.bin.command, [...loc.bin.prefixArgs, ...args], {
          encoding: "utf8",
          env: { ...process.env, ...loc.bin.env },
        });
        expect(JSON.parse(out)).toEqual(args);
      });
    },
  );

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

  it("finds nothing in an empty home and environment, so tests never see this PC", () => {
    expect(knownClaudeLocations({}, freshDataDir())).toEqual([]);
  });

  it.runIf(process.platform === "win32")(
    "finds the native installer's, winget's and npm's copies, in that order",
    () => {
      const root = freshDataDir();
      const home = join(root, "user");
      const env = { LOCALAPPDATA: join(root, "local"), APPDATA: join(root, "roaming") };
      expect(knownClaudeLocations(env, home)).toEqual([]);
      const npm = put(join(env.APPDATA, "npm", "claude.cmd"));
      const winget = put(join(env.LOCALAPPDATA, "Microsoft", "WinGet", "Links", "claude.exe"));
      const native = put(join(home, ".local", "bin", "claude.exe"));
      expect(knownClaudeLocations(env, home)).toEqual([native, winget, npm]);
    },
  );

  it.runIf(process.platform === "darwin")(
    "finds the native installer's and the older local install's copies on a Mac",
    () => {
      const home = join(freshDataDir(), "user");
      expect(knownClaudeLocations({}, home)).toEqual([]);
      const local = put(join(home, ".claude", "local", "claude"));
      const native = put(join(home, ".local", "bin", "claude"));
      expect(knownClaudeLocations({}, home)).toEqual([native, local]);
    },
  );

  it.runIf(process.platform === "win32")(
    "finds the newest copy inside Claude Desktop (MSIX and classic)",
    () => {
      const root = freshDataDir();
      const env = { LOCALAPPDATA: join(root, "local"), APPDATA: join(root, "roaming") };
      const msix = join(env.LOCALAPPDATA, "Claude-Data", "claude_abc", "claude-code");
      put(join(msix, "2.1.99", "aaa", "claude.exe"));
      const newest = put(join(msix, "2.1.336", "d582", "claude.exe"));
      mkdirSync(join(msix, "2.1.400"), { recursive: true }); // an unfinished download: no exe
      const classic = put(join(env.APPDATA, "Claude", "claude-code", "2.0.1", "claude.exe"));
      expect(knownClaudeLocations(env, freshDataDir())).toEqual([newest, classic]);
    },
  );

  it("is the last resort: after KEPLER_CLAUDE_BIN, the chosen path and `where`", () => {
    const root = freshDataDir();
    const home = join(root, "user");
    const env = {};
    const exe = process.platform === "win32" ? "claude.exe" : "claude";
    const native = put(join(home, ".local", "bin", exe));
    const onPath = put(join(root, "path", exe));
    const chosen = put(join(root, "chosen", exe));
    const none = () => [];
    const known = (e: Record<string, string | undefined>) => knownClaudeLocations(e, home);
    expect(findClaudePath(env, {}, none, known)).toBe(native);
    expect(findClaudePath(env, {}, () => [onPath], known)).toBe(onPath);
    expect(findClaudePath(env, { claudePath: chosen }, () => [onPath], known)).toBe(chosen);
    // KEPLER_CLAUDE_BIN stays authoritative: missing means none, never the installed one.
    expect(
      findClaudePath({ ...env, KEPLER_CLAUDE_BIN: join(root, "gone.exe") }, {}, none, known),
    ).toBeNull();
    expect(resolveClaudeBin(env, {}, none, known)?.command).toBe(native);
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

    const found = desktopConfigCandidates({ LOCALAPPDATA: local, APPDATA: roaming }, root, "win32");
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
    const found = desktopConfigCandidates(
      { LOCALAPPDATA: join(root, "Local"), APPDATA: join(root, "Roaming") },
      root,
      "win32",
    );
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
      // Only the file's name, never the full path under the person's user folder.
      expect(() => writeBackupConfig(dir, { keep: 3 })).not.toThrow(dir);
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
});

describe("log files (G-30)", () => {
  it("a log past 1 MB moves aside as app.log does, so the last three files are kept", () => {
    const dir = freshDataDir();
    const logs = join(dir, "logs");
    const file = join(logs, "network.log");
    mkdirSync(logs, { recursive: true });
    writeFileSync(file, "x".repeat(1_100_000));
    writeFileSync(join(logs, "network.1.log"), "older");
    writeFileSync(join(logs, "network.2.log"), "the oldest");
    appendLog(dir, "network.log", "new line");
    expect(readFileSync(file, "utf8")).toMatch(/^\d{4}-\S+ new line\n$/);
    expect(statSync(join(logs, "network.1.log")).size).toBe(1_100_000);
    expect(readFileSync(join(logs, "network.2.log"), "utf8")).toBe("older");
    expect(readdirSync(logs).sort()).toEqual(["network.1.log", "network.2.log", "network.log"]);
    appendLog(dir, "network.log", "another");
    expect(readFileSync(file, "utf8").trim().split("\n")).toHaveLength(2);
  });
});
