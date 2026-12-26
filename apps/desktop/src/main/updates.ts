// In-app updates through electron-updater, reading this repo's GitHub Releases (electron-builder.yml
// `publish`). Only the installed app checks. The mode comes from the OS (shared/updates.ts):
// - Windows: it downloads in the background, then waits for the user's click (Restart): nothing
//   installs on its own while the installer is unsigned.
// - macOS: it reads latest-mac.yml and only says a new version is out; Download opens the release
//   page. It never downloads: Squirrel.Mac would refuse to install an app that isn't signed.
import { app, BrowserWindow, ipcMain, shell } from "electron";
import { MacUpdater, NsisUpdater } from "electron-updater";
import {
  allowsPrerelease,
  CHECK_EVERY_MS,
  FIRST_CHECK_DELAY_MS,
  friendlyError,
  initialSnapshot,
  isHyphenatedBeta,
  reduceUpdate,
  releasePageUrl,
  shouldCheck,
  type UpdateEvent,
  type UpdateSnapshot,
  updateModeFor,
} from "../shared/updates";
import type { HostSupervisor } from "./host";
import { appendLog } from "./network-log";
import { appWindows } from "./panels";

const FEED = "github.com/ngotrunghieu7579-netizen/memento releases";

/**
 * Registers the update IPC and, in the installed app, starts checking. In a development build the
 * handlers answer "unavailable" and electron-updater is never constructed.
 */
