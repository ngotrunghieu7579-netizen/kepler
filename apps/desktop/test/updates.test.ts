// In-app updates: the rules (shared/updates.ts) and main's wiring (main/updates.ts) with Electron
// and electron-updater replaced, so nothing here reaches GitHub.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  allowsPrerelease,
  describeUpdate,
  friendlyError,
  initialSnapshot,
  isHyphenatedBeta,
  noticeText,
  noticeVisible,
  reduceUpdate,
  releasePageUrl,
  shouldCheck,
  type UpdateEvent,
  type UpdateSnapshot,
  updateModeFor,
} from "../src/shared/updates";

const run = (events: UpdateEvent[], start = initialSnapshot("0.1.0-beta.1", true)) =>
  events.reduce(reduceUpdate, start);

describe("the update mode follows the OS", () => {
  it("Windows installs, a Mac only tells", () => {
    expect(updateModeFor("win32")).toBe("install");
    expect(updateModeFor("darwin")).toBe("notify");
    expect(initialSnapshot("0.1.0", true).mode).toBe("install");
  });

  it("in notify mode a found version is available (not downloading), and the notice says so", () => {
    const s = run(
      [
        { type: "check", manual: false },
        { type: "available", version: "0.2.0" },
      ],
      initialSnapshot("0.1.0", true, "notify"),
    );
    expect(s.state).toEqual({ status: "available", version: "0.2.0" });
    expect(noticeVisible(s)).toBe(true);
    expect(describeUpdate(s)).toMatch(/^Version 0\.2\.0 is available\./);
    const dismissed = reduceUpdate(s, { type: "dismiss" });
    expect(noticeVisible(dismissed)).toBe(false);
    // A later check can still run.
    expect(reduceUpdate(s, { type: "check", manual: true }).state.status).toBe("checking");
    expect(releasePageUrl("0.2.0")).toBe(
      "https://github.com/ngotrunghieu7579-netizen/memento/releases/tag/v0.2.0",
    );
  });
});

describe("which releases a build takes", () => {
  it("a pre-release build (a - suffix) takes pre-releases", () => {
    expect(allowsPrerelease("0.1.0-beta.1")).toBe(true);
    expect(allowsPrerelease("1.2.0-alpha.3")).toBe(true);
  });

  it("only Memento's hyphenated betas count as such", () => {
    expect(isHyphenatedBeta("0.1.0-beta-1")).toBe(true);
    expect(isHyphenatedBeta("0.1.0-beta-4.1")).toBe(true);
    expect(isHyphenatedBeta("0.1.0-beta-4.1+mac-arm64")).toBe(true);
    expect(isHyphenatedBeta("0.1.0-beta-4.x")).toBe(false);
    expect(isHyphenatedBeta("0.1.0-beta-12+win-x64")).toBe(true);
    expect(isHyphenatedBeta("0.1.0-beta.1")).toBe(false);
    expect(isHyphenatedBeta("0.1.0")).toBe(false);
    expect(isHyphenatedBeta("0.1.0-rc-1")).toBe(false);
  });

  it("a stable build takes stable releases only, whatever its build metadata", () => {
    expect(allowsPrerelease("0.1.0")).toBe(false);
    expect(allowsPrerelease("1.0.0+win-x64")).toBe(false);
    expect(allowsPrerelease("1.0.0-rc.1+abc")).toBe(true);
  });
});

describe("whether it checks at all", () => {
  it("never in a development build or a test run", () => {
    expect(shouldCheck(false, {})).toBe(false);
    expect(shouldCheck(false, { KEPLER_UPDATES: "on" })).toBe(false);
  });

  it("in the installed app, unless KEPLER_UPDATES=off", () => {
    expect(shouldCheck(true, {})).toBe(true);
    expect(shouldCheck(true, { KEPLER_UPDATES: "off" })).toBe(false);
  });

  it("a build that doesn't check stays unavailable, whatever happens", () => {
    const s = run(
      [
        { type: "check", manual: true },
        { type: "available", version: "9.0.0" },
      ],
      initialSnapshot("0.1.0", false),
    );
    expect(s.state).toEqual({ status: "unavailable" });
  });
});

