// Runs the back-end host (a utilityProcess running @kepler/backend), restarts it if it dies,
// and hands every window a fresh port to it.
import {
  app,
  BrowserWindow,
  MessageChannelMain,
  type UtilityProcess,
  utilityProcess,
} from "electron";
import { hostEnv } from "./host-env";

type ToMain =
  | { type: "ready"; doctor: Record<string, unknown> }
  | { type: "error"; message: string };

const RESTART_DELAY_MS = 1000;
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
}

export function superviseHost(entry: string, dataDir: string): HostSupervisor {
  let child: UtilityProcess;
  let exited = false;
  let stopping = false;

  function start(): void {
    exited = false;
    const current = utilityProcess.fork(entry, [], {
      serviceName: "Kepler back end",
      stdio: "pipe",
      env: hostEnv(process.env, dataDir, app.isPackaged, process.execPath),
    });
    child = current;
    current.stdout?.on("data", (d: Buffer) => process.stdout.write(`[host] ${d}`));
    current.stderr?.on("data", (d: Buffer) => process.stderr.write(`[host] ${d}`));
    current.on("message", (message: ToMain) => {
      if (message.type === "ready") console.log(`[host] ready ${JSON.stringify(message.doctor)}`);
      else console.error(`[host] error ${message.message}`);
    });
    current.on("exit", (code) => {
      if (current !== child) return;
      exited = true;
      if (stopping) return;
      // The renderer's waiting calls time out and say so; new calls go to the new host.
      console.error(`[host] exited with code ${code}; restarting`);
      setTimeout(() => {
        if (stopping) return;
        start();
        reconnectAll();
      }, RESTART_DELAY_MS);
    });
  }

  function reconnectAll(): void {
    for (const win of BrowserWindow.getAllWindows()) supervisor.connect(win);
  }

  const supervisor: HostSupervisor = {
    connect(win) {
      if (exited) return;
      const { port1, port2 } = new MessageChannelMain();
      child.postMessage({ type: "connect" }, [port1]);
      win.webContents.postMessage("kepler:port", null, [port2]);
    },
    stop() {
      stopping = true;
      if (!exited) child.kill();
    },
    shutdown() {
      stopping = true;
      if (exited) return Promise.resolve();
      const current = child;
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
      start();
      reconnectAll();
    },
  };

  start();
  return supervisor;
}
