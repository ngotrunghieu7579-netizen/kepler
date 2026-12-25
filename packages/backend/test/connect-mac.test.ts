// Connecting on a Mac, exercised from any host: Claude Desktop's process (pgrep, osascript, open)
// through a fake runner, its config folder, the `claude` program a person picks, and the plan's
// hook commands. Nothing here starts a real program.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { desktopConfigCandidates, desktopPresence } from "../src/claude-paths.js";
import {
  claudeDesktopRunning,
  isClaudeDesktopExe,
  macDesktopProcessDeps,
  type RunProgram,
  realDesktopProcessDeps,
  restartClaudeDesktop,
} from "../src/connect/desktop-process.js";
import { isTemporaryMacApp, planChanges } from "../src/connect/plan.js";
import { setClaudePath } from "../src/ops-app-only/claude.js";
import * as platform from "../src/platform.js";
import { freshDataDir, freshStore } from "./helpers.js";

const DESKTOP = "/Applications/Claude.app/Contents/MacOS/Claude";

/** A fake Mac: Claude Desktop is running as `pids` until it is asked to quit, then `open` starts it. */
function fakeMac(pids: number[]) {
  let running = [...pids];
  const calls: string[] = [];
  const run: RunProgram = async (command, args) => {
    calls.push([command, ...args].join(" "));
    if (command === "pgrep") return running.map((p) => `${p}\n`).join("");
    if (command === "ps") return `${DESKTOP}\n`;
    if (command === "osascript") running = [];
    if (command === "open") running = [4242];
    return "";
  };
  return { run, calls };
}

describe("Claude Desktop's process on a Mac", () => {
  it("is Claude.app's own executable, never Claude Code's lower-case claude", () => {
    expect(isClaudeDesktopExe(DESKTOP, {}, "darwin")).toBe(true);
    expect(
      isClaudeDesktopExe("/Users/me/Applications/Claude.app/Contents/MacOS/Claude", {}, "darwin"),
    ).toBe(true);
    expect(isClaudeDesktopExe("/Users/me/.local/bin/claude", {}, "darwin")).toBe(false);
    expect(
      isClaudeDesktopExe(
        "/Applications/Claude.app/Contents/Frameworks/Claude Helper.app/Contents/MacOS/Claude Helper",
        {},
        "darwin",
      ),
    ).toBe(false);
  });

  it("finds it with pgrep -x Claude, quits it through osascript and starts it with open -a", async () => {
    const mac = fakeMac([101]);
    const deps = macDesktopProcessDeps(true, mac.run);
    expect(await claudeDesktopRunning(deps, {})).toBe(true);
    expect(await restartClaudeDesktop(deps, {}, { waitMs: 50, backMs: 50, pollMs: 1 })).toEqual({
      restarted: true,
    });
    expect(mac.calls).toContain("pgrep -x Claude");
    expect(mac.calls).toContain("ps -o comm= -p 101");
    expect(mac.calls).toContain('osascript -e quit app "Claude"');
    expect(mac.calls).toContain("open -a Claude");
  });

  it("does nothing when Desktop isn't running", async () => {
    const mac = fakeMac([]);
    const deps = macDesktopProcessDeps(true, mac.run);
    expect(await restartClaudeDesktop(deps, {})).toEqual({
      restarted: false,
      reason: "not_running",
    });
    expect(mac.calls.some((c) => c.startsWith("osascript") || c.startsWith("open"))).toBe(false);
  });

  it("never looks at or ends the real one from a development build or a sandbox", async () => {
    const mac = fakeMac([101]);
    const deps = macDesktopProcessDeps(false, mac.run);
    expect(await restartClaudeDesktop(deps, {})).toEqual({ restarted: false, reason: "refused" });
    expect(mac.calls).toEqual([]);
    // Without KEPLER_APP_EXE (a development build), or with Claude's folders redirected.
    expect(realDesktopProcessDeps({}, "darwin").refused).toBe(true);
    expect(
      realDesktopProcessDeps(
        {
          KEPLER_APP_EXE: "/Applications/Kepler.app/Contents/MacOS/Kepler",
          KEPLER_CLAUDE_HOME: "/tmp/x",
        },
        "darwin",
      ).refused,
    ).toBe(true);
  });
});

