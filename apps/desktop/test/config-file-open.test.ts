// Open the file (area 1, CF-7): the window may ask main to open one of Claude's own settings
// files, by name, and nothing else, so a path it was tricked into sending can't run a program.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const spies = vi.hoisted(() => ({ openPath: vi.fn(async () => "") }));
vi.mock("electron", () => ({ shell: { openPath: spies.openPath }, dialog: {} }));

import { isOpenableConfigFile, openConfigFile } from "../src/main/config-files";

const home = mkdtempSync(join(tmpdir(), "kepler-config-open-"));
const claude = join(home, ".claude");
const desktop = join(home, "Claude");
mkdirSync(claude, { recursive: true });
mkdirSync(desktop, { recursive: true });
mkdirSync(join(home, "settings.json.d"), { recursive: true });
const settings = join(claude, "settings.json");
const claudeJson = join(home, ".claude.json");
const desktopConfig = join(desktop, "claude_desktop_config.json");
for (const file of [settings, claudeJson, desktopConfig]) writeFileSync(file, "{,}");
writeFileSync(join(home, "run.cmd"), "echo no");
writeFileSync(join(home, "other.json"), "{}");
afterAll(() => rmSync(home, { recursive: true, force: true }));

beforeEach(() => {
  spies.openPath.mockReset();
  spies.openPath.mockResolvedValue("");
});

describe("Open the file", () => {
  it.each([
    ["Claude Code's settings file", settings],
    ["Claude Code's .claude.json", claudeJson],
    ["Claude Desktop's config", desktopConfig],
  ])("opens %s", async (_what, path) => {
    expect(isOpenableConfigFile(path)).toBe(true);
    await openConfigFile(path);
    expect(spies.openPath).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a program", join(home, "run.cmd")],
    ["another JSON file", join(home, "other.json")],
    ["a folder with a settings name", join(home, "settings.json.d")],
    ["a settings file that isn't there", join(home, "gone", "settings.json")],
    ["a network path", "//server/share/.claude/settings.json"],
    ["a relative path", ".claude/settings.json"],
    ["something that isn't a path", 42],
  ])("refuses %s", async (_what, path) => {
    expect(isOpenableConfigFile(path)).toBe(false);
    await expect(openConfigFile(path)).rejects.toThrow("That settings file isn't there any more.");
    expect(spies.openPath).not.toHaveBeenCalled();
  });

  it("says a plain sentence when Windows can't open it, not Windows' own text", async () => {
    spies.openPath.mockResolvedValue("Failed to open: SHELLEXECUTE error 1155");
    await expect(openConfigFile(settings)).rejects.toThrow("Windows couldn't open that file.");
  });
});
