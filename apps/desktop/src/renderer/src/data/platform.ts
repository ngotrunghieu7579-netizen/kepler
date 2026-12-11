// The words that differ between Windows and a Mac. The preload says which this is
// (window.kepler.platform); without a bridge (tests, the browser preview) it is Windows, as before.

export type Platform = "win32" | "darwin";

export function currentPlatform(): Platform {
  const value = typeof window === "undefined" ? undefined : window.kepler?.platform;
  return value === "darwin" ? "darwin" : "win32";
}

export interface PlatformWords {
  /** "this PC" or "this Mac". */
  machine: string;
  /** Claude Code's program as a person finds it: claude.exe, or plain claude on a Mac. */
  claudeProgram: string;
  /** Where Claude Code's installer puts it, from the user folder. */
  claudeFolder: string;
  /** The app that shows folders. */
  fileManager: string;
  /** The app a person types commands in. */
  terminal: string;
}

export function platformWords(platform: Platform = currentPlatform()): PlatformWords {
  return platform === "darwin"
    ? {
        machine: "this Mac",
        claudeProgram: "claude",
        claudeFolder: ".local/bin",
        fileManager: "Finder",
        terminal: "Terminal",
      }
    : {
        machine: "this PC",
        claudeProgram: "claude.exe",
        claudeFolder: ".local\\bin",
        fileManager: "Explorer",
        terminal: "PowerShell",
      };
}
