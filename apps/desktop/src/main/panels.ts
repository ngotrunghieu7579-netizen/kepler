// The Mac's panel windows (shared/panels.ts). The page asks for one with window.open on an empty
// page, which shares its process and origin, so React draws into it as into any other element. Only
// the known names open, sandboxed and without the preload; everything else is refused as before.
import { BrowserWindow, type HandlerDetails, type WindowOpenHandlerResponse } from "electron";
import { isPanelName, PANEL_RADIUS, type PanelName, type PanelPlace } from "../shared/panels";

/** Wider than any screen: a larger number is damage, not a size. */
const LARGEST = 20_000;

/** Every panel window there is, so the rest of main can tell them from the app's own window. */
const panels = new WeakSet<BrowserWindow>();

/** The app's windows, without its panels: who the back end and the updates talk to. */
export const appWindows = (): BrowserWindow[] =>
  BrowserWindow.getAllWindows().filter((win) => !panels.has(win));

export function parsePlace(value: unknown): PanelPlace {
  const v = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const b = v.bounds as PanelPlace["bounds"];
  const fits = (n: unknown) => typeof n === "number" && Math.abs(n) <= LARGEST;
  if (
    !isPanelName(v.name) ||
    typeof v.open !== "boolean" ||
    (b !== undefined && ![b?.x, b?.y, b?.width, b?.height].every(fits))
  )
    throw new Error("Unknown panel");
  return { name: v.name, open: v.open, focus: v.focus === true, bounds: b };
}

export function createPanels({
  glass,
  harden,
  platform = process.platform,
}: {
  glass: (win: BrowserWindow, radius: number, material?: "sidebar" | "panel") => unknown;
  /** What every window of the app gets: no navigation, no web views, the text menu. */
  harden: (win: BrowserWindow) => void;
  platform?: NodeJS.Platform;
}) {
  const open = new Map<BrowserWindow, Map<PanelName, BrowserWindow>>();
  const of = (parent: BrowserWindow) => open.get(parent) ?? new Map<PanelName, BrowserWindow>();

  return {
    isPanel: (win: BrowserWindow) => panels.has(win),

    /** The window a request from this page is about: one of its panels, or itself. */
    find: (parent: BrowserWindow, name: string | undefined) =>
      (isPanelName(name) && of(parent).get(name)) || parent,

    /** The answer to window.open. */
    open(
      parent: BrowserWindow,
      { url, frameName }: Pick<HandlerDetails, "url" | "frameName">,
    ): WindowOpenHandlerResponse {
      if (platform !== "darwin" || url !== "about:blank" || !isPanelName(frameName))
        return { action: "deny" };
      const settings = frameName === "memento-settings";
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          show: false,
          backgroundColor: "#00000000",
          fullscreenable: false,
          ...(settings
            ? {
                title: "Settings",
                width: 904,
                height: 700,
                minWidth: 640,
                minHeight: 460,
                minimizable: false,
                titleBarStyle: "hidden",
                trafficLightPosition: { x: 14, y: 13 },
              }
            : {
                // A child window moves, hides and closes with the main one, and stays above it.
                parent,
                frame: false,
                transparent: true,
                hasShadow: true,
                resizable: false,
                // Undo works with one click, whichever window has the keyboard.
                acceptFirstMouse: true,
              }),
          webPreferences: {
            preload: undefined,
            contextIsolation: true,
            sandbox: true,
            nodeIntegration: false,
          },
        },
      };
    },

    /** Follows the panels one window opens, and takes them away with it or with its page. */
    serve(parent: BrowserWindow): void {
      const mine = new Map<PanelName, BrowserWindow>();
      open.set(parent, mine);
      const closeAll = () => {
        for (const child of mine.values()) if (!child.isDestroyed()) child.close();
        mine.clear();
      };
      parent.webContents.on("did-create-window", (child, { frameName }) => {
        if (!isPanelName(frameName)) return child.close();
        panels.add(child);
        mine.set(frameName, child);
        child.once("closed", () => {
          if (mine.get(frameName) === child) mine.delete(frameName);
        });
        // Editing in AppKit blurs Chromium, but only leaving the window closes the palette.
        if (frameName === "memento-search") {
          child.on("blur", () => {
            if (!parent.isDestroyed() && mine.get(frameName) === child)
              parent.webContents.send("kepler:palette-blur");
          });
        }
        harden(child);
        child.webContents.setZoomFactor(parent.webContents.getZoomFactor());
        if (frameName === "memento-settings") {
          glass(child, PANEL_RADIUS[frameName], "sidebar");
          const at = parent.getBounds();
          const own = child.getBounds();
          child.setBounds({
            ...own,
            x: Math.round(at.x + (at.width - own.width) / 2),
            y: Math.round(at.y + (at.height - own.height) / 2),
          });
        } else glass(child, PANEL_RADIUS[frameName]);
      });
      // The crash screen, or the app loaded again: the panels were drawn by the page that is gone.
      parent.webContents.on("render-process-gone", closeAll);
      parent.webContents.on("did-navigate", closeAll);
      parent.once("closed", () => {
        closeAll();
        open.delete(parent);
      });
    },

    /** The interface size changed: the panels draw at the same one. */
    zoom(parent: BrowserWindow, factor: number): void {
      for (const child of of(parent).values()) child.webContents.setZoomFactor(factor);
    },

    /** Moves, shows or hides a panel as the page asks. */
    place(parent: BrowserWindow, value: unknown): void {
      const request = parsePlace(value);
      const child = of(parent).get(request.name);
      if (!child || child.isDestroyed()) return;
      if (!request.open) {
        const had = child.isFocused();
        child.hide();
        if (had) parent.focus();
        return;
      }
      if (request.bounds) {
        const zoom = parent.webContents.getZoomFactor();
        const page = parent.getContentBounds();
        const { x, y, width, height } = request.bounds;
        child.setBounds({
          x: Math.round(page.x + x * zoom),
          y: Math.round(page.y + y * zoom),
          width: Math.max(1, Math.round(width * zoom)),
          height: Math.max(1, Math.round(height * zoom)),
        });
      }
      if (request.focus) child.show();
      else if (!child.isVisible()) child.showInactive();
    },
  };
}
