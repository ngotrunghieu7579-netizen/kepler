import { createRequire } from "node:module";
import { BrowserWindow, ipcMain, nativeTheme, systemPreferences, webContents } from "electron";
import type { SearchEvent, SearchRequest, SystemColors } from "../shared/native";
import { isPanelName } from "../shared/panels";
import type { AppLog } from "./log";
import { appWindows, type createPanels } from "./panels";

interface Controls {
  colors(): string;
  listen(callback: (json: string) => void): boolean;
  search(handle: Buffer, json: string): boolean;
}

/** Never pass a renderer-supplied pointer or target window id through the native boundary. */
function valid(value: unknown): value is SearchRequest {
  if (!value || typeof value !== "object") return false;
  const r = value as SearchRequest;
  if (typeof r.id !== "string" || !r.id || r.id.length > 200) return false;
  if (r.panel !== undefined && !isPanelName(r.panel)) return false;
  if ("remove" in r) return r.remove === true;
  return (
    [r.x, r.y, r.width, r.height].every((n) => Number.isFinite(n) && Math.abs(n) <= 20000) &&
    r.width > 0 &&
    r.height > 0 &&
    Number.isSafeInteger(r.revision) &&
    r.revision >= 0 &&
    [r.value, r.placeholder, r.label, r.activeResult ?? ""].every(
      (s) => typeof s === "string" && s.length <= 1_000_000,
    )
  );
}

export function installControls(
  path: string,
  panels: ReturnType<typeof createPanels>,
  log: Pick<AppLog, "write">,
) {
  let controls: Controls | undefined;
  try {
    const bridge = createRequire(__filename)(path) as Controls;
    if (
      bridge.listen((json) => {
        const { owner, ...event } = JSON.parse(json) as SearchEvent & { owner: number };
        const page = webContents.fromId(owner);
        if (page && !page.isDestroyed()) page.send("kepler:search", event);
      })
    )
      controls = bridge;
  } catch (error) {
    log.write(`[controls] unavailable: ${(error as Error).message}`);
  }
  const colors = (): SystemColors | null => (controls ? JSON.parse(controls.colors()) : null);
  ipcMain.handle("kepler:system-colors", colors);
  const refresh = () => {
    const current = colors();
    if (current)
      for (const win of appWindows()) win.webContents.send("kepler:system-colors", current);
  };
  systemPreferences.subscribeLocalNotification("NSSystemColorsDidChangeNotification", refresh);
  nativeTheme.on("updated", refresh);

  const observed = new WeakSet<BrowserWindow>();
  ipcMain.handle("kepler:search", (event, request: unknown) => {
    if (!controls || !valid(request) || event.senderFrame !== event.sender.mainFrame) return false;
    const parent = BrowserWindow.fromWebContents(event.sender);
    if (!parent || parent.isDestroyed()) return false;
    const win = panels.find(parent, request.panel);
    if (win.isDestroyed() || (request.panel && win === parent)) return false;
    if (!observed.has(win)) {
      observed.add(win);
      const reset = () => {
        if (!win.isDestroyed()) controls?.search(win.getNativeWindowHandle(), "");
      };
      win.webContents.on("did-navigate", reset);
      win.webContents.on("render-process-gone", reset);
    }
    const json = JSON.stringify({
      ...request,
      owner: event.sender.id,
      zoom: parent.webContents.getZoomFactor(),
      dark: nativeTheme.shouldUseDarkColors,
    });
    return controls.search(win.getNativeWindowHandle(), json);
  });
}
