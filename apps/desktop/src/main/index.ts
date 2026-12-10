// Electron's main process: a thin shell. Window, back-end host, settings the app owns.
// No database access here (blueprint §8).
import { join } from "node:path";
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, session, shell } from "electron";
import appIcon from "../../build/icon.png?asset";
import { contentSecurityPolicy } from "./csp";
import { runDevChecks } from "./dev-checks";
import { openDocument } from "./documents";
import { isFolderPurpose, openFolder, pickClaudeExe, pickFolder } from "./folders";
import { type HostSupervisor, superviseHost } from "./host";
import { moveLegacyData } from "./legacy-data";
import { type AppPaths, resolvePaths } from "./paths";
import {
  isGraphicsQuality,
  readFirstRunDone,
  readGraphicsQuality,
  writeFirstRunDone,
  writeGraphicsQuality,
} from "./settings";
import { startUpdates } from "./updates";

const dev = !app.isPackaged;
let paths: AppPaths;
try {
  paths = resolvePaths();
} catch (error) {
  dialog.showErrorBox("Kepler can't start", (error as Error).message);
  app.exit(1);
  throw error;
}
process.env.KEPLER_DATA_DIR = paths.dataDir;
// Keep Electron's own profile (cache, local storage) out of AppData during development.
if (dev) app.setPath("userData", join(paths.dataDir, "electron"));

// Matches --void in tokens.css, so the window doesn't flash before the page paints.
const WINDOW_BACKGROUND = "#08090A";

function createWindow(host: HostSupervisor): BrowserWindow {
  const win = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 820,
    minHeight: 560,
    title: "Kepler",
    // The packaged Kepler.exe already carries build/icon.ico; this also covers the dev window.
    icon: appIcon,
    show: false,
    backgroundColor: WINDOW_BACKGROUND,
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });

  win.once("ready-to-show", () => win.show());
  win.webContents.on("did-finish-load", () => {
    host.connect(win);
    void runDevChecks(win);
  });

  // No navigation away from the app and no new windows; links open in the browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event) => event.preventDefault());

  const devUrl = process.env.ELECTRON_RENDERER_URL;
  if (dev && devUrl) void win.loadURL(devUrl);
  else void win.loadFile(join(__dirname, "../renderer/index.html"));
  return win;
}

app.whenReady().then(async () => {
  // Data from before the app's rename is moved over first, before anything reads or creates files in the data folder.
  try {
    await moveLegacyData(paths.hostEntry, paths.dataDir);
  } catch (error) {
    dialog.showErrorBox("Kepler can't open its data", (error as Error).message);
    app.exit(1);
    return;
  }

  // Dark only (Agreed 2026-12-04): the title bar, menus and scrollbars follow, whatever Windows uses.
  nativeTheme.themeSource = "dark";

  // The packaged page carries the strict policy in a meta tag; the dev server gets it as a header.
  const csp = contentSecurityPolicy({ dev });
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: { ...details.responseHeaders, "Content-Security-Policy": [csp] },
    });
  });

  ipcMain.handle("kepler:graphics:get", () => readGraphicsQuality(paths.dataDir));
  ipcMain.handle("kepler:graphics:set", (_event, value: unknown) => {
    if (!isGraphicsQuality(value)) throw new Error("Unknown graphics quality");
    writeGraphicsQuality(paths.dataDir, value);
  });

  ipcMain.handle("kepler:first-run:get", () => readFirstRunDone(paths.dataDir));
  ipcMain.handle("kepler:first-run:set", () => writeFirstRunDone(paths.dataDir));

  // What Settings shows: the version (package.json) and where things are on disk.
  ipcMain.handle("kepler:app:info", () => ({
    version: app.getVersion(),
    dataDir: paths.dataDir,
    logsDir: join(paths.dataDir, "logs"),
  }));

  ipcMain.handle("kepler:folder:pick", (event, purpose: unknown) =>
    pickFolder(
      BrowserWindow.fromWebContents(event.sender),
      isFolderPurpose(purpose) ? purpose : "link",
    ),
  );
  ipcMain.handle("kepler:claude:pick", (event) =>
    pickClaudeExe(BrowserWindow.fromWebContents(event.sender)),
  );
  ipcMain.handle("kepler:folder:open", (_event, path: unknown) => openFolder(path));
  ipcMain.handle("kepler:document:open", (_event, path: unknown) =>
    openDocument(path, paths.dataDir),
  );

  const host = superviseHost(paths.hostEntry, paths.dataDir);
  // In-app updates: only the installed app checks; a development build answers "unavailable".
  startUpdates(paths.dataDir, host);
  createWindow(host);
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow(host);
  });
  app.on("will-quit", () => host.stop());
});

app.on("window-all-closed", () => app.quit());
