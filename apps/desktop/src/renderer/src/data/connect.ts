// Connecting Claude, held outside any component (area 1, part 2): the status of each client, the
// one-tap run and its progress, Disconnect and the silent repair after an update. Settings, first
// run, the status chip, Activity and Ctrl+K all read this one store, so a result survives a
// section unmounting or a page change, and only one connect can run at a time (CF-16, CF-27).
//
// connectionStatus is costly (it looks for programs and asks Windows), so it is read on start,
// when a run or a disconnect ends, and when the person asks: never on a timer. A run is followed
// by the host's connectRun events, and by a connectRun poll every 2 s only while it runs.
import type {
  ConnectFailureInfo,
  ConnectionStatus,
  ConnectRun,
  ConnectRunClient,
  RestartResult,
} from "@kepler/backend/protocol";
import { useEffect, useSyncExternalStore } from "react";
import { rpc } from "../host";
import { isStillRunning, type RpcClient, RpcError } from "../rpc";
import { type ConnectClient, normalizeFailure } from "./connect-copy";

/** How one Disconnect ended. `left`: Claude Code still has Kepler's plugin (manual steps left, CF-25). */
export type DisconnectOutcome =
  | { client: ConnectClient; kind: "done"; backupFolders: string[] }
  | { client: ConnectClient; kind: "nothing" }
  | { client: ConnectClient; kind: "left" }
  /** Past the time limit: the host may still finish it. Busy until the status is read again. */
  | { client: ConnectClient; kind: "still_running" }
  | { client: ConnectClient; kind: "failed"; failure: ConnectFailureInfo };

/** How Restart Claude Desktop ended: the host's answer, or a call that failed (no message kept). */
export type RestartOutcome = { kind: "result"; result: RestartResult } | { kind: "failed" };

export interface ConnectSnapshot {
  /** Null until the first read answers: nothing is known about any client yet (CF-5). */
  status: ConnectionStatus | null;
  /** The last read failed: show an error with Try again (CF-21). */
  statusError: boolean;
  /** A read is going. */
  checking: boolean;
  /** The run going, or the last one. */
  run: ConnectRun | null;
  /** The tap itself failed before any run started. */
  connectFailure: ConnectFailureInfo | null;
  /** The clients the failed tap named (null: the default, the Claude apps); Try again repeats them. */
  connectFailureClients: ConnectClient[] | null;
  /**
   * The silent repair is going: say "Updating Kepler's connection…". Only once the back end has
   * said it repairs (its repair run started), never while it decides.
   */
  repairing: boolean;
  /**
   * The silent repair's call is out and the back end hasn't said whether it repairs: say nothing
   * about connections yet (neither "Updating…" nor "needs reconnecting").
   */
  repairDeciding: boolean;
  /** The client being disconnected. */
  disconnecting: ConnectClient | null;
  /** How the last Disconnect ended. */
  disconnect: DisconnectOutcome | null;
  /** A tap, a run, a disconnect, a repair or a restart is going: nothing else may start. */
  busy: boolean;
  /** Restart Claude Desktop is going (held here, so a remount can't start a second). */
  restarting: boolean;
  /** How the last restart ended; cleared when a new run starts. */
  restart: RestartOutcome | null;
  /** The run just ended and no status read has answered since (its lines stand as they are). */
  runUnconfirmed: boolean;
}

export interface ConnectStore {
  subscribe(listener: () => void): () => void;
  getSnapshot(): ConnectSnapshot;
  /** Reads the status once, then repairs once if something is out of date. Safe to call again. */
  start(): void;
  /** Reads connectionStatus (Try again, Check again). */
  refreshStatus(): Promise<void>;
  /** The one tap. Does nothing while anything is going. */
  connectAll(clients?: ConnectClient[]): Promise<void>;
  /** Plans and applies a disconnect; plans again once when the plan went stale. */
  disconnect(client: ConnectClient): Promise<void>;
  /** The silent repair, once per store, when a client on this PC is out of date. */
  repairOnce(): Promise<void>;
  /** Restart Claude Desktop; one at a time. The status is read again after. */
  restartDesktop(): Promise<void>;
  dispose(): void;
}

