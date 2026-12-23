// platform.ts answers for Windows and macOS from any host: every case names its platform.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findGitBash } from "../src/claude-paths.js";
import { keplerMcpEntry, pluginContentFor } from "../src/connect/claude-code.js";
import { connectWarnings } from "../src/connect/plan.js";
import { folderContains, normalizeFolder } from "../src/db/folders.js";
import {
  appExecutableBeside,
  claudeCodeLocations,
  claudeDesktopApps,
  claudeDesktopConfig,
  hookCommand,
  hookCommandParts,
  hookScriptOf,
  KEPLER_HOOK_PATTERN,
  pathKey,
  posixQuote,
  resourcesDir,
  shellWords,
  terminalName,
} from "../src/platform.js";
import { freshDataDir } from "./helpers.js";

const WIN = { platform: "win32" as const, home: "C:\\Users\\me" };
const MAC = { platform: "darwin" as const, home: "/Users/me" };

describe("the app's executable and its resources folder", () => {
  it("Windows: resources beside Kepler.exe", () => {
    const exe = "C:\\Users\\me\\AppData\\Local\\Programs\\Kepler\\Memento.exe";
    expect(resourcesDir("win32", exe)).toBe(
      "C:\\Users\\me\\AppData\\Local\\Programs\\Kepler\\resources",
    );
    expect(
      appExecutableBeside(
        "win32",
        "C:\\Users\\me\\AppData\\Local\\Programs\\Kepler\\resources\\kepler\\kepler.js",
      ),
    ).toBe(exe);
  });

  it("macOS: Contents/Resources beside Contents/MacOS", () => {
    const exe = "/Applications/Kepler.app/Contents/MacOS/Memento";
    expect(resourcesDir("darwin", exe)).toBe("/Applications/Kepler.app/Contents/Resources");
    expect(
      appExecutableBeside("darwin", "/Applications/Kepler.app/Contents/Resources/kepler/kepler.js"),
    ).toBe(exe);
  });
});

describe("where Claude Code and Claude Desktop live", () => {
  it("Windows: the native installer, winget, the local install and npm, in that order", () => {
    const env = {
      LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local",
      APPDATA: "C:\\Users\\me\\AppData\\Roaming",
      ProgramFiles: "C:\\Program Files",
    };
    expect(claudeCodeLocations({ ...WIN, env })).toEqual([
      "C:\\Users\\me\\.local\\bin\\claude.exe",
      "C:\\Users\\me\\AppData\\Local\\Microsoft\\WinGet\\Links\\claude.exe",
      "C:\\Program Files\\WinGet\\Links\\claude.exe",
      "C:\\Users\\me\\.claude\\local\\claude.exe",
      "C:\\Users\\me\\.claude\\local\\claude.cmd",
      "C:\\Users\\me\\AppData\\Roaming\\npm\\claude.cmd",
      "C:\\Program Files\\nodejs\\claude.cmd",
    ]);
    expect(claudeDesktopConfig({ ...WIN, env })).toBe(
      "C:\\Users\\me\\AppData\\Roaming\\Claude\\claude_desktop_config.json",
    );
    expect(claudeDesktopApps({ ...WIN, env })).toEqual([]);
  });

  it("macOS: the places a Dock-started app can't find on PATH", () => {
    expect(claudeCodeLocations({ ...MAC, env: {} })).toEqual([
      "/Users/me/.local/bin/claude",
      "/Users/me/.claude/local/claude",
      "/opt/homebrew/bin/claude",
      "/usr/local/bin/claude",
    ]);
    expect(claudeDesktopConfig({ ...MAC, env: {} })).toBe(
      "/Users/me/Library/Application Support/Claude/claude_desktop_config.json",
    );
    expect(claudeDesktopApps({ ...MAC, env: {} })).toEqual([
      "/Applications/Claude.app",
      "/Users/me/Applications/Claude.app",
    ]);
  });

  it("Linux is not supported yet: nothing is offered", () => {
    const linux = { platform: "linux" as const, home: "/home/me", env: {} };
    expect(claudeCodeLocations(linux)).toEqual([]);
    expect(claudeDesktopConfig(linux)).toBeNull();
  });
});

