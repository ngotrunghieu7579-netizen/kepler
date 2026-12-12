/** The space's quality tier (space spec §11). */
type GraphicsQuality = "auto" | "high" | "balanced" | "low";

interface AppInfo {
  /** From package.json. */
  version: string;
  dataDir: string;
  logsDir: string;
}

interface Window {
  /** Exposed by the preload: the settings the app owns, where things are, and the folder actions. */
  kepler: {
    /** The OS: "win32" or "darwin". Missing in tests and the browser preview (counted as Windows). */
    platform?: string;
    getGraphicsQuality(): Promise<GraphicsQuality>;
    /** Rejects, with a sentence to show, when config.json can't be written. */
    setGraphicsQuality(value: GraphicsQuality): Promise<void>;
    /** Whether the anonymous daily usage count is on. Missing in tests that don't give it. */
    getUsagePing?(): Promise<boolean>;
    /** Rejects, with a sentence to show, when config.json can't be written. */
    setUsagePing?(enabled: boolean): Promise<void>;
    /** Whether first-run setup was finished or skipped. */
    getFirstRunDone(): Promise<boolean>;
    /** Records that setup is over. Rejects, with a sentence to show, when config.json can't be written. */
    setFirstRunDone(): Promise<void>;
    appInfo(): Promise<AppInfo>;
    /** Opens the folder picker, titled for linking (the default) or exporting. The chosen folder, or null if cancelled. */
    pickFolder(purpose?: "link" | "export"): Promise<string | null>;
    pickClaudeExe(): Promise<string | null>;
    /** Shows a folder in Explorer. Rejects, with a sentence to show, when it isn't a folder. */
    openFolder(path: string): Promise<void>;
    /** Opens a project document in the system's editor for Markdown. Rejects, with a sentence to show, for anything else. */
    openDocument(path: string): Promise<void>;
    /** Opens one of Claude's settings files (claude_desktop_config.json, settings.json, .claude.json). Rejects, with a sentence to show, for anything else. */
    openConfigFile?(path: string): Promise<void>;
    /** The back end's state (main/host.ts HostState). */
    hostState?(): Promise<import("./recovery/host-state").HostState>;
    onHostState?(listener: (state: import("./recovery/host-state").HostState) => void): () => void;
    retryHost?(): Promise<void>;
    copyDiagnostics?(extra?: string): Promise<void>;
    reloadWindow?(): Promise<void>;
    /** In-app updates (main/updates.ts). A development build answers with status "unavailable". */
    updates?: {
      get(): Promise<import("../../shared/updates").UpdateSnapshot>;
      /** Checks now. Rejects, with a sentence to show, only when main can't be asked. */
      check(): Promise<import("../../shared/updates").UpdateSnapshot>;
      dismiss(): Promise<void>;
      restart(): Promise<void>;
      /** macOS: opens the new version's release page in the browser. */
      download?(): Promise<void>;
      onChange(
        callback: (snapshot: import("../../shared/updates").UpdateSnapshot) => void,
      ): () => void;
    };
  };
}

interface ImportMetaEnv {
  /** Dev only: where scripts/dev-bridge.mjs listens, when the renderer runs in a plain browser tab. */
  readonly VITE_KEPLER_BRIDGE?: string;
}