describe("Claude Desktop's config on a Mac", () => {
  it("is ~/Library/Application Support/Claude/claude_desktop_config.json", () => {
    const home = freshDataDir();
    const [only] = desktopConfigCandidates({}, home, "darwin");
    expect(only?.path.replaceAll("\\", "/")).toBe(
      `${home.replaceAll("\\", "/")}/Library/Application Support/Claude/claude_desktop_config.json`,
    );
    expect(only?.exists).toBe(false);
  });

  it("is offered once Desktop has made its folder, and used once the file is there", () => {
    using apps = vi.spyOn(platform, "claudeDesktopApps");
    apps.mockReturnValue([]);
    const home = freshDataDir();
    expect(desktopPresence({}, home, "darwin")).toMatchObject({ found: false, config: null });
    const support = join(home, "Library", "Application Support", "Claude");
    mkdirSync(support, { recursive: true });
    const created = desktopPresence({}, home, "darwin");
    expect(created.found).toBe(true);
    expect(created.createAt?.endsWith("claude_desktop_config.json")).toBe(true);
    writeFileSync(join(support, "claude_desktop_config.json"), "{}");
    expect(desktopPresence({}, home, "darwin").config).not.toBeNull();
  });
});

describe("connecting from a Mac", () => {
  it("writes POSIX hooks for the Mac app and the same MCP entry shape as Windows", () => {
    const root = freshDataDir();
    const claudeHome = join(root, ".claude");
    mkdirSync(claudeHome, { recursive: true });
    const changes = planChanges({
      client: "claude-code",
      action: "connect",
      keplerJs: "/Applications/Kepler.app/Contents/Resources/kepler/kepler.js",
      nodeExe: "/Applications/Kepler.app/Contents/MacOS/Kepler",
      electronAsNode: true,
      dataDir: "/Users/me/Kepler",
      env: { KEPLER_CLAUDE_HOME: claudeHome },
      platform: "darwin",
    });
    const plugin = changes.find((c) => c.kind === "plugin");
    const text = JSON.stringify(plugin);
    expect(text).toContain(
      "ELECTRON_RUN_AS_NODE=1 '/Applications/Kepler.app/Contents/MacOS/Kepler' '/Applications/Kepler.app/Contents/Resources/kepler/kepler.js' hook session-start --data-dir '/Users/me/Kepler'",
    );
  });

  it("knows a copy run from the disk image or a translocated folder", () => {
    expect(isTemporaryMacApp("/Volumes/Kepler/Kepler.app/Contents/MacOS/Kepler")).toBe(true);
    expect(
      isTemporaryMacApp(
        "/private/var/folders/a/AppTranslocation/X/d/Kepler.app/Contents/MacOS/Kepler",
      ),
    ).toBe(true);
    expect(isTemporaryMacApp("/Applications/Kepler.app/Contents/MacOS/Kepler")).toBe(false);
  });

  it("takes a chosen claude without an extension, and refuses claude.exe", async () => {
    const store = freshStore();
    const claude = join(store.dataDir, "claude");
    writeFileSync(claude, "");
    const version = async () => "2.1.336 (Claude Code)\n";
    await expect(
      setClaudePath(store, { path: claude }, version, "darwin"),
    ).resolves.toBeUndefined();
    const exe = join(store.dataDir, "claude.exe");
    writeFileSync(exe, "");
    await expect(setClaudePath(store, { path: exe }, version, "darwin")).rejects.toThrow(
      /Choose claude, the Claude Code program/,
    );
    await expect(setClaudePath(store, { path: claude }, version, "win32")).rejects.toThrow(
      /Choose claude\.exe/,
    );
  });
});
