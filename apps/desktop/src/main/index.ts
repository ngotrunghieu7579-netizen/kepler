// Electron's main process: a thin shell. Window, back-end host, settings the app owns.
// No database access here (blueprint §8).
import { mkdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  session,
  shell,
} from "electron";
import appIcon from "../../build/icon.png?asset";
import { openConfigFile } from "./config-files";
import { contentSecurityPolicy } from "./csp";
import { instanceProfileDir } from "./data-dir";
import { runDevChecks } from "./dev-checks";
import { diagnosticsText, LOG_LINES } from "./diagnostics";
import { openDocument } from "./documents";
import { isFolderPurpose, openFolder, pickClaudeExe, pickFolder } from "./folders";
import { createGlass, glassPath } from "./glass";
import { applyAppMenu, denyPermissions, refuseWebviews } from "./hardening";
import { type HostSupervisor, isFreshInstall, superviseHost } from "./host";
import { moveLegacyData } from "./legacy-data";
import { createLog } from "./log";
import { alertOptions, parseAlert } from "./native-alert";
import { installControls } from "./native-controls";
import { parseMenu, popupMenu } from "./native-menu";
import { appWindows, createPanels } from "./panels";
import { type AppPaths, resolvePaths } from "./paths";
import {
  isGraphicsQuality,
  isOnboardingPatch,
  readFirstRunDone,
  readGraphicsQuality,
  readOnboarding,
  readUsagePing,
  writeFirstRunDone,
  writeGraphicsQuality,
  writeOnboarding,
  writeUsagePing,
} from "./settings";
import { addTextMenu } from "./text-menu";
import { startUpdates } from "./updates";
import { startUsagePing } from "./usage-ping";
import { guardWindow } from "./window-guards";

const dev = !app.isPackaged;
let paths: AppPaths;
try {
  paths = resolvePaths();
} catch (error) {
  dialog.showErrorBox("Memento can't start", (error as Error).message);
  app.exit(1);
  throw error;
}
process.env.KEPLER_DATA_DIR = paths.dataDir;
// Electron's own profile (cache, local storage), which also keys the lock below: global for the
// installed app on its real folder; per data folder in a development build and for an installed
// app on another KEPLER_DATA_DIR (A-M4).
const profile = instanceProfileDir({ packaged: !dev, dataDir: paths.dataDir, home: homedir() });
// Keep the existing Chromium profile and single-instance lock across the display-name change.
app.setPath("userData", profile ?? join(app.getPath("appData"), "Kepler"));

// One Kepler per data folder: a second launch on the same folder hands off to the open window;
// one on another folder never does (it would show the other folder's data).
const firstInstance = app.requestSingleInstanceLock();
if (!firstInstance) app.exit(0);
app.on("second-instance", () => {
  // An update's installer opens Kepler once it has written every file. A Kepler opened while it was
  // still writing them may have given up on a back end it couldn't load: start that again now.
  const state = host?.state();
  if (state?.status === "failed" && state.problem.kind === "crashed") host?.retry();
  const win = appWindows()[0];
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
});

const log = createLog(paths.dataDir);
const glass = createGlass(glassPath(app.isPackaged, process.resourcesPath, app.getAppPath()), log);
process.on("uncaughtException", (error) => log.write(`[main] ${error.stack ?? error.message}`));
process.on("unhandledRejection", (reason) => log.write(`[main] unhandled: ${String(reason)}`));

const MAC = process.platform === "darwin";

// Matches --void in tokens.css, so the window doesn't flash before the page paints. A Mac's window is
// clear, with glass behind its page (glass.ts).
const WINDOW_BACKGROUND = MAC ? "#00000000" : "#08090A";

/**
 * The window has no native title bar (Agreed 2026-12-14): the page draws its own across the top,
 * and the system draws only the caption buttons over its right end (on a Mac, the traffic lights
 * at its left). Colour and height match --chrome, --tertiary and --titlebar-height in tokens.css.
 */
const TITLE_BAR = { color: "#0C0D0F", symbolColor: "#A4A6AC", height: 40 };

let host: HostSupervisor | null = null;

/**
 * When the installed back end's files were last written: the newest creation or change time of
 * resources\kepler and its node_modules. Undefined in a development build, or when it can't tell.
 */
function backendWrittenAt(hostEntry: string): number | undefined {
  if (!app.isPackaged) return undefined;
  const folder = dirname(hostEntry);
  let newest: number | undefined;
  for (const path of [folder, join(folder, "node_modules")]) {
    try {
      const s = statSync(path);
      newest = Math.max(newest ?? 0, s.birthtimeMs, s.mtimeMs);
    } catch {
      // Missing: an installer may be about to write it; the other path still counts.
    }
  }
  return newest;
}

function loadApp(win: BrowserWindow, hash?: string): void {
  const devUrl = process.env.ELECTRON_RENDERER_URL;
  if (dev && devUrl) void win.loadURL(hash ? `${devUrl}#${hash}` : devUrl);
  else void win.loadFile(join(__dirname, "../renderer/index.html"), hash ? { hash } : {});
}