export function startUpdates(
  dataDir: string,
  host: Pick<HostSupervisor, "shutdown" | "resume">,
  platform: NodeJS.Platform = process.platform,
): void {
  const checks = shouldCheck(app.isPackaged, process.env);
  const mode = updateModeFor(platform);
  let snapshot: UpdateSnapshot = initialSnapshot(app.getVersion(), checks, mode);
  let updater: NsisUpdater | MacUpdater | null = null;
  let timer: NodeJS.Timeout | undefined;
  // The first check of a run, each manual check and each download go to network.log; the later
  // background checks don't, so What leaves this PC stays readable.
  let loggedFirstCheck = false;
  // Set once quitAndInstall has handed over to the installer: a late error then must not restart
  // the back end while the app quits.
  let handedOver = false;

  const log = (line: string) => appendLog(dataDir, "updates.log", line);
  // Read through a function: TypeScript would keep a narrowing of `snapshot` across an await.
  const status = () => snapshot.state.status;

  function apply(event: UpdateEvent): void {
    const next = reduceUpdate(snapshot, event);
    if (next === snapshot) return;
    snapshot = next;
    for (const win of appWindows()) {
      if (!win.isDestroyed()) win.webContents.send("kepler:update:state", snapshot);
    }
  }

  async function check(manual: boolean): Promise<void> {
    if (!updater) return;
    const before = status();
    apply({ type: "check", manual });
    // Already downloading or ready (the reducer kept the state), or a check already under way.
    if (status() !== "checking" || before === "checking") return;
    if (manual || !loggedFirstCheck) {
      appendLog(dataDir, "network.log", `update check: ${FEED}`);
      loggedFirstCheck = true;
    }
    try {
      const result = await updater.checkForUpdates();
      // With autoDownload the download runs on, and its promise rejects after the "error" event has
      // already been sent. Nothing else catches it: without this, a failed download is an
      // unhandled rejection in main.
      result?.downloadPromise?.catch(() => {});
    } catch (error) {
      // The "error" event has normally been sent already; this covers a throw before any event.
      if (status() === "checking") {
        const raw = error instanceof Error ? (error.stack ?? error.message) : String(error);
        log(`check failed: ${raw}`);
        apply({ type: "error", message: friendlyError(raw) });
      }
    }
  }

  if (checks) {
    updater = mode === "notify" ? new MacUpdater() : new NsisUpdater();
    // A Mac only hears about the new version: never download what can't be installed.
    updater.autoDownload = mode === "install";
    // Never install on quit: the installer is unsigned, so it runs only after the user's click.
    updater.autoInstallOnAppQuit = false;
    updater.autoRunAppAfterInstall = true;
    updater.allowPrerelease = allowsPrerelease(app.getVersion());
    // Memento's hyphenated beta tags (0.1.0-beta-1, 0.1.0-beta-2...). Otherwise electron-updater pins
    // the build to a custom "beta-N" channel and skips subsequent standard betas and stable releases.
    if (isHyphenatedBeta(app.getVersion())) updater.channel = "beta";
    updater.allowDowngrade = false;
    updater.logger = {
      info: (m: unknown) => log(`info ${String(m)}`),
      warn: (m: unknown) => log(`warn ${String(m)}`),
      error: (m: unknown) => log(`error ${String(m)}`),
      debug: () => {},
    };
    updater.on("update-available", (info) => {
      if (mode === "install")
        appendLog(dataDir, "network.log", `update download start: Memento ${info.version}`);
      apply({ type: "available", version: info.version });
    });
    updater.on("update-not-available", () =>
      apply({ type: "not-available", at: new Date().toISOString() }),
    );
    updater.on("download-progress", (p) => apply({ type: "progress", percent: p.percent }));
    updater.on("update-downloaded", (info) => {
      appendLog(dataDir, "network.log", `update download done: Memento ${info.version}`);
      apply({ type: "downloaded", version: info.version });
    });
    updater.on("error", (error, message) => {
      // Until the next standard release, the feed can contain only our custom tag.
      if (
        isHyphenatedBeta(app.getVersion()) &&
        status() === "checking" &&
        (error as NodeJS.ErrnoException).code === "ERR_UPDATER_NO_PUBLISHED_VERSIONS"
      ) {
        apply({ type: "not-available", at: new Date().toISOString() });
        return;
      }
      const raw = `${message ?? ""}\n${error?.stack ?? error?.message ?? String(error)}`.trim();
      // electron-updater's logger has already written the whole error; add only what Settings shows.
      log(`shown as: ${friendlyError(raw)}`);
      const wasRestarting = status() === "restarting";
      apply({ type: "error", message: friendlyError(raw) });
      // The installer didn't start: bring the back end back, the app keeps running.
      if (wasRestarting && !handedOver) {
        host.resume();
        schedule();
      }
    });
  }

  function schedule(): void {
    if (!updater || timer) return;
    timer = setInterval(() => void check(false), CHECK_EVERY_MS);
    timer.unref();
  }

  ipcMain.handle("kepler:update:get", () => snapshot);
  ipcMain.handle("kepler:update:check", async () => {
    await check(true);
    return snapshot;
  });
  ipcMain.handle("kepler:update:dismiss", () => apply({ type: "dismiss" }));
  // `notify` mode: the release page, in the person's browser. Nothing is downloaded by Kepler.
  ipcMain.handle("kepler:update:download", async () => {
    if (snapshot.state.status !== "available") return;
    const url = releasePageUrl(snapshot.state.version);
    appendLog(dataDir, "network.log", `update page opened in the browser: ${url}`);
    await shell.openExternal(url);
  });
  ipcMain.handle("kepler:update:restart", async () => {
    if (!updater || snapshot.state.status !== "ready") return;
    const { version } = snapshot.state;
    apply({ type: "restart" });
    clearInterval(timer);
    timer = undefined;
    log(`restart to install Memento ${version}`);
    // The back end first: it ends the worker it may have started and closes the database. Claude's
    // own `Kepler.exe ... kepler mcp` processes are ended by the installer (it stops every process
    // running from the install folder before it removes anything); see docs/architecture §6.
    await host.shutdown();
    // An error during the wait (the error listener has already started the back end again).
    if (status() !== "restarting") return;
    // Not silent, so the person sees the installer's progress bar instead of a minute with no
    // Kepler: with `--updated` electron-builder skips every page but the progress, and the Finish
    // page skips itself and opens Kepler again (build/installer.nsh). The click is the consent:
    // nothing asks again. A failure inside this call sends "error" at once (and the back end comes
    // back); after it, the app is quitting.
    updater.quitAndInstall(false, true);
    handedOver = status() === "restarting";
  });

  if (!updater) return;
  const first = setTimeout(() => {
    void check(false);
    schedule();
  }, FIRST_CHECK_DELAY_MS);
  first.unref();
}