describe("hook commands", () => {
  it("Windows: exactly the string connected PCs already have (double quotes)", () => {
    // Golden: a changed string would make every connected PC see its plugin as out of date.
    expect(
      hookCommand("win32", {
        nodeExe: "C:\\Users\\me\\AppData\\Local\\Programs\\Kepler\\Kepler.exe",
        keplerJs: "C:\\Users\\me\\AppData\\Local\\Programs\\Kepler\\resources\\kepler\\kepler.js",
        sub: "session-start",
        dataDir: "C:\\Users\\me\\Kepler\\",
        electronAsNode: true,
      }),
    ).toBe(
      'ELECTRON_RUN_AS_NODE=1 "C:\\Users\\me\\AppData\\Local\\Programs\\Kepler\\Kepler.exe" "C:\\Users\\me\\AppData\\Local\\Programs\\Kepler\\resources\\kepler\\kepler.js" hook session-start --data-dir "C:\\Users\\me\\Kepler"',
    );
    expect(
      hookCommand("win32", {
        nodeExe: "C:\\node\\node.exe",
        keplerJs: "C:\\k\\kepler.js",
        sub: "session-end",
        dataDir: "C:\\d",
      }),
    ).toBe('"C:\\node\\node.exe" "C:\\k\\kepler.js" hook session-end --data-dir "C:\\d"');
  });

  it("Windows: a $ or backtick in a path reaches the program as it is", () => {
    for (const name of ["a$HOME b", "a`b", "o'neil $x"]) {
      const input = {
        nodeExe: `C:\\${name}\\Kepler.exe`,
        keplerJs: `C:\\${name}\\kepler.js`,
        sub: "session-start",
        dataDir: `C:\\${name}\\data`,
        electronAsNode: true,
      };
      const command = hookCommand("win32", input);
      expect(command).not.toContain('"'); // double quotes would let the shell expand it
      expect(KEPLER_HOOK_PATTERN.test(command)).toBe(true);
      expect(hookScriptOf(command)).toBe(input.keplerJs);
      expect(hookCommandParts(command)).toEqual({
        files: [input.nodeExe, input.keplerJs],
        dataDir: input.dataDir,
      });
    }
  });

  it.skipIf(process.platform !== "win32" || !findGitBash())(
    "Windows: Git Bash runs a hook whose folders hold a $ and a backtick",
    () => {
      const dir = join(freshDataDir(), "a$HOME `b");
      mkdirSync(dir);
      const keplerJs = join(dir, "kepler.js");
      writeFileSync(keplerJs, "process.stdout.write(process.argv.at(-1))");
      const command = hookCommand("win32", {
        nodeExe: process.execPath,
        keplerJs,
        sub: "session-start",
        dataDir: dir,
      });
      const ran = spawnSync(findGitBash() as string, ["-c", command], { encoding: "utf8" });
      expect(ran.stdout).toBe(dir);
    },
  );

  it("macOS: POSIX single quotes, a quote inside escaped", () => {
    expect(
      hookCommand("darwin", {
        nodeExe: "/Applications/Kepler.app/Contents/MacOS/Kepler",
        keplerJs: "/Applications/Kepler.app/Contents/Resources/kepler/kepler.js",
        sub: "session-start",
        dataDir: "/Users/me/Kepler/",
        electronAsNode: true,
      }),
    ).toBe(
      "ELECTRON_RUN_AS_NODE=1 '/Applications/Kepler.app/Contents/MacOS/Kepler' '/Applications/Kepler.app/Contents/Resources/kepler/kepler.js' hook session-start --data-dir '/Users/me/Kepler'",
    );
    expect(posixQuote("/Users/o'brien/Kepler $HOME")).toBe("'/Users/o'\\''brien/Kepler $HOME'");
  });

  it("Kepler's hooks are recognised, and their kepler.js read back, in both quotings", () => {
    const win = hookCommand("win32", {
      nodeExe: "C:\\K\\Kepler.exe",
      keplerJs: "C:\\K\\resources\\kepler\\kepler.js",
      sub: "session-start",
      dataDir: "C:\\d",
    });
    const mac = hookCommand("darwin", {
      nodeExe: "/A/Kepler.app/Contents/MacOS/Kepler",
      keplerJs: "/Users/o'brien/kepler.js",
      sub: "session-start",
      dataDir: "/d",
    });
    expect(KEPLER_HOOK_PATTERN.test(win)).toBe(true);
    expect(KEPLER_HOOK_PATTERN.test(mac)).toBe(true);
    expect(hookScriptOf(win)).toBe("C:\\K\\resources\\kepler\\kepler.js");
    expect(hookScriptOf(mac)).toBe("/Users/o'brien/kepler.js");
    expect(hookScriptOf("echo hi")).toBeNull();
  });

  it("the plugin's hooks follow the platform; the MCP entry is the same on both", () => {
    const base = {
      claudeHome: "/Users/me/.claude",
      nodeExe: "/Applications/Kepler.app/Contents/MacOS/Kepler",
      keplerJs: "/Applications/Kepler.app/Contents/Resources/kepler/kepler.js",
      dataDir: "/Users/me/Kepler",
      electronAsNode: true,
    };
    const mac = pluginContentFor({ ...base, platform: "darwin" });
    const start = (mac.hooks.SessionStart as { hooks: { command: string }[] }[])[0]?.hooks[0];
    expect(start?.command.startsWith("ELECTRON_RUN_AS_NODE=1 '/Applications/")).toBe(true);
    expect(keplerMcpEntry({ ...base, platform: "darwin" })).toEqual({
      type: "stdio",
      command: base.nodeExe,
      args: [base.keplerJs, "mcp"],
      env: {
        ELECTRON_RUN_AS_NODE: "1",
        KEPLER_DATA_DIR: base.dataDir,
        KEPLER_CLIENT: "claude-code",
      },
    });
  });
});

