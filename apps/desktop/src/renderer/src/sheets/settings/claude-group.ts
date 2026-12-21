// Connected agents shows Claude as one agent (Agreed 2026-12-21): one row headed "Claude" with a
// row under it for each Claude app on this PC. Each app keeps its own connection, its own control
// and its own words (Claude Code has hooks, Claude Desktop sums up chats when asked), because they
// are two config files. Claude counts as connected when either app is. No React here.
import { agentKey, type ConnectClient } from "../../data/agents";
import { CLIENT_NAMES, listNames } from "../../data/connect-copy";

/** What a row says about its agent: its files' state, or that it isn't on this PC. */
export type Shown = "connected" | "out_of_date" | "not_connected" | "missing";

/** How many agents a person sees among these clients: both Claude apps count once. */
export function agentCount(clients: readonly ConnectClient[]): number {
  return new Set(clients.map(agentKey)).size;
}

/** How many agents are connected: Claude is, when either Claude app is. */
export function connectedAgentCount(
  rows: readonly { client: ConnectClient; shown: Shown }[],
): number {
  return agentCount(rows.filter((r) => r.shown === "connected").map((r) => r.client));
}

/** Whether a client is one of the Claude apps, drawn under the Claude row. */
export function inClaudeGroup(client: ConnectClient): boolean {
  return agentKey(client) === "claude-code";
}

/**
 * The Claude row's one line: which Claude apps are connected, or which need a look. Reads the
 * apps' rows, so a run that just connected counts before the status read says so.
 */
export function claudeSummary(rows: readonly { client: ConnectClient; shown: Shown }[]): string {
  const here = rows.filter((r) => r.shown !== "missing");
  const on = here.filter((r) => r.shown === "connected").map((r) => CLIENT_NAMES[r.client]);
  const stale = here.filter((r) => r.shown === "out_of_date").map((r) => CLIENT_NAMES[r.client]);
  if (stale.length > 0)
    return `${listNames(stale)} ${stale.length > 1 ? "need" : "needs"} reconnecting`;
  if (on.length > 0 && on.length === here.length)
    return here.length > 1 ? "Connected in both Claude apps" : `Connected in ${on[0]}`;
  if (on.length > 0) return `Connected in ${listNames(on)} only`;
  return here.length > 1 ? "Claude Code and Claude Desktop share one memory" : "Not connected";
}

/**
 * The list in the order it's drawn: each item is one agent's row, or the Claude row with its apps.
 * The Claude row takes the place of its first app in `sorted`, so it sorts by the app that needs
 * a look most.
 */
export function groupRows<T extends { client: ConnectClient }>(
  sorted: readonly T[],
): ({ kind: "one"; row: T } | { kind: "claude"; rows: T[] })[] {
  const claude = sorted.filter((r) => inClaudeGroup(r.client));
  const out: ({ kind: "one"; row: T } | { kind: "claude"; rows: T[] })[] = [];
  let placed = false;
  for (const row of sorted) {
    if (!inClaudeGroup(row.client)) out.push({ kind: "one", row });
    else if (!placed) {
      out.push({ kind: "claude", rows: claude });
      placed = true;
    }
  }
  return out;
}
