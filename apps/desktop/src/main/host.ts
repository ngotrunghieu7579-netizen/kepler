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

export interface HostSupervisor {
  /** Hands the window a port to the current host. Call on every (re)load of the window. */
  connect(win: BrowserWindow): void;
  stop(): void;
}

export function superviseHost(entry: string, dataDir: string): HostSupervisor {
  let child: UtilityProcess;
  let stopping = false;

  function start(): void {
    child = utilityProcess.fork(entry, [], {
      serviceName: "Kepler back end",
      stdio: "pipe",
      env: hostEnv(process.env, dataDir, app.isPackaged, process.execPath),
    });
    child.stdout?.on("data", (d: Buffer) => process.stdout.write(`[host] ${d}`));
    child.stderr?.on("data", (d: Buffer) => process.stderr.write(`[host] ${d}`));
    child.on("message", (message: ToMain) => {
      if (message.type === "ready") console.log(`[host] ready ${JSON.stringify(message.doctor)}`);
      else console.error(`[host] error ${message.message}`);
    });
    child.on("exit", (code) => {
      if (stopping) return;
      // The renderer's waiting calls time out and say so; new calls go to the new host.
      console.error(`[host] exited with code ${code}; restarting`);
      setTimeout(() => {
        if (stopping) return;
        start();
        for (const win of BrowserWindow.getAllWindows()) supervisor.connect(win);
      }, RESTART_DELAY_MS);
    });
  }

  const supervisor: HostSupervisor = {
    connect(win) {
      const { port1, port2 } = new MessageChannelMain();
      child.postMessage({ type: "connect" }, [port1]);
      win.webContents.postMessage("kepler:port", null, [port2]);
    },
    stop() {
      stopping = true;
      child.kill();
    },
  };

  start();
  return supervisor;
}