describe("the state machine", () => {
  it("check, nothing newer: up to date", () => {
    const s = run([
      { type: "check", manual: true },
      { type: "not-available", at: "2026-12-10T10:00:00.000Z" },
    ]);
    expect(s.state).toEqual({ status: "up-to-date", checkedAt: "2026-12-10T10:00:00.000Z" });
    expect(describeUpdate(s)).toBe("The app is up to date.");
  });

  it("check, newer, download with progress, ready: the notice shows until dismissed", () => {
    let s = run([
      { type: "check", manual: false },
      { type: "available", version: "0.1.0-beta.2" },
      { type: "progress", percent: 41.7 },
    ]);
    expect(s.state).toEqual({
      status: "downloading",
      version: "0.1.0-beta.2",
      percent: 41,
      manual: false,
    });
    expect(describeUpdate(s)).toBe("Downloading version 0.1.0-beta.2: 41%");
    // The pop-up comes up as soon as the new version is found.
    expect(noticeVisible(s)).toBe(true);

    s = run([{ type: "downloaded", version: "0.1.0-beta.2" }], s);
    expect(s.state).toEqual({ status: "ready", version: "0.1.0-beta.2" });
    expect(noticeVisible(s)).toBe(true);
    expect(noticeText("0.1.0-beta.2")).toBe("Version 0.1.0-beta.2 is ready. Restart to update");

    s = run([{ type: "dismiss" }], s);
    expect(noticeVisible(s)).toBe(false);
    // Settings still offers it.
    expect(s.state.status).toBe("ready");
  });

  it("dismissing the download pop-up hides it, but the ready one still comes up", () => {
    let s = run([
      { type: "check", manual: false },
      { type: "available", version: "0.2.0" },
      { type: "dismiss" },
    ]);
    expect(s.dismissed).toBe("available:0.2.0");
    expect(noticeVisible(s)).toBe(false);
    s = run([{ type: "progress", percent: 50 }], s);
    expect(noticeVisible(s)).toBe(false);
    s = run([{ type: "downloaded", version: "0.2.0" }], s);
    expect(noticeVisible(s)).toBe(true);
  });

  it("a dismissed notice comes back for a newer version", () => {
    let s = run([
      { type: "check", manual: false },
      { type: "available", version: "0.2.0" },
      { type: "downloaded", version: "0.2.0" },
      { type: "dismiss" },
    ]);
    // A newer version downloaded later (a new run would start fresh; within one, downloaded replaces).
    s = run([{ type: "downloaded", version: "0.3.0" }], s);
    expect(noticeVisible(s)).toBe(true);
  });

  it("keeps progress between 0 and 100", () => {
    const s = run([
      { type: "check", manual: false },
      { type: "available", version: "1.0.0" },
      { type: "progress", percent: 140 },
    ]);
    expect(s.state).toMatchObject({ percent: 100 });
  });

  it("doesn't check again while downloading or ready", () => {
    const downloading = run([
      { type: "check", manual: false },
      { type: "available", version: "1.0.0" },
    ]);
    expect(reduceUpdate(downloading, { type: "check", manual: true })).toBe(downloading);
    const ready = run([{ type: "downloaded", version: "1.0.0" }], downloading);
    expect(reduceUpdate(ready, { type: "check", manual: true })).toBe(ready);
  });

  it("a background failure stays quiet: back to what was known before", () => {
    const fresh = run([
      { type: "check", manual: false },
      { type: "error", message: "GitHub couldn't be reached." },
    ]);
    expect(fresh.state).toEqual({ status: "idle" });

    const known = run([
      { type: "check", manual: false },
      { type: "not-available", at: "2026-12-10T10:00:00.000Z" },
      { type: "check", manual: false },
      { type: "error", message: "GitHub couldn't be reached." },
    ]);
    expect(known.state).toEqual({ status: "up-to-date", checkedAt: "2026-12-10T10:00:00.000Z" });
  });

  it("a failure the user asked about shows", () => {
    const s = run([
      { type: "check", manual: true },
      { type: "error", message: "GitHub couldn't be reached." },
    ]);
    expect(s.state).toEqual({ status: "error", message: "GitHub couldn't be reached." });
    expect(describeUpdate(s)).toBe("Couldn't update. GitHub couldn't be reached.");
  });

  it("a manual check during a background one makes its failure show", () => {
    const s = run([
      { type: "check", manual: false },
      { type: "check", manual: true },
      { type: "available", version: "1.0.0" },
      { type: "error", message: "The download didn't match its checksum, so it was thrown away." },
    ]);
    expect(s.state.status).toBe("error");
  });

  it("an error while a version is ready leaves it ready", () => {
    const ready = run([
      { type: "check", manual: false },
      { type: "available", version: "1.0.0" },
      { type: "downloaded", version: "1.0.0" },
    ]);
    expect(reduceUpdate(ready, { type: "error", message: "x" })).toBe(ready);
  });

  it("restart only from ready; a failed restart says so", () => {
    expect(run([{ type: "restart" }]).state).toEqual({ status: "idle" });
    const s = run([
      { type: "check", manual: false },
      { type: "available", version: "1.0.0" },
      { type: "downloaded", version: "1.0.0" },
      { type: "restart" },
    ]);
    expect(s.state).toEqual({ status: "restarting", version: "1.0.0" });
    expect(run([{ type: "error", message: "Spawn failed." }], s).state).toEqual({
      status: "error",
      message: "Spawn failed.",
    });
  });
});

