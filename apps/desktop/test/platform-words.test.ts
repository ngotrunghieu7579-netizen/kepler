// The words that differ between Windows and a Mac, and that the copy follows the preload's platform.
import { afterEach, describe, expect, it, vi } from "vitest";
import { currentPlatform, platformWords } from "../src/renderer/src/data/platform";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("platform words", () => {
  it("Windows: this PC, claude.exe, Explorer, PowerShell", () => {
    expect(platformWords("win32")).toEqual({
      machine: "this PC",
      claudeProgram: "claude.exe",
      claudeFolder: ".local\\bin",
      fileManager: "Explorer",
      terminal: "PowerShell",
    });
  });

  it("macOS: this Mac, claude, Finder, Terminal", () => {
    expect(platformWords("darwin")).toEqual({
      machine: "this Mac",
      claudeProgram: "claude",
      claudeFolder: ".local/bin",
      fileManager: "Finder",
      terminal: "Terminal",
    });
  });

  it("reads the preload's platform, and counts a missing bridge as Windows", () => {
    vi.stubGlobal("window", { kepler: { platform: "darwin" } });
    expect(currentPlatform()).toBe("darwin");
    vi.stubGlobal("window", {});
    expect(currentPlatform()).toBe("win32");
  });

  it("the connect copy says Mac words on a Mac", async () => {
    vi.stubGlobal("window", { kepler: { platform: "darwin" } });
    const copy = await import("../src/renderer/src/data/connect-copy");
    expect(copy.ACTION_LABELS.locate_claude).toBe("Locate claude…");
    expect(copy.SECTION_TEXT.codeMissing).toContain("this Mac");
    expect(copy.SECTION_TEXT.notHere).toBe("Not on this Mac.");
  });

  it("first-run and Settings copy say Mac words on a Mac", async () => {
    vi.stubGlobal("window", { kepler: { platform: "darwin" } });
    const firstRun = await import("../src/renderer/src/first-run/first-run-copy");
    expect(firstRun.WELCOME_COPY.sub).toContain("stored on this Mac.");
    expect(firstRun.SUMMARIES_COPY.locate).toBe("Locate claude…");
    const settings = await import("../src/renderer/src/sheets/settings/settings-copy");
    expect(settings.SUMMARIES_COPY.locateButton).toBe("Locate claude…");
  });
});