/** Copy diagnostics (Settings → About, the recovery and crash screens): see diagnostics.ts. */
function copyDiagnostics(extra?: string): void {
  clipboard.writeText(
    diagnosticsText({
      version: app.getVersion(),
      packaged: app.isPackaged,
      host: host?.state() ?? { status: "starting" },
      extra,
      logLines: log.tail(LOG_LINES),
      dataDir: paths.dataDir,
    }),
  );
}

/** Every window: no navigation away from the app, no web views, and no windows of its own. */
function harden(win: BrowserWindow): void {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event) => event.preventDefault());
  refuseWebviews(win.webContents);
  addTextMenu(win);
}
const panels = createPanels({ glass, harden });

/** The window a question is asked in: the one in front (Settings, on a Mac), or the page's own. */
const askingWindow = (event: Electron.IpcMainInvokeEvent): BrowserWindow | null =>
  BrowserWindow.getFocusedWindow() ?? BrowserWindow.fromWebContents(event.sender);

function createWindow(host: HostSupervisor): BrowserWindow {
  const win = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 820,
    minHeight: 560,
    title: "Memento",
    // The packaged Memento.exe already carries build/icon.ico; this also covers the dev window.
    icon: appIcon,
    show: false,
    backgroundColor: WINDOW_BACKGROUND,
    titleBarStyle: "hidden",
    titleBarOverlay: process.platform === "darwin" ? { height: TITLE_BAR.height } : TITLE_BAR,
    // A Mac's traffic lights, centred in the 40px bar.
    ...(process.platform === "darwin" ? { trafficLightPosition: { x: 14, y: 13 } } : {}),
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });

  glass(win, 0, "sidebar");
  win.once("ready-to-show", () => win.show());
  win.webContents.on("did-finish-load", () => {
    host.connect(win);
    win.webContents.send("kepler:host-state", host.state());
    void runDevChecks(win);
  });

  harden(win);
  // No new windows but a Mac's own panels; links open in the browser.
  win.webContents.setWindowOpenHandler((details) => {
    if (details.url.startsWith("https://")) void shell.openExternal(details.url);
    return panels.open(win, details);
  });
  panels.serve(win);
  // A page whose process dies, hangs or can't load is never left blank.
  guardWindow(win, { log, load: (hash) => loadApp(win, hash), copyDiagnostics });

  loadApp(win);
  return win;
}

function updateChrome(win: BrowserWindow) {
  const dark = nativeTheme.shouldUseDarkColors;
  if (!MAC) win.setBackgroundColor(dark ? WINDOW_BACKGROUND : "#f5f5f6");
  if (process.platform === "win32") {
    win.setTitleBarOverlay({
      color: dark ? TITLE_BAR.color : "#f5f5f6",
      symbolColor: dark ? TITLE_BAR.symbolColor : "#48484e",
      height: Math.round(TITLE_BAR.height * win.webContents.getZoomFactor()),
    });
  }
}