describe("error sentences", () => {
  it("names the common failures in one short sentence", () => {
    expect(friendlyError("Error: net::ERR_INTERNET_DISCONNECTED\n at foo")).toBe(
      "GitHub couldn't be reached. Check the connection and try again.",
    );
    expect(friendlyError("Error: ERR_UPDATER_CHANNEL_FILE_NOT_FOUND Cannot find latest.yml")).toBe(
      "The newest release on GitHub has no update file (latest.yml).",
    );
    expect(friendlyError("Error: sha512 checksum mismatch, expected x")).toMatch(/checksum/);
    expect(friendlyError("HttpError: 403 Forbidden rate limit exceeded")).toMatch(
      /Try again later/,
    );
  });

  it("otherwise keeps the first line, shortened", () => {
    expect(friendlyError("Error: something odd\n    at stack")).toBe("something odd");
    expect(friendlyError(`Error: ${"x".repeat(300)}`).length).toBe(158);
    expect(friendlyError("")).toBe("Something went wrong.");
  });
});

// main/updates.ts with Electron and electron-updater replaced.
const electron = vi.hoisted(() => ({
  isPackaged: false,
  version: "0.1.0-beta.1",
  handlers: {} as Record<string, (...args: unknown[]) => unknown>,
  sent: [] as unknown[],
  opened: [] as string[],
}));
const updaterMock = vi.hoisted(() => ({
  instances: [] as Array<
    Record<string, unknown> & { listeners: Record<string, (...a: unknown[]) => void> }
  >,
  calls: [] as string[],
  /** Makes what checkForUpdates resolves with; null by default. */
  checkResult: (() => null) as () => unknown,
  /** Runs inside quitAndInstall, to fail it the way electron-updater does. */
  onInstall: null as
    | null
    | ((updater: { listeners: Record<string, (...a: unknown[]) => void> }) => void),
}));

vi.mock("electron", () => ({
  app: {
    get isPackaged() {
      return electron.isPackaged;
    },
    getVersion: () => electron.version,
  },
  BrowserWindow: {
    getAllWindows: () => [
      {
        isDestroyed: () => false,
        webContents: { send: (_c: string, s: unknown) => electron.sent.push(s) },
      },
    ],
  },
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown) => {
      electron.handlers[channel] = fn;
    },
  },
  shell: {
    openExternal: async (url: string) => {
      electron.opened.push(url);
    },
  },
}));

vi.mock("electron-updater", () => {
  class FakeUpdater {
    kind = "nsis";
    listeners: Record<string, (...a: unknown[]) => void> = {};
    constructor() {
      updaterMock.instances.push(this as never);
    }
    on(event: string, fn: (...a: unknown[]) => void) {
      this.listeners[event] = fn;
      return this;
    }
    async checkForUpdates() {
      updaterMock.calls.push("check");
      return updaterMock.checkResult();
    }
    quitAndInstall(silent: boolean, forceRun: boolean) {
      updaterMock.calls.push(`quitAndInstall ${silent} ${forceRun}`);
      updaterMock.onInstall?.(this as never);
    }
  }
  return {
    NsisUpdater: FakeUpdater,
    MacUpdater: class extends FakeUpdater {
      override kind = "mac";
    },
  };
});

