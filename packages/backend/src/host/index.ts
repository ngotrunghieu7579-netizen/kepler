// Entry for the app's back-end host, run by Electron as a utilityProcess.
// Electron's types are described structurally here: @kepler/backend never imports Electron.

import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { realDesktopProcessDeps } from "../connect/desktop-process.js";
import { openStore } from "../db/open.js";
import { DB_FILE, resolveDataDir } from "../db/paths.js";
import { runDoctor } from "../doctor.js";
import { startPassageBackfill } from "../embed/passages.js";
import { kickWorkerIfRunnable } from "../jobs/kick.js";
import { liveWorkerPid } from "../jobs/state.js";
import { removeLeftovers } from "../ops-app-only/leftovers.js";
import {
  BACKUP_CHECK_MS,
  BACKUP_DELAY_MS,
  createHost,
  DOC_SCAN_DELAY_MS,
  KICK_CHECK_MS,
  MODEL_INSTALL_DELAY_MS,
  MODEL_INSTALL_RETRY_MS,
  SKILL_SCAN_DELAY_MS,
  WARM_UP_DELAY_MS,
} from "./host.js";
import { connectTargetFor } from "./node-exe.js";
import type { ChangesEvent, ConnectRunEvent, HostRequest } from "./protocol.js";
import { classifyOpenError, type HostProblem, hostProblem, recoveryHandler } from "./recovery.js";

interface PortLike {
  on(event: "message", listener: (e: { data: unknown }) => void): void;
  on(event: "close", listener: () => void): void;
  postMessage(message: unknown): void;
  start(): void;
}

interface ParentPortLike {
  on(event: "message", listener: (e: { data: unknown; ports: PortLike[] }) => void): void;
  postMessage(message: unknown): void;
}

/**
 * Messages from Electron's main process. `shutdown` comes before an update installs: the host ends
 * the worker it may have started, closes the database and exits.
 */
export type FromMain = { type: "connect" } | { type: "shutdown" };
/** Messages to Electron's main process. */
export type ToMain =
  | { type: "ready"; doctor: Awaited<ReturnType<typeof runDoctor>> }
  | { type: "error"; message: string }
  | { type: "fatal"; problem: HostProblem };

const POLL_MS = 300;
const PRUNE_MS = 60 * 60 * 1000;

const parentPort = (process as unknown as { parentPort?: ParentPortLike }).parentPort;
if (!parentPort) {
  process.stderr.write("The back-end host must be started by Electron as a utilityProcess.\n");
  process.exit(1);
}

const port0 = parentPort;

/** Tells main about a problem, once per distinct message (polling would repeat it every 300 ms). */
let lastError = "";
function reportError(error: Error): void {
  if (error.message === lastError) return;
  lastError = error.message;
  port0.postMessage({ type: "error", message: error.message } satisfies ToMain);
}

// A database that can't be opened, or that a newer Kepler made, is not a crash: the host stays up in
// recovery mode, main shows the recovery screen, and nothing restarts in a loop.
let problem: HostProblem | null = null;
let opened: ReturnType<typeof openStore> | null = null;
try {
  opened = openStore();
  if (opened.readOnly) {
    problem = hostProblem("newer", join(opened.dataDir, DB_FILE));
    opened.close();
    opened = null;
  }
} catch (error) {
  problem = classifyOpenError(error, resolveDataDir());
}
if (problem || !opened) {
  recover(problem ?? hostProblem("unreadable", join(resolveDataDir(), DB_FILE)));
} else {
  serve(opened);
}

function recover(found: HostProblem): void {
  const answer = recoveryHandler(resolveDataDir(), found, reportError);
  port0.postMessage({ type: "fatal", problem: found } satisfies ToMain);
  port0.on("message", (e) => {
    // No database is open in recovery mode: before an update there is nothing to close.
    if ((e.data as FromMain)?.type === "shutdown") process.exit(0);
    if ((e.data as FromMain)?.type !== "connect") return;
    for (const port of e.ports) {
      port.on("message", (m) => {
        void answer(m.data as HostRequest).then((response) => port.postMessage(response));
      });
      port.start();
    }
  });
}