type StoreRpc = Pick<RpcClient, "call" | "onConnectRun" | "onReconnect">;

export interface ConnectStoreOptions {
  rpc: StoreRpc;
  /** How often a running run is asked for. */
  pollMs?: number;
  /** Repair once after the first status read that works (off for tests that don't want it). */
  autoRepair?: boolean;
  now?: () => string;
}

const UNKNOWN: ConnectFailureInfo = { code: "unknown", action: "try_again" };

/** Polls that fail in a row before a running run counts as lost (a host that never answers). */
const POLL_FAILURES = 3;

/** The same run: ids restart with the back end, so the start time tells two runs apart. */
function sameRun(a: ConnectRun | null, b: ConnectRun | null): boolean {
  return !!a && !!b && a.id === b.id && a.startedAt === b.startedAt;
}

/** Whether a client is on this PC: null while nothing is known (CF-5: unknown is not found). */
export function presence(status: ConnectionStatus | null, client: ConnectClient): boolean | null {
  if (!status) return null;
  if (client === "claude-code") return status.claudeCode.present;
  if (client === "claude-desktop") return status.claudeDesktop.present;
  return status.codex.present;
}

/**
 * What the one tap would do for the Claude apps on this PC: connect, reconnect (something is out
 * of date), or nothing (all connected, none on this PC, or not known yet). Codex has its own button.
 */
export function primaryAction(status: ConnectionStatus | null): "connect" | "reconnect" | null {
  if (!status) return null;
  const apps = [status.claudeCode, status.claudeDesktop].filter((c) => c.present);
  const left = apps.filter((c) => c.state !== "connected");
  if (left.length === 0) return null;
  return left.some((c) => c.state === "out_of_date") ? "reconnect" : "connect";
}

/**
 * Claude Code's folder is on this PC (so it counts as there) but Kepler can't find its program:
 * connecting it can only fail until someone shows Kepler where claude.exe is (Settings → Claude).
 */
export function claudeCodeUnfound(status: ConnectionStatus): boolean {
  const code = status.claudeCode;
  return code.present && code.state !== "connected" && code.claudePath === null;
}

/**
 * What the chip's, Activity's and Ctrl+K's one tap does (CF-16): connect or reconnect the Claude
 * apps that need it; when Kepler can't find Claude Code, Claude Desktop alone (named), or, if that
 * is all there is, "locate": only open Settings → Claude, where Locate is. Null: nothing to do, or
 * the status isn't known. Settings' own button stays `primaryAction`.
 */
export type OneTap =
  | { kind: "connect" | "reconnect"; clients?: ConnectClient[] }
  | { kind: "locate" }
  | null;

export function oneTap(status: ConnectionStatus | null): OneTap {
  if (!status) return null;
  if (!claudeCodeUnfound(status)) {
    const action = primaryAction(status);
    return action ? { kind: action } : null;
  }
  const desktop = status.claudeDesktop;
  if (desktop.present && desktop.state !== "connected")
    return {
      kind: desktop.state === "out_of_date" ? "reconnect" : "connect",
      clients: ["claude-desktop"],
    };
  return { kind: "locate" };
}