describe("reading a hook command back", () => {
  const mac = {
    nodeExe: "/Applications/Kepler.app/Contents/MacOS/Kepler",
    keplerJs: "/Applications/Kepler.app/Contents/Resources/kepler/kepler.js",
    sub: "session-start",
    dataDir: "/Users/o'neil/Kepler",
    electronAsNode: true,
  };

  it("splits words as sh does, quotes and escapes included", () => {
    expect(shellWords(`a 'b c' "d e" f\\ g 'it'\\''s'`)).toEqual([
      "a",
      "b c",
      "d e",
      "f g",
      "it's",
    ]);
  });

  it("gets the program, the script and the data folder from a Mac hook", () => {
    expect(hookCommandParts(hookCommand("darwin", mac))).toEqual({
      files: [mac.nodeExe, mac.keplerJs],
      dataDir: mac.dataDir,
    });
  });

  it("gets them from a Windows hook too", () => {
    const win = {
      nodeExe: "C:\\Program Files\\Kepler\\Kepler.exe",
      keplerJs: "C:\\Program Files\\Kepler\\resources\\kepler\\kepler.js",
      sub: "session-end",
      dataDir: "C:\\Users\\me\\Kepler",
      electronAsNode: true,
    };
    // Windows paths keep their backslashes: inside "…" a backslash is literal to Kepler's reader.
    const parts = hookCommandParts(hookCommand("win32", win));
    expect(parts.dataDir).toBe(win.dataDir);
    expect(parts.files).toEqual([win.nodeExe, win.keplerJs]);
  });
});

describe("folders and paths", () => {
  it("compares paths without case on Windows only", () => {
    expect(pathKey("win32", "C:\\Users\\Me")).toBe("c:\\users\\me");
    expect(pathKey("darwin", "/Users/Me")).toBe("/Users/Me");
  });

  it("normalizes a Mac project folder and matches folders inside it", () => {
    const { key, path } = normalizeFolder("/Users/me/Code/Kepler/", "darwin");
    expect(path).toBe("/Users/me/Code/Kepler");
    expect(folderContains(key, normalizeFolder("/Users/me/Code/Kepler/app", "darwin").key)).toBe(
      true,
    );
    expect(folderContains(key, normalizeFolder("/Users/me/Code/KeplerX", "darwin").key)).toBe(
      false,
    );
    expect(() => normalizeFolder("Users/me", "darwin")).toThrow(/absolute/);
    // A Windows path keeps Windows rules on any machine: its key describes itself.
    expect(normalizeFolder("C:\\Users\\Me\\", "darwin")).toEqual({
      key: "c:\\users\\me",
      path: "C:\\Users\\Me",
    });
  });

  it("still normalizes a Windows folder as before", () => {
    const { key, path } = normalizeFolder("C:\\Users\\Me\\Code\\", "win32");
    expect(path).toBe("C:\\Users\\Me\\Code");
    expect(key).toBe("c:\\users\\me\\code");
    expect(folderContains(key, "c:\\users\\me\\code\\app")).toBe(true);
    expect(() => normalizeFolder("/Users/me", "win32")).toThrow(/absolute/);
  });

  it("names the terminal a person types commands in", () => {
    expect(terminalName("win32")).toBe("PowerShell");
    expect(terminalName("darwin")).toBe("Terminal");
  });
});

describe("connect warnings on a Mac", () => {
  it("warns when Kepler runs from the disk image or a translocated copy", () => {
    const warn = (exe: string) => connectWarnings("claude-desktop", "connect", {}, "darwin", exe);
    expect(warn("/Volumes/Kepler 1.0/Kepler.app/Contents/MacOS/Kepler")).toHaveLength(1);
    expect(
      warn("/private/var/folders/x/AppTranslocation/ABC/d/Kepler.app/Contents/MacOS/Kepler"),
    ).toHaveLength(1);
    expect(warn("/Applications/Kepler.app/Contents/MacOS/Kepler")).toEqual([]);
    // A development run uses Node, not the app: nothing to say.
    expect(warn("/opt/homebrew/bin/node")).toEqual([]);
    expect(connectWarnings("claude-code", "connect", {}, "darwin")).toEqual([]);
  });
});