function serve(store: ReturnType<typeof openStore>): void {
  startPassageBackfill(store);
  // kepler.js is built next to host.js. Electron's executable runs it as plain Node with ELECTRON_RUN_AS_NODE.
  const KEPLER_JS = fileURLToPath(new URL("./kepler.js", import.meta.url));
  // Connecting points Claude at this build's kepler.js: the installed one in resources/kepler (no frozen
  // copy: the path is stable), or the checkout's dist in development.
  const ports = new Set<PortLike>();
  const host = createHost(store, {
    connect: connectTargetFor(KEPLER_JS) ?? undefined,
    // Refuses (sees no process) outside the installed app and in any sandbox.
    desktopProcess: realDesktopProcessDeps(process.env),
    onConnectRun: (run) => {
      const event: ConnectRunEvent = { event: "connectRun", run };
      for (const port of ports) port.postMessage(event);
    },
    onError: reportError,
    warmUpDelayMs: WARM_UP_DELAY_MS,
    // The installed app installs its models by itself (main sets KEPLER_AUTO_MODELS=1 when packaged);
    // the dev app, the dev bridge and the e2e tests leave it unset and never download on their own.
    models:
      process.env.KEPLER_AUTO_MODELS === "1"
        ? { delayMs: MODEL_INSTALL_DELAY_MS, retryMs: MODEL_INSTALL_RETRY_MS }
        : undefined,
    backups: { delayMs: BACKUP_DELAY_MS, checkMs: BACKUP_CHECK_MS },
    kickCheckMs: KICK_CHECK_MS,
    docs: { scanDelayMs: DOC_SCAN_DELAY_MS },
    skills: { scanDelayMs: SKILL_SCAN_DELAY_MS },
    kickWorker: () =>
      kickWorkerIfRunnable(store, KEPLER_JS, { ...process.env, ELECTRON_RUN_AS_NODE: "1" }),
  });

  function attach(port: PortLike): void {
    ports.add(port);
    port.on("message", (e) => {
      // handle() never rejects: errors become error responses.
      void host
        .handle(e.data as HostRequest)
        .then((response) => port.postMessage(response))
        .catch(reportError);
    });
    port.on("close", () => ports.delete(port));
    port.start();
  }

  port0.on("message", (e) => {
    const message = e.data as FromMain;
    // Main sends a fresh port each time the window (re)loads or the host restarts.
    if (message?.type === "connect") for (const port of e.ports) attach(port);
    else if (message?.type === "shutdown") shutDown();
  });

  /**
   * Before an update. The installer stops every process that runs from the install folder, then
   * replaces the files. End the detached worker this host may have started (it runs Kepler.exe from
   * there) and close the database now, so nothing of the app's own is left for the installer to kill.
   * A killed worker is safe: SQLite's journal undoes its open write, and the next drain queues its
   * 'running' job again. Main kills this process if it takes too long.
   */
  function shutDown(): void {
    for (const timer of timers) clearInterval(timer);
    const pid = liveWorkerPid(store.db);
    if (pid !== null && pid !== process.pid) endProcessTree(pid);
    try {
      host.close();
      store.close();
    } catch (error) {
      reportError(error as Error);
    }
    process.exit(0);
  }

  const timers: NodeJS.Timeout[] = [];
  timers.push(
    setInterval(() => {
      const changes = host.pollChanges();
      if (changes.length === 0) return;
      const event: ChangesEvent = { event: "changes", changes };
      for (const port of ports) port.postMessage(event);
    }, POLL_MS),
  );

  host.pruneChanges();
  timers.push(setInterval(() => host.pruneChanges(), PRUNE_MS));
  // A host or worker killed mid-backup or mid-summary leaves files behind (G-29).
  removeLeftovers(store.dataDir);

  // Reports the native modules loaded inside the utilityProcess. No keyring probe: the app
  // must not write a credential on every start, and the slice doesn't need the keyring.
  runDoctor({ dataDir: store.dataDir, keyring: false, embedding: false })
    .then((doctor) => port0.postMessage({ type: "ready", doctor } satisfies ToMain))
    .catch((error: unknown) =>
      reportError(error instanceof Error ? error : new Error(String(error))),
    );
}

/**
 * Ends a process and the processes it started: the worker may be running a `claude -p` summary,
 * which would otherwise go on, on the user's subscription, with its Kepler MCP gone. On Windows
 * `process.kill` ends only the one process, so taskkill /T does the tree. Best effort: the
 * installer stops what is left under the install folder anyway.
 */
function endProcessTree(pid: number): void {
  try {
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
        timeout: 4000,
        windowsHide: true,
      });
    } else {
      process.kill(pid);
    }
  } catch {
    // Already gone, or not ours to end.
  }
}
