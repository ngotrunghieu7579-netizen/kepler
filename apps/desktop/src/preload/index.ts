// The preload exposes the port handshake and the shell actions: settings the app owns, where
// things are on disk, and two folder actions.
import { contextBridge, ipcRenderer } from "electron";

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

contextBridge.exposeInMainWorld("kepler", {
  getGraphicsQuality: (): Promise<GraphicsQuality> => ipcRenderer.invoke("kepler:graphics:get"),
  setGraphicsQuality: (value: GraphicsQuality): Promise<void> =>
    ipcRenderer.invoke("kepler:graphics:set", value).catch(sentence),
  /** Whether first-run setup was finished or skipped. */
  getFirstRunDone: (): Promise<boolean> => ipcRenderer.invoke("kepler:first-run:get"),
  /** Records that setup is over. Rejects, with a sentence, when config.json can't be written. */
  setFirstRunDone: (): Promise<void> => ipcRenderer.invoke("kepler:first-run:set").catch(sentence),
  /** The app version and the data and logs folders. */
  appInfo: () => ipcRenderer.invoke("kepler:app:info"),
  /** Opens the folder picker. The chosen folder, or null if cancelled. Rejects for a network folder. */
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
});