export function createConnectStore({
  rpc,
  pollMs = 2000,
  autoRepair = true,
  now = () => new Date().toISOString(),
}: ConnectStoreOptions): ConnectStore {
  const listeners = new Set<() => void>();
  let status: ConnectionStatus | null = null;
  let statusError = false;
  let checking = false;
  let run: ConnectRun | null = null;
  let connectFailure: ConnectFailureInfo | null = null;
  /** The clients the last tap named, kept for its failure. */
  let tapClients: ConnectClient[] | null = null;
  let starting = false;
  let repairCall = false;
  let disconnecting: ConnectClient | null = null;
  let disconnectOutcome: DisconnectOutcome | null = null;
  /** A disconnect past its time limit may still finish in the host (CF-27). */
  let disconnectUnsettled = false;
  let restarting = false;
  let restart: RestartOutcome | null = null;
  let runUnconfirmed = false;
  /** The run shown as done was marked lost here (polls failed), not ended by the host. */
  let runLost = false;

  let started = false;
  let disposed = false;
  let repairTried = false;
  let readSeq = 0;
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let polling = false;
  /** Polls that failed in a row; any answer starts the count again. */
  let pollFailures = 0;
  const stops: (() => void)[] = [];

  const running = () => run?.state === "running";
  const isBusy = () =>
    starting ||
    repairCall ||
    restarting ||
    disconnecting !== null ||
    disconnectUnsettled ||
    running();

  let snapshot = build();
  function build(): ConnectSnapshot {
    return {
      status,
      statusError,
      checking,
      run,
      connectFailure,
      connectFailureClients: connectFailure ? tapClients : null,
      repairing: running() && run?.kind === "repair",
      repairDeciding: repairCall,
      disconnecting,
      disconnect: disconnectOutcome,
      busy: isBusy(),
      restarting,
      restart,
      runUnconfirmed,
    };
  }
  function emit(): void {
    if (disposed) return;
    snapshot = build();
    for (const listener of listeners) listener();
  }

  // --- The run ---------------------------------------------------------------------------

  function stopPoll(): void {
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = null;
  }

  function schedulePoll(): void {
    if (disposed || pollTimer || polling || !running()) return;
    pollTimer = setTimeout(() => {
      pollTimer = null;
      void poll();
    }, pollMs);
  }

  /** Asks the host for the run; a run it no longer has was lost with a restart. */
  async function poll(): Promise<void> {
    if (disposed || polling || !running()) return;
    polling = true;
    try {
      const current = run;
      const answer = await rpc.call("connectRun", {});
      pollFailures = 0;
      if (!running() || !sameRun(current, run)) return;
      if (answer && sameRun(answer, run)) accept(answer);
      else lose();
    } catch {
      // The host may be restarting: ask again on the next tick. A host that stays up but never
      // answers would keep every button disabled, so a few failures in a row lose the run.
      if (++pollFailures >= POLL_FAILURES && running()) lose();
    } finally {
      polling = false;
      schedulePoll();
    }
  }

  /** The back end restarted mid-run: the clients it hadn't finished failed, as `unknown`. */
  function lose(): void {
    if (!run) return;
    pollFailures = 0;
    // The lost run is the one thing to show: a tap that failed with it says nothing more.
    connectFailure = null;
    const clients = run.clients.map(
      (c): ConnectRunClient =>
        c.state === "waiting" || c.state === "working"
          ? { ...c, state: "failed", step: null, failure: UNKNOWN }
          : c,
    );
    accept({ ...run, state: "done", finishedAt: now(), clients });
    runLost = true;
  }

  /**
   * A run from the tap, an event, the poll or a status read. A finished run never goes back.
   * True when it just ended, and the status is read again.
   */
  function accept(incoming: ConnectRun): boolean {
    const same = sameRun(run, incoming);
    // A run that ended stays ended, unless it was only lost here: the host still running it is
    // followed again (the next status read, or a re-tap that returns it).
    if (same && run?.state === "done" && incoming.state === "running" && !runLost) return false;
    runLost = false;
    const ended = same && run?.state === "running" && incoming.state === "done";
    run = incoming;
    if (ended) runUnconfirmed = true;
    if (incoming.state === "running") {
      connectFailure = null;
      if (!same) {
        // A new run: what came before it (a restart, a Disconnect) is no longer the news.
        pollFailures = 0;
        restart = null;
        disconnectOutcome = null;
      }
      schedulePoll();
    } else stopPoll();
    emit();
    if (ended) void refreshStatus();
    return ended;
  }

  /** After a call that failed: if the host has a run going, follow it. */
  async function adoptRunning(): Promise<boolean> {
    try {
      const answer = await rpc.call("connectRun", {});
      if (answer && answer.state === "running") {
        accept(answer);
        return true;
      }
    } catch {
      // Nothing to follow.
    }
    return false;
  }

  // --- Status --------------------------------------------------------------------------------

  async function refreshStatus(): Promise<void> {
    const seq = ++readSeq;
    checking = true;
    emit();
    try {
      const answer = await rpc.call("connectionStatus", {});
      if (seq !== readSeq || disposed) return;
      status = answer;
      statusError = false;
      runUnconfirmed = false;
      checking = false;
      // A Disconnect past its time limit is settled by this read: the status now says where the
      // client stands, so "still taking itself out" goes.
      if (disconnectUnsettled && disconnectOutcome?.kind === "still_running")
        disconnectOutcome = null;
      disconnectUnsettled = false;
      emit();
      // A run already going (the window reloaded mid-run), or the last one.
      if (answer.run && (!run || sameRun(answer.run, run) || answer.run.state === "running"))
        accept(answer.run);
      if (started && autoRepair && !repairTried) void repairOnce();
    } catch {
      if (seq !== readSeq || disposed) return;
      statusError = true;
      checking = false;
      emit();
    }
  }

  // --- Actions ---------------------------------------------------------------------------

  async function connectAll(clients?: ConnectClient[]): Promise<void> {
    if (isBusy()) return;
    starting = true;
    connectFailure = null;
    tapClients = clients ? [...clients] : null;
    const before = run;
    emit();
    try {
      accept(await rpc.call("connectAll", clients ? { clients } : {}));
    } catch (error) {
      const failure = normalizeFailure(error instanceof RpcError ? error.details : undefined);
      // The answer may be lost while the run goes on (a timeout): follow it if so. A run this tap
      // started (seen by its events) says how it ended, even when it was lost with a restart.
      const seen = run !== null && !sameRun(before, run);
      if (!(await adoptRunning()) && !seen) connectFailure = failure;
    } finally {
      starting = false;
      emit();
    }
  }

  async function disconnect(client: ConnectClient): Promise<void> {
    if (isBusy()) return;
    disconnecting = client;
    disconnectOutcome = null;
    emit();
    let outcome: DisconnectOutcome;
    try {
      outcome = await disconnectOnce(client);
    } catch (error) {
      outcome = isStillRunning(error)
        ? { client, kind: "still_running" }
        : {
            client,
            kind: "failed",
            failure: normalizeFailure(error instanceof RpcError ? error.details : undefined),
          };
    }
    disconnecting = null;
    disconnectOutcome = outcome;
    // Still going in the host: nothing else starts until the person checks again.
    if (outcome.kind === "still_running") disconnectUnsettled = true;
    emit();
    if (!disconnectUnsettled) void refreshStatus();
  }

  async function disconnectOnce(client: ConnectClient): Promise<DisconnectOutcome> {
    for (let attempt = 0; ; attempt++) {
      const plan = await rpc.call("planConnection", { client, action: "disconnect" });
      if (plan.changes.length === 0) {
        return plan.manual.length > 0 ? { client, kind: "left" } : { client, kind: "nothing" };
      }
      try {
        const result = await rpc.call("applyConnection", { token: plan.token });
        // `claude` wasn't found: the plugin is still installed and on, so it isn't disconnected (CF-25).
        if (result.manual.length > 0) return { client, kind: "left" };
        return { client, kind: "done", backupFolders: result.backupFolders };
      } catch (error) {
        const stale =
          error instanceof RpcError &&
          (error.code === "config_changed" || error.code === "not_found");
        if (!stale || attempt > 0) throw error;
      }
    }
  }

  async function repairOnce(): Promise<void> {
    if (repairTried || isBusy() || !status) return;
    const outOfDate = [status.claudeCode, status.claudeDesktop, status.codex].some(
      (c) => c.present && c.state === "out_of_date",
    );
    repairTried = true;
    if (!outOfDate) return;
    repairCall = true;
    emit();
    let repaired = false;
    try {
      const answer = await rpc.call("repairConnections", {});
      // Read the status after a repair, unless the run's end (an event, or this answer) did.
      if (answer) {
        const seenEnd = sameRun(run, answer) && run?.state === "done";
        repaired = !seenEnd && !accept(answer);
      }
    } catch {
      // Still running in the host (a long call), or failed: follow a run if one is going.
      if (await adoptRunning()) return void finishRepair(false);
    }
    finishRepair(repaired);
  }

  async function restartDesktop(): Promise<void> {
    // Busy counts a restart going, so this also keeps it from starting beside a run or Disconnect.
    if (isBusy()) return;
    restarting = true;
    restart = null;
    emit();
    try {
      restart = { kind: "result", result: await rpc.call("restartClaudeDesktop", {}) };
    } catch {
      // Past its time limit, or the host went away: whether it restarted isn't known.
      restart = { kind: "failed" };
    }
    restarting = false;
    emit();
    // Whether Desktop runs now decides whether Restart is offered again.
    void refreshStatus();
  }

  function finishRepair(read: boolean): void {
    repairCall = false;
    emit();
    if (read && !running()) void refreshStatus();
  }

  // --- Life ------------------------------------------------------------------------------

  // The host's events and restarts are heard from the start, so a run is never missed.
  if (typeof rpc.onConnectRun === "function")
    stops.push(
      rpc.onConnectRun((r) => {
        accept(r);
      }),
    );
  if (typeof rpc.onReconnect === "function")
    stops.push(
      rpc.onReconnect(() => {
        // A new back end: ask about the run at once instead of waiting for the next tick.
        if (running()) {
          stopPoll();
          void poll();
        }
      }),
    );

  function start(): void {
    if (started || disposed) return;
    started = true;
    void refreshStatus();
  }

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => snapshot,
    start,
    refreshStatus,
    connectAll,
    disconnect,
    repairOnce,
    restartDesktop,
    dispose() {
      disposed = true;
      stopPoll();
      for (const stop of stops.splice(0)) stop();
      listeners.clear();
    },
  };
}

