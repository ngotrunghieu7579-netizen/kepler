// The words that differ between Windows and a Mac. The preload says which this is
// (window.kepler.platform); without a bridge (tests, the browser preview) it is Windows, as before.

export type Platform = "win32" | "darwin";

export function currentPlatform(): Platform {
  const value = typeof window === "undefined" ? undefined : window.kepler?.platform;
  // The isolated dev bridge has no Electron preload. Opt in before shortcuts initialise.
  if (
    !value &&
    import.meta.env.VITE_KEPLER_BRIDGE &&
    new URLSearchParams(location.search).get("platform") === "darwin"
  )
    return "darwin";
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

const isMac = currentPlatform() === "darwin";
export const modifier = isMac ? "⌘" : "Ctrl";

export function ariaShortcut(key: string) {
  return `${isMac ? "Meta" : "Control"}+${key}`;
}

// Keep Ctrl available on Mac, including trackpad pinch events reported as Ctrl+wheel.
export function shortcutHeld(event: { ctrlKey: boolean; metaKey: boolean }) {
  return event.metaKey ? !event.ctrlKey && isMac : event.ctrlKey;
}
