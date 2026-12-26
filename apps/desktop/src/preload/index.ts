// The preload exposes the port handshake and the shell actions: settings the app owns, where
// things are on disk, two folder actions, and in-app updates.
import { contextBridge, type IpcRendererEvent, ipcRenderer } from "electron";
import type {
  AlertRequest,
  MenuCommand,
  MenuRequest,
  SearchEvent,
  SearchRequest,
  SystemColors,
} from "../shared/native";
import type { PanelPlace } from "../shared/panels";
import type { UpdateSnapshot } from "../shared/updates";

// contextBridge can't pass a MessagePort, so forward it to the page with window.postMessage.
ipcRenderer.on("kepler:port", (event) => {
  window.postMessage("kepler:port", "*", event.ports);
});

/** Electron wraps a handler's error message in "Error invoking remote method ..."; the window shows just the sentence. */
function sentence(error: unknown): never {
  const text = error instanceof Error ? error.message : String(error);
  throw new Error(text.replace(/^Error invoking remote method '[^']*': (Error: )?/, ""));
}

type GraphicsQuality = "auto" | "high" | "balanced" | "low";

interface Onboarding {
  setupFinishedAt?: string;
  checklistDismissed?: boolean;
  checklistTicks?: string[];
}

contextBridge.exposeInMainWorld("kepler", {
  /** "win32" or "darwin": the renderer says PowerShell or Terminal, claude.exe or claude, and so on. */
  platform: process.platform,
  getSystemColors: (): Promise<SystemColors | null> => ipcRenderer.invoke("kepler:system-colors"),
  onSystemColors: (listener: (colors: SystemColors) => void) => {
    const handler = (_event: unknown, colors: SystemColors) => listener(colors);
    ipcRenderer.on("kepler:system-colors", handler);
    return () => {
      ipcRenderer.off("kepler:system-colors", handler);
    };
  },
  setSearch: (request: SearchRequest): Promise<boolean> =>
    ipcRenderer.invoke("kepler:search", request),
  onSearch: (listener: (event: SearchEvent) => void) => {
    const handler = (_event: unknown, event: SearchEvent) => listener(event);
    ipcRenderer.on("kepler:search", handler);
    return () => {
      ipcRenderer.off("kepler:search", handler);
    };
  },
  applyAppearance: (theme: string, scale: number) =>
    ipcRenderer.send("kepler:appearance", theme, scale),
  /** macOS: opens a system menu. Resolves with the id of the row chosen, or null. */
  popupMenu: (request: MenuRequest): Promise<string | null> =>
    ipcRenderer.invoke("kepler:menu", request).catch(sentence),
  /** macOS: a system alert on the window. Resolves with the index of the button pressed. */
  showAlert: (request: AlertRequest): Promise<number> =>
    ipcRenderer.invoke("kepler:alert", request).catch(sentence),
  /** macOS: the palette window itself lost focus, including while editing in AppKit. */
  onPaletteBlur: (listener: () => void) => {
    const handler = () => listener();
    ipcRenderer.on("kepler:palette-blur", handler);
    return () => {
      ipcRenderer.off("kepler:palette-blur", handler);
    };
  },
  /** macOS: moves, shows or hides one of the panel windows the page opened. */
  placePanel: (place: PanelPlace): Promise<void> => ipcRenderer.invoke("kepler:panel", place),
  /** macOS: brings the main window in front of Settings. */
  focusMain: (): Promise<void> => ipcRenderer.invoke("kepler:focus"),
  /** macOS: a command chosen in the menu bar. Returns an unsubscribe function. */
  onCommand: (listener: (command: MenuCommand) => void): (() => void) => {
    const handler = (_event: unknown, command: MenuCommand) => listener(command);
    ipcRenderer.on("kepler:command", handler);
    return () => ipcRenderer.off("kepler:command", handler);
  },
  getGraphicsQuality: (): Promise<GraphicsQuality> => ipcRenderer.invoke("kepler:graphics:get"),
  setGraphicsQuality: (value: GraphicsQuality): Promise<void> =>
    ipcRenderer.invoke("kepler:graphics:set", value).catch(sentence),
  /** Whether the anonymous daily usage count is on (off by default). */
  getUsagePing: (): Promise<boolean> => ipcRenderer.invoke("kepler:usage-ping:get"),
  /** Turns the usage count on or off. Rejects, with a sentence, when config.json can't be written. */
  setUsagePing: (enabled: boolean): Promise<void> =>
    ipcRenderer.invoke("kepler:usage-ping:set", enabled).catch(sentence),
  /** Whether first-run setup was finished or skipped. */
  getFirstRunDone: (): Promise<boolean> => ipcRenderer.invoke("kepler:first-run:get"),
  /** Records that setup is over. Rejects, with a sentence, when config.json can't be written. */
  setFirstRunDone: (): Promise<void> => ipcRenderer.invoke("kepler:first-run:set").catch(sentence),
  /** The onboarding's object in config.json ({} when missing or broken). */
  getOnboarding: (): Promise<Onboarding> => ipcRenderer.invoke("kepler:onboarding:get"),
  /** Merges a patch into it (ticks are a union). Resolves with what is stored now. */
  setOnboarding: (patch: Onboarding): Promise<Onboarding> =>
    ipcRenderer.invoke("kepler:onboarding:set", patch).catch(sentence),
  /** The app version and the data and logs folders. */
  appInfo: () => ipcRenderer.invoke("kepler:app:info"),
  /** Opens the folder picker. The chosen folder, or null if cancelled. Rejects for a network folder. */
  pickHandoffPath: (folder: boolean): Promise<string | null> =>
    ipcRenderer.invoke("kepler:handoff:pick", folder).catch(sentence),
  pickFolder: (purpose?: "link" | "export"): Promise<string | null> =>
    ipcRenderer.invoke("kepler:folder:pick", purpose).catch(sentence),
  /** Opens a file picker for claude.exe. The chosen file, or null if cancelled. */
  pickClaudeExe: (): Promise<string | null> =>
    ipcRenderer.invoke("kepler:claude:pick").catch(sentence),
  /** Shows a folder in Explorer. Refuses anything that isn't a local folder. */
  openFolder: (path: string): Promise<void> =>
    ipcRenderer.invoke("kepler:folder:open", path).catch(sentence),
  /** Opens a project document (a .md file inside the data folder's projects) in the system's editor. */
  openDocument: (path: string): Promise<void> =>
    ipcRenderer.invoke("kepler:document:open", path).catch(sentence),
  /** Opens one of Claude's settings files (by name only) in the program Windows uses for it. */
  openConfigFile: (path: string): Promise<void> =>
    ipcRenderer.invoke("kepler:config-file:open", path).catch(sentence),
  /** The back end's state: starting, ready, or failed with the problem the recovery screen shows. */
  hostState: (): Promise<unknown> => ipcRenderer.invoke("kepler:host:state"),
  /** Called whenever the back end's state changes. Returns an unsubscribe function. */
  onHostState: (listener: (state: unknown) => void): (() => void) => {
    const handler = (_event: unknown, state: unknown) => listener(state);
    ipcRenderer.on("kepler:host-state", handler);
    return () => ipcRenderer.off("kepler:host-state", handler);
  },
  /** Starts the back end again (the recovery screen's Try again). */
  retryHost: (): Promise<void> => ipcRenderer.invoke("kepler:host:retry").catch(sentence),
  /** Copies the diagnostics to the clipboard; `extra` is what the window adds (connections, job counts). */
  copyDiagnostics: (extra?: string): Promise<void> =>
    ipcRenderer.invoke("kepler:diagnostics:copy", extra).catch(sentence),
  /** Loads the app's page again (the crash screen's Reload). */
  reloadWindow: (): Promise<void> => ipcRenderer.invoke("kepler:window:reload"),
  /** In-app updates: main checks GitHub Releases (installed app only) and downloads; nothing installs before Restart. */
  updates: {
    get: (): Promise<UpdateSnapshot> => ipcRenderer.invoke("kepler:update:get"),
    /** Checks now; resolves with the state once GitHub has answered (or the check failed). */
    check: (): Promise<UpdateSnapshot> => ipcRenderer.invoke("kepler:update:check").catch(sentence),
    /** Hides the notice for the ready version. Settings still offers it. */
    dismiss: (): Promise<void> => ipcRenderer.invoke("kepler:update:dismiss"),
    /** macOS: opens the new version's release page in the browser. */
    download: (): Promise<void> => ipcRenderer.invoke("kepler:update:download").catch(sentence),
    /** Stops the back end, then quits and runs the installer; Kepler opens again after. */
    restart: (): Promise<void> => ipcRenderer.invoke("kepler:update:restart").catch(sentence),
    /** Calls back on every change. Returns the unsubscribe. */
    onChange: (callback: (snapshot: UpdateSnapshot) => void): (() => void) => {
      const listener = (_event: IpcRendererEvent, snapshot: UpdateSnapshot) => callback(snapshot);
      ipcRenderer.on("kepler:update:state", listener);
      return () => ipcRenderer.removeListener("kepler:update:state", listener);
    },
  },
});