let shared: ConnectStore | null = null;

/** Drops the window's store, for tests: the next getConnectStore() makes a fresh one. */
export function resetConnectStore(): void {
  shared?.dispose();
  shared = null;
}

/** The window's one connect store, on the window's one rpc connection. */
export function getConnectStore(): ConnectStore {
  shared ??= createConnectStore({ rpc });
  return shared;
}

/**
 * The connect state, for any component. The first one mounted starts the store: it reads the
 * status once and repairs once if needed. The store outlives every component.
 */
export function useConnect(): ConnectSnapshot {
  const store = getConnectStore();
  useEffect(() => store.start(), [store]);
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}

/**
 * The chip's, Activity's and Ctrl+K's Connect (CF-16): the one tap (`oneTap`, or the clients
 * named), then `show()` opens Settings → Claude so its progress and result are seen. It starts
 * nothing while anything is going, while the status isn't known or its read failed, or when the
 * tap can only fail (Kepler can't find Claude Code);
 * with every Claude app on this PC connected it only shows.
 */
export function connectAndShow(show: () => void, clients?: ConnectClient[]): void {
  const store = getConnectStore();
  const { status, statusError, busy } = store.getSnapshot();
  // Before the status is known, or after its read failed, it only shows: Settings says Checking…,
  // or the error with Try again.
  if (!busy && status && !statusError) {
    const tap = clients ? { kind: "connect" as const, clients } : oneTap(status);
    if (tap && tap.kind !== "locate") void store.connectAll(tap.clients);
  }
  show();
}

/** The store's actions, for buttons and commands (they never start a second run). */
export function connectActions(): Pick<
  ConnectStore,
  "connectAll" | "disconnect" | "refreshStatus" | "restartDesktop"
> {
  return getConnectStore();
}