describe("main's updater", () => {
  const host = {
    connect: vi.fn(),
    stop: vi.fn(),
    shutdown: vi.fn(async () => {
      updaterMock.calls.push("host shutdown");
    }),
    resume: vi.fn(),
  };

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    electron.handlers = {};
    electron.sent = [];
    electron.opened = [];
    updaterMock.instances = [];
    updaterMock.calls = [];
    updaterMock.checkResult = () => null;
    updaterMock.onInstall = null;
    host.shutdown.mockImplementation(async () => {
      updaterMock.calls.push("host shutdown");
    });
    host.shutdown.mockClear();
    host.resume.mockClear();
    process.env.KEPLER_UPDATES = undefined;
    delete process.env.KEPLER_UPDATES;
  });
  afterEach(() => vi.useRealTimers());

  /** Windows unless said: the install flow, whatever OS runs the test. */
  async function start(dataDir: string, platform: NodeJS.Platform = "win32") {
    const { startUpdates } = await import("../src/main/updates");
    startUpdates(dataDir, host, platform);
  }

  it("on a Mac: only says a new version is out, never downloads, and Download opens its release page", async () => {
    electron.isPackaged = true;
    await start(process.env.TEMP as string, "darwin");
    const [updater] = updaterMock.instances;
    expect(updater?.kind).toBe("mac");
    expect(updater?.autoDownload).toBe(false);
    expect(updater?.autoInstallOnAppQuit).toBe(false);
    await electron.handlers["kepler:update:check"]?.();
    updater?.listeners["update-available"]?.({ version: "0.2.0" });
    const last = electron.sent.at(-1) as UpdateSnapshot;
    expect(last.mode).toBe("notify");
    expect(last.state).toEqual({ status: "available", version: "0.2.0" });
    expect(noticeVisible(last)).toBe(true);
    await electron.handlers["kepler:update:download"]?.();
    expect(electron.opened).toEqual([
      "https://github.com/ngotrunghieu7579-netizen/memento/releases/tag/v0.2.0",
    ]);
    // Nothing to install: Restart does nothing on a Mac.
    await electron.handlers["kepler:update:restart"]?.();
    expect(updaterMock.calls.some((c) => c.startsWith("quitAndInstall"))).toBe(false);
  });

  it("on Windows: the full download-and-restart updater", async () => {
    electron.isPackaged = true;
    await start(process.env.TEMP as string, "win32");
    const [updater] = updaterMock.instances;
    expect(updater?.kind).toBe("nsis");
    expect(updater?.autoDownload).toBe(true);
  });

  it("in a development build: never constructs the updater, never checks, says unavailable", async () => {
    electron.isPackaged = false;
    await start(process.env.TEMP as string);
    await vi.advanceTimersByTimeAsync(5 * 60 * 60 * 1000);
    expect(updaterMock.instances).toHaveLength(0);
    expect(updaterMock.calls).toEqual([]);
    const snapshot = (await electron.handlers["kepler:update:check"]?.()) as UpdateSnapshot;
    expect(snapshot.state).toEqual({ status: "unavailable" });
    await electron.handlers["kepler:update:restart"]?.();
    expect(host.shutdown).not.toHaveBeenCalled();
  });

  it("installed with KEPLER_UPDATES=off: the same", async () => {
    electron.isPackaged = true;
    process.env.KEPLER_UPDATES = "off";
    await start(process.env.TEMP as string);
    expect(updaterMock.instances).toHaveLength(0);
  });

  it.each(["0.1.0-beta-4", "0.1.0-beta-4.1"])(
    "keeps the hyphenated beta %s on the beta channel without allowing downgrades",
    async (version) => {
      electron.isPackaged = true;
      electron.version = version;
      await start(process.env.TEMP as string);
      const updater = updaterMock.instances[0];
      expect(updater?.channel).toBe("beta");
      expect(updater?.allowDowngrade).toBe(false);
      await electron.handlers["kepler:update:check"]?.();
      updater?.listeners.error?.({ code: "ERR_UPDATER_NO_PUBLISHED_VERSIONS" });
      expect(JSON.stringify(electron.sent.at(-1))).toContain("No compatible release");
    },
  );

  it("leaves other pre-release builds on their own channel", async () => {
    electron.isPackaged = true;
    electron.version = "0.1.0-beta.1";
    await start(process.env.TEMP as string);
    expect(updaterMock.instances[0]?.channel).not.toBe("beta");
  });

  it("installed: never installs on quit, takes pre-releases on a beta build, checks after start and every 4 hours", async () => {
    electron.isPackaged = true;
    electron.version = "0.1.0-beta.1";
    await start(process.env.TEMP as string);
    const updater = updaterMock.instances[0];
    expect(updater).toBeDefined();
    expect(updater?.autoInstallOnAppQuit).toBe(false);
    expect(updater?.autoDownload).toBe(true);
    expect(updater?.allowPrerelease).toBe(true);
    expect(updater?.allowDowngrade).toBe(false);
    expect(updaterMock.calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(updaterMock.calls).toEqual(["check"]);
    // Nothing came back yet: still checking, so the next tick doesn't ask again. Then it answers.
    updater?.listeners["update-not-available"]?.({});
    await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000);
    expect(updaterMock.calls).toEqual(["check", "check"]);
  });

  it("a stable build takes stable releases only", async () => {
    electron.isPackaged = true;
    electron.version = "1.0.0";
    await start(process.env.TEMP as string);
    expect(updaterMock.instances[0]?.allowPrerelease).toBe(false);
    electron.version = "0.1.0-beta.1";
  });

  it("restart: stops the back end first, then runs the installer silently and opens Kepler again", async () => {
    electron.isPackaged = true;
    await start(process.env.TEMP as string);
    const updater = updaterMock.instances[0];
    // Not ready: the click does nothing.
    await electron.handlers["kepler:update:restart"]?.();
    expect(updaterMock.calls).toEqual([]);

    updater?.listeners["update-available"]?.({ version: "0.1.0-beta.2" });
    updater?.listeners["update-downloaded"]?.({ version: "0.1.0-beta.2" });
    const last = electron.sent.at(-1) as UpdateSnapshot;
    expect(last.state).toEqual({ status: "ready", version: "0.1.0-beta.2" });

    await electron.handlers["kepler:update:restart"]?.();
    // Not silent: the installer shows its progress bar, then opens Kepler again (--force-run).
    expect(updaterMock.calls).toEqual(["host shutdown", "quitAndInstall false true"]);
  });

  it("an error after the hand-over to the installer is shown, but the quitting app keeps its back end down", async () => {
    electron.isPackaged = true;
    await start(process.env.TEMP as string);
    const updater = updaterMock.instances[0];
    updater?.listeners["update-available"]?.({ version: "2.0.0" });
    updater?.listeners["update-downloaded"]?.({ version: "2.0.0" });
    await electron.handlers["kepler:update:restart"]?.();
    updater?.listeners.error?.(new Error("spawn EACCES"));
    expect(host.resume).not.toHaveBeenCalled();
    expect((electron.sent.at(-1) as UpdateSnapshot).state.status).toBe("error");
  });

  it("a background download that fails is not an unhandled rejection: the error event says it", async () => {
    electron.isPackaged = true;
    await start(process.env.TEMP as string);
    let download: Promise<unknown> | undefined;
    // Made when the check runs, as electron-updater does; it rejects a tick later.
    updaterMock.checkResult = () => {
      download = Promise.reject(new Error("net::ERR_CONNECTION_RESET"));
      return { downloadPromise: download };
    };
    await vi.advanceTimersByTimeAsync(30_000);
    // Vitest fails the run on an unhandled rejection: main must have attached a handler.
    expect(download).toBeDefined();
    await expect(download).rejects.toThrow();
  });

  it("an error during the back end's shutdown: no installer, and the back end comes back", async () => {
    electron.isPackaged = true;
    await start(process.env.TEMP as string);
    const updater = updaterMock.instances[0];
    updater?.listeners["update-available"]?.({ version: "2.0.0" });
    updater?.listeners["update-downloaded"]?.({ version: "2.0.0" });
    host.shutdown.mockImplementation(async () => {
      updaterMock.calls.push("host shutdown");
      updater?.listeners.error?.(new Error("late failure"));
    });
    await electron.handlers["kepler:update:restart"]?.();
    expect(updaterMock.calls).toEqual(["host shutdown"]);
    expect(host.resume).toHaveBeenCalledOnce();
  });

  it("an installer that fails at once brings the back end back; an error after hand-over doesn't", async () => {
    electron.isPackaged = true;
    await start(process.env.TEMP as string);
    const updater = updaterMock.instances[0];
    updater?.listeners["update-available"]?.({ version: "2.0.0" });
    updater?.listeners["update-downloaded"]?.({ version: "2.0.0" });
    updaterMock.onInstall = (u) => u.listeners.error?.(new Error("No update filepath provided"));
    await electron.handlers["kepler:update:restart"]?.();
    expect(host.resume).toHaveBeenCalledOnce();

    // A second run where quitAndInstall hands over, then a late spawn error while the app quits.
    vi.resetModules();
    updaterMock.instances = [];
    updaterMock.onInstall = null;
    host.resume.mockClear();
    await start(process.env.TEMP as string);
    const second = updaterMock.instances[0];
    second?.listeners["update-available"]?.({ version: "2.0.0" });
    second?.listeners["update-downloaded"]?.({ version: "2.0.0" });
    await electron.handlers["kepler:update:restart"]?.();
    second?.listeners.error?.(new Error("spawn ENOENT"));
    expect(host.resume).not.toHaveBeenCalled();
  });
});
