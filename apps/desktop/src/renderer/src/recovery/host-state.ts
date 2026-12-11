// The back end's state as main reports it (main/host.ts), and what the window adds to Copy
// diagnostics. Types only from the back end.
import type { HostProblem } from "@kepler/backend/protocol";
import { useEffect, useState } from "react";
import type { RpcClient } from "../rpc";

export type HostState =
  | { status: "starting" }
  | { status: "ready" }
  | { status: "failed"; problem: HostProblem };

/** Follows main's state of the back end. Starts as "starting" until main answers. */
export function useHostState(): HostState {
  const [state, setState] = useState<HostState>({ status: "starting" });
  useEffect(() => {
    const kepler = window.kepler;
    if (!kepler?.hostState) return;
    let live = true;
    const off = kepler.onHostState?.((next) => setState(next));
    void Promise.resolve(kepler.hostState()).then((next) => {
      if (live && next?.status) setState(next);
    });
    return () => {
      live = false;
      if (typeof off === "function") off();
    };
  }, []);
  return state;
}

const STATE_WORDS = {
  connected: "connected",
  not_connected: "not connected",
  out_of_date: "needs reconnecting",
};

/**
 * The lines the window adds to Copy diagnostics: each client's connection and the job counts,
 * asked of the back end with a short limit. Never memory text or titles.
 */
export async function diagnosticsExtra(
  rpc: Pick<RpcClient, "call">,
  waitMs = 3000,
): Promise<string> {
  try {
    const status = await Promise.race([
      rpc.call("jobStatus", {}),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), waitMs)),
    ]);
    return [
      `Claude Code: ${STATE_WORDS[status.claudeCode]}`,
      `Claude Desktop: ${STATE_WORDS[status.claudeDesktop]}`,
      `Codex: ${STATE_WORDS[status.codex]}`,
      `Jobs: ${status.waiting} waiting, ${status.running} running, ${status.failed} failed, ${status.waitingForClaude} waiting for Claude${status.paused ? ", summaries paused" : ""}`,
    ].join("\n");
  } catch {
    return "Clients and jobs: the back end didn't answer.";
  }
}
