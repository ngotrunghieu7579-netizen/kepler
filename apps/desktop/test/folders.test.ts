import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const spies = vi.hoisted(() => ({
  statSync: vi.fn(),
  openPath: vi.fn(async () => ""),
  showOpenDialog: vi.fn(),
}));

// The checks touch Electron only to open a dialog or Explorer; here both are spies.
vi.mock("electron", () => ({
  dialog: { showOpenDialog: spies.showOpenDialog },
  shell: { openPath: spies.openPath },
}));
// Real file system, but watched: a network path must never reach it.
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  spies.statSync.mockImplementation(actual.statSync);
  return { ...actual, statSync: spies.statSync };
});

import { isNetworkPath, isOpenableFolder, openFolder, pickFolder } from "../src/main/folders";

const NETWORK_PATHS = [
  String.raw`\\server\share\project`,
  "//server/share/project",
  String.raw`\\?\C:\Work\thesis`,
  String.raw`\\.\pipe\something`,
  String.raw`\/server/share`,
];

describe("which paths the window may open in Explorer", () => {
  const dir = mkdtempSync(join(tmpdir(), "kepler-folders-"));
  const file = join(dir, "a.txt");
  writeFileSync(file, "x");

  beforeEach(() => {
    spies.statSync.mockClear();
    spies.openPath.mockClear();
    spies.showOpenDialog.mockReset();
  });

  it("accepts a folder that exists", () => {
    expect(isOpenableFolder(dir)).toBe(true);
  });

  it("refuses a file, a missing folder, a relative path, an empty value and a URL", () => {
    expect(isOpenableFolder(file)).toBe(false);
    expect(isOpenableFolder(join(dir, "gone"))).toBe(false);
    expect(isOpenableFolder("notes")).toBe(false);
    expect(isOpenableFolder("")).toBe(false);
    expect(isOpenableFolder("https://example.com")).toBe(false);
    expect(isOpenableFolder(42)).toBe(false);
  });

  it("recognises UNC, long-path and device paths, and not local ones", () => {
    for (const path of NETWORK_PATHS) expect(isNetworkPath(path), path).toBe(true);
    for (const path of [dir, String.raw`C:\Work\thesis`, "C:/Work/thesis", "notes"]) {
      expect(isNetworkPath(path), path).toBe(false);
    }
  });

  it("refuses network paths without touching the file system", () => {
    for (const path of NETWORK_PATHS) expect(isOpenableFolder(path), path).toBe(false);
    expect(spies.statSync).not.toHaveBeenCalled();
  });

  it("openFolder says why it won't open a network path, and never asks the shell", async () => {
    for (const path of NETWORK_PATHS) {
      await expect(openFolder(path), path).rejects.toThrow("Network folders can't be opened");
    }
    expect(spies.statSync).not.toHaveBeenCalled();
    expect(spies.openPath).not.toHaveBeenCalled();
  });

  it("openFolder opens a local folder and refuses a file", async () => {
    await openFolder(dir);
    expect(spies.openPath).toHaveBeenCalledWith(dir);
    await expect(openFolder(file)).rejects.toThrow("isn't there any more");
  });

  it("pickFolder returns the chosen folder, null on cancel, and refuses a network folder", async () => {
    spies.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [dir] });
    expect(await pickFolder(null)).toBe(dir);
    spies.showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] });
    expect(await pickFolder(null)).toBeNull();
    spies.showOpenDialog.mockResolvedValueOnce({
      canceled: false,
      filePaths: [String.raw`\\server\share`],
    });
    await expect(pickFolder(null)).rejects.toThrow("Network folders can't be linked");
  });

  it("pickFolder for an export says so in the dialog and refuses a network folder too", async () => {
    spies.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [dir] });
    expect(await pickFolder(null, "export")).toBe(dir);
    expect(spies.showOpenDialog).toHaveBeenLastCalledWith(
      expect.objectContaining({ title: "Export into a folder" }),
    );
    spies.showOpenDialog.mockResolvedValueOnce({
      canceled: false,
      filePaths: [String.raw`\\server\share`],
    });
    await expect(pickFolder(null, "export")).rejects.toThrow("Pick a folder on this computer");
  });
});
