// Keeps the window from going blank. When the page's process dies, the page is loaded again on
// its crash screen (#renderer-gone: Reload and Copy diagnostics); when it hangs, a dialog offers
// Wait or Reload; when the page itself can't load, a dialog offers Try again.
import { type BrowserWindow, dialog } from "electron";
import type { AppLog } from "./log";

/** The page's hash that shows the crash screen instead of the app. */
export const RENDERER_GONE_HASH = "renderer-gone";

/** -3 is ERR_ABORTED: a load replaced by another one, not a failure. */
const ABORTED = -3;

export interface GuardOptions {
  log?: AppLog;
  /** Loads the app's page, on the crash screen when `hash` is given. */
  load: (hash?: string) => void;
  /** Copies diagnostics to the clipboard (used when even the page can't load). */
  copyDiagnostics: () => void;
}

export function guardWindow(
  win: BrowserWindow,
  { log, load, copyDiagnostics }: GuardOptions,
): void {
  const contents = win.webContents;
  let reloading = false;
  let lastGone = 0;

  contents.on("render-process-gone", (_event, details) => {
    log?.write(`[window] the page's process ended: ${details.reason} (${details.exitCode})`);
    if (win.isDestroyed() || details.reason === "clean-exit") return;
    if (reloading) {
      reloading = false;
      load();
      return;
    }
    const now = Date.now();
    // Gone again right after the crash screen loaded: stop, and say so in a dialog instead.
    if (now - lastGone < 15_000) {
      void dialog
        .showMessageBox(win, {
          type: "error",
          title: "Memento",
          message: "Memento's window keeps stopping.",
          detail:
            "Close Memento and open it again. If it happens again, copy the diagnostics for a bug report.",
          buttons: ["Copy diagnostics", "Close"],
          defaultId: 1,
          cancelId: 1,
          noLink: true,
        })
        .then(({ response }) => {
          if (response === 0) copyDiagnostics();
        });
      return;
    }
    lastGone = now;
    load(RENDERER_GONE_HASH);
  });

  contents.on("unresponsive", () => {
    log?.write("[window] the page stopped responding");
    if (win.isDestroyed()) return;
    void dialog
      .showMessageBox(win, {
        type: "warning",
        title: "Memento",
        message: "Memento isn't responding.",
        detail: "You can wait for it, or reload the window.",
        buttons: ["Wait", "Reload"],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      })
      .then(({ response }) => {
        if (response !== 1 || win.isDestroyed()) return;
        // A hung page can't reload itself: end its process, and render-process-gone loads it again.
        reloading = true;
        contents.forcefullyCrashRenderer();
      });
  });

  contents.on("did-fail-load", (_event, errorCode, errorDescription, _url, isMainFrame) => {
    if (!isMainFrame || errorCode === ABORTED) return;
    log?.write(`[window] the page didn't load: ${errorCode} ${errorDescription}`);
    if (win.isDestroyed()) return;
    if (!win.isVisible()) win.show();
    void dialog
      .showMessageBox(win, {
        type: "error",
        title: "Memento",
        message: "Memento's window couldn't load.",
        detail: "Try again. If it keeps happening, reinstall Memento; your memories are kept.",
        buttons: ["Try again", "Copy diagnostics", "Close"],
        defaultId: 0,
        cancelId: 2,
        noLink: true,
      })
      .then(({ response }) => {
        if (win.isDestroyed()) return;
        if (response === 0) load();
        else if (response === 1) copyDiagnostics();
        else win.close();
      });
  });
}