app.whenReady().then(async () => {
  if (!firstInstance) return;
  // Data from before the app's rename is moved over first, before anything reads or creates files in the data folder.
  try {
    await moveLegacyData(paths.hostEntry, paths.dataDir);
  } catch (error) {
    dialog.showErrorBox("Memento can't open its data", (error as Error).message);
    app.exit(1);
    return;
  }

  if (MAC)
    installControls(
      glassPath(app.isPackaged, process.resourcesPath, app.getAppPath()),
      panels,
      log,
    );
  // The renderer sends its saved choice before first paint.
  ipcMain.on("kepler:appearance", (event, theme: unknown, scale: unknown) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || (theme !== "light" && theme !== "dark" && theme !== "system")) return;
    if (typeof scale !== "number" || !Number.isInteger(scale) || scale < 80 || scale > 150) return;
    nativeTheme.themeSource = theme;
    win.webContents.setZoomFactor(scale / 100);
    panels.zoom(win, scale / 100);
    updateChrome(win);
  });
  nativeTheme.on("updated", () => {
    for (const win of appWindows()) updateChrome(win);
  });
  nativeTheme.themeSource = "dark";
  // No Electron menu when installed (no DevTools, no Reload); no permissions; see hardening.ts.
  applyAppMenu(Menu, app.isPackaged, process.platform, (command) => {
    appWindows()[0]?.webContents.send("kepler:command", command);
  });
  denyPermissions(session.defaultSession);

  // The packaged page carries the strict policy in a meta tag; the dev server gets it as a header.
  const csp = contentSecurityPolicy({ dev });
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: { ...details.responseHeaders, "Content-Security-Policy": [csp] },
    });
  });

  // The Mac's own menus and alerts; on Windows the page draws its own and never asks.
  ipcMain.handle("kepler:menu", (event, value: unknown) => {
    const request = parseMenu(value);
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return null;
    return popupMenu(
      Menu,
      panels.find(win, request.at.panel),
      request,
      win.webContents.getZoomFactor(),
    );
  });
  ipcMain.handle("kepler:panel", (event, value: unknown) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win) panels.place(win, value);
  });
  ipcMain.handle("kepler:focus", (event) => BrowserWindow.fromWebContents(event.sender)?.focus());
  ipcMain.handle("kepler:alert", async (event, value: unknown) => {
    const request = parseAlert(value);
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return request.buttons.length - 1;
    return (await dialog.showMessageBox(panels.find(win, request.panel), alertOptions(request)))
      .response;
  });

  ipcMain.handle("kepler:graphics:get", () => readGraphicsQuality(paths.dataDir));
  ipcMain.handle("kepler:graphics:set", (_event, value: unknown) => {
    if (!isGraphicsQuality(value)) throw new Error("Unknown graphics quality");
    writeGraphicsQuality(paths.dataDir, value);
  });

  ipcMain.handle("kepler:first-run:get", () => readFirstRunDone(paths.dataDir));
  ipcMain.handle("kepler:first-run:set", () => writeFirstRunDone(paths.dataDir));

  // The onboarding's own small object in config.json: when setup ended, the Get started card.
  ipcMain.handle("kepler:onboarding:get", () => readOnboarding(paths.dataDir));
  ipcMain.handle("kepler:onboarding:set", (_event, patch: unknown) => {
    if (!isOnboardingPatch(patch)) throw new Error("Unknown onboarding setting");
    return writeOnboarding(paths.dataDir, patch);
  });

  // What Settings shows: the version (package.json) and where things are on disk. The logs folder
  // is made here, so Open log folder works before anything was logged.
  ipcMain.handle("kepler:app:info", () => {
    try {
      mkdirSync(log.dir, { recursive: true });
    } catch {
      // Open log folder then says the folder isn't there.
    }
    return { version: app.getVersion(), dataDir: paths.dataDir, logsDir: log.dir };
  });

  ipcMain.handle("kepler:handoff:pick", async (_event, folder: unknown) => {
    const result = await dialog.showOpenDialog({
      title: folder === true ? "Choose a folder for Handoffs" : "Choose a file for Handoffs",
      properties: [folder === true ? "openDirectory" : "openFile"],
    });
    if (result.canceled) return null;
    const path = result.filePaths[0];
    if (!path || /^[\\/]{2}/.test(path)) throw new Error("Choose a local path.");
    return path;
  });
  ipcMain.handle("kepler:folder:pick", (event, purpose: unknown) =>
    pickFolder(askingWindow(event), isFolderPurpose(purpose) ? purpose : "link"),
  );
  ipcMain.handle("kepler:claude:pick", (event) => pickClaudeExe(askingWindow(event)));
  ipcMain.handle("kepler:folder:open", (_event, path: unknown) => openFolder(path));
  ipcMain.handle("kepler:document:open", (_event, path: unknown) =>
    openDocument(path, paths.dataDir),
  );
  // Open the file, for one of Claude's settings files that can't be read (area 1).
  ipcMain.handle("kepler:config-file:open", (_event, path: unknown) => openConfigFile(path));

  // The back end's state for the recovery screen, its Try again, and Copy diagnostics.
  ipcMain.handle("kepler:host:state", () => host?.state() ?? { status: "starting" });
  ipcMain.handle("kepler:host:retry", () => host?.retry());
  ipcMain.handle("kepler:diagnostics:copy", (_event, extra: unknown) =>
    copyDiagnostics(typeof extra === "string" ? extra.slice(0, 4000) : undefined),
  );
  // The crash screen's Reload: main loads the app's page again (the page can't navigate itself).
  ipcMain.handle("kepler:window:reload", (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win) loadApp(win);
  });

  log.write(`[main] Memento ${app.getVersion()} starting`);
  const supervisor = superviseHost(paths.hostEntry, paths.dataDir, {
    log,
    stillInstalling: () => isFreshInstall(backendWrittenAt(paths.hostEntry), Date.now()),
    onState: (state) => {
      for (const win of appWindows()) win.webContents.send("kepler:host-state", state);
    },
  });
  host = supervisor;
  // In-app updates: only the installed app checks; a development build answers "unavailable".
  startUpdates(paths.dataDir, supervisor);
  // The anonymous daily usage count: opt-in, installed app only (usage-ping.ts).
  const usagePing = startUsagePing({
    dataDir: paths.dataDir,
    version: app.getVersion(),
    platform: process.platform,
    packaged: app.isPackaged,
  });
  ipcMain.handle("kepler:usage-ping:get", () => readUsagePing(paths.dataDir).enabled);
  ipcMain.handle("kepler:usage-ping:set", (_event, value: unknown) => {
    if (typeof value !== "boolean") throw new Error("The usage count setting must be on or off");
    writeUsagePing(paths.dataDir, value);
    if (value) usagePing.nudge();
  });
  createWindow(supervisor);
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow(supervisor);
  });
  app.on("will-quit", () => supervisor.stop());
});

app.on("window-all-closed", () => app.quit());
