// Runs the back-end host (a utilityProcess running @kepler/backend), restarts it if it dies,
// and hands every window a fresh port to it. A host that can't open the database says so and
// stays up in recovery mode; one that dies while starting is restarted at most MAX_FAILED_STARTS
// times in a row. Either way the window is told, and shows the recovery screen.
import type { HostProblem } from "@kepler/backend/protocol";
import {
  app,
  BrowserWindow,
  MessageChannelMain,
  type UtilityProcess,
  utilityProcess,
} from "electron";
import { hostEnv } from "./host-env";
import type { AppLog } from "./log";

type ToMain =
  | { type: "ready"; doctor: Record<string, unknown> }
  | { type: "error"; message: string }
  | { type: "fatal"; problem: HostProblem };

export type HostState =
  | { status: "starting" }
  | { status: "ready" }
  | { status: "failed"; problem: HostProblem };

/** A host that dies before it is ready this many times in a row is not started again until Try again. */
export const MAX_FAILED_STARTS = 3;
const RESTART_DELAY_MS = 1000;
/** The longest wait between two restarts, however many starts have failed. */
const MAX_RESTART_DELAY_MS = 5000;
/**
 * How long after its back-end files were written an install still counts as fresh. An update's
 * silent installer copies thousands of files for a minute or two; a Kepler opened meanwhile finds
 * some of them missing (ERR_MODULE_NOT_FOUND), so while the files are this new it keeps trying.
 */
export const FRESH_INSTALL_MS = 10 * 60 * 1000;
/** How long the host gets to end the worker and close the database before it is killed. */
const SHUTDOWN_TIMEOUT_MS = 5000;

export interface HostSupervisor {
  /** Hands the window a port to the current host. Call on every (re)load of the window. */
  connect(win: BrowserWindow): void;
  /** Kills the host at once. For quitting. */
  stop(): void;
  /**
   * Asks the host to end the worker it may have started, close the database and exit; kills it
   * after SHUTDOWN_TIMEOUT_MS. Resolves once it is gone. It is not restarted until `resume()`. For an update.
   */
  shutdown(): Promise<void>;
  /** Starts the host again after `shutdown()` (the update didn't start), and reconnects every window. */
  resume(): void;
  /** Starts the host again from scratch (Try again on the recovery screen). */
  retry(): void;
  state(): HostState;
}

export interface SuperviseOptions {
  log?: AppLog;
  /** Called whenever the state changes. */
  onState?: (state: HostState) => void;
  /** True while an installer may still be writing the back end's files: failed starts never give up then. */
  stillInstalling?: () => boolean;
}

/** Whether files last written at `writtenAtMs` are new enough that an installer may still be at work. Pure. */
export function isFreshInstall(writtenAtMs: number | undefined, nowMs: number): boolean {
  if (writtenAtMs === undefined || !Number.isFinite(writtenAtMs)) return false;
  return nowMs - writtenAtMs < FRESH_INSTALL_MS;
}

/** The wait before restart number `failedStarts`: 1 s, doubling, at most 5 s. Pure. */
export function restartDelay(failedStarts: number): number {
  return Math.min(RESTART_DELAY_MS * 2 ** Math.max(0, failedStarts - 1), MAX_RESTART_DELAY_MS);
}

/**
 * The line of a host's stderr worth showing: the last `Error ...` or `TypeError: ...` line, not
 * the "Node.js v24..." footer Node prints after it. Undefined when the text has none. Pure.
 */
export function errorLine(text: string): string | undefined {
  const lines = text.split(/\r?\n/).map((line) => line.trim());
  return lines.filter((line) => /^[A-Za-z]*Error\b/.test(line)).pop();
}

/** The failure count after a host exit, and whether to give up. Pure, for the tests. */
export function afterExit(
  failedStarts: number,
  wasUp: boolean,
  stillInstalling = false,
): { failedStarts: number; giveUp: boolean } {
  // A host that was up and then died gets a fresh count: only failed starts in a row give up.
  if (wasUp) return { failedStarts: 0, giveUp: false };
  const next = failedStarts + 1;
  return { failedStarts: next, giveUp: next >= MAX_FAILED_STARTS && !stillInstalling };
}

export function superviseHost(
  entry: string,
  dataDir: string,
  options: SuperviseOptions = {},
): HostSupervisor {
  const { log } = options;
  let child: UtilityProcess | null = null;
  let stopping = false;
  /** The current host process has exited (or none was started yet). */
  let exited = true;
  let generation = 0;
  let failedStarts = 0;
  let state: HostState = { status: "starting" };
  let lastError = "";

  const setState = (next: HostState) => {
    state = next;
    options.onState?.(next);
  };

  function start(): void {
    const mine = ++generation;
    // Up: it said ready, or it is in recovery mode. An exit after that is not a failed start.
    let up = false;
    const proc = utilityProcess.fork(entry, [], {
      serviceName: "Memento back end",
      stdio: "pipe",
      env: hostEnv(process.env, dataDir, app.isPackaged, process.execPath),
    });
    child = proc;
    exited = false;
    proc.stdout?.on("data", (d: Buffer) => process.stdout.write(`[host] ${d}`));
    proc.stderr?.on("data", (d: Buffer) => {
      process.stderr.write(`[host] ${d}`);
      const text = String(d).trim();
      if (text) {
        // Node prints its version after the error: keep the error line, never let the footer replace it.
        lastError = errorLine(text) ?? (lastError || (text.split(/\r?\n/).slice(-1)[0] ?? text));
        log?.write(`[host] ${text}`);
      }
    });
    proc.on("message", (message: ToMain) => {
      if (mine !== generation) return;
      if (message.type === "ready") {
        up = true;
        failedStarts = 0;
        console.log(`[host] ready ${JSON.stringify(message.doctor)}`);
        log?.write("[host] ready");
        setState({ status: "ready" });
      } else if (message.type === "fatal") {
        up = true;
        failedStarts = 0;
        log?.write(
          `[host] can't open the data: ${message.problem.kind} ${message.problem.detail ?? ""}`,
        );
        setState({ status: "failed", problem: message.problem });
      } else {
        lastError = message.message;
        console.error(`[host] error ${message.message}`);
        log?.write(`[host] error ${message.message}`);
      }
    });
    proc.on("exit", (code) => {
      if (mine === generation) exited = true;
      if (stopping || mine !== generation) return;
      const next = afterExit(failedStarts, up, options.stillInstalling?.() ?? false);
      failedStarts = next.failedStarts;
      log?.write(`[host] exited with code ${code}`);
      if (next.giveUp) {
        console.error(
          `[host] exited with code ${code}; ${MAX_FAILED_STARTS} failed starts, giving up`,
        );
        setState({
          status: "failed",
          problem: {
            kind: "crashed",
            message: "Memento's back end stopped while starting, three times in a row.",
            path: dataDir,
            detail: lastError || `exit code ${code}`,
            canRestore: false,
          },
        });
        return;
      }
      // The renderer's waiting calls time out and say so; new calls go to the new host.
      console.error(`[host] exited with code ${code}; restarting`);
      setState({ status: "starting" });
      setTimeout(() => {
        if (stopping || mine !== generation) return;
        start();
        for (const win of BrowserWindow.getAllWindows()) supervisor.connect(win);
      }, restartDelay(failedStarts));
    });
  }

  const supervisor: HostSupervisor = {
    connect(win) {
      if (!child) return;
      const { port1, port2 } = new MessageChannelMain();
      child.postMessage({ type: "connect" }, [port1]);
      win.webContents.postMessage("kepler:port", null, [port2]);
    },
    stop() {
      stopping = true;
      child?.kill();
    },
    shutdown() {
      stopping = true;
      const current = child;
      if (!current || exited) return Promise.resolve();
      return new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          current.kill();
          resolve();
        }, SHUTDOWN_TIMEOUT_MS);
        current.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
        current.postMessage({ type: "shutdown" });
      });
    },
    resume() {
      if (!stopping) return;
      stopping = false;
      if (!exited) return;
      setState({ status: "starting" });
      start();
      for (const win of BrowserWindow.getAllWindows()) supervisor.connect(win);
    },
    retry() {
      const old = child;
      generation++; // the old host's exit and messages no longer count
      old?.kill();
      failedStarts = 0;
      lastError = "";
      setState({ status: "starting" });
      start();
      for (const win of BrowserWindow.getAllWindows()) supervisor.connect(win);
    },
    state: () => state,
  };

  start();
  return supervisor;
}
