// The connect store (area 1, part 2): one tap at a time, the run followed by events and a poll,
// a back end that restarts mid-run, disconnect that plans again once, and the silent repair.
import type { ConnectionStatus, ConnectRun, ConnectRunClient } from "@kepler/backend/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type ConnectStore,
  createConnectStore,
  presence,
  primaryAction,
} from "../src/renderer/src/data/connect";
import { type RpcClient, RpcError } from "../src/renderer/src/rpc";

type Handler = (params: Record<string, unknown>) => unknown;

/** A fake rpc: each method answers from `handlers`; events are sent with `emit`. */
function fakeRpc() {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const handlers: Record<string, Handler> = {};
  let runListener: ((run: ConnectRun) => void) | null = null;
  let reconnectListener: (() => void) | null = null;
  return {
    calls,
    handlers,
    count: (method: string) => calls.filter((c) => c.method === method).length,
    emit: (run: ConnectRun) => runListener?.(run),
    reconnect: () => reconnectListener?.(),
    rpc: {
      call: (async (method: string, params: Record<string, unknown>) => {
        calls.push({ method, params });
        const handler = handlers[method];
        if (!handler) throw new Error(`no handler for ${method}`);
        return handler(params);
      }) as unknown as RpcClient["call"],
      onConnectRun: (listener: (run: ConnectRun) => void) => {
        runListener = listener;
        return () => {
          runListener = null;
        };
      },
      onReconnect: (listener: () => void) => {
        reconnectListener = listener;
        return () => {
          reconnectListener = null;
        };
      },
    },
  };
}

function client(
  name: ConnectRunClient["client"],
  over: Partial<ConnectRunClient> = {},
): ConnectRunClient {
  return {
    client: name,
    state: "waiting",
    step: null,
    failure: null,
    next: null,
    warnings: [],
    unchanged: false,
    backupFolders: [],
    settingsPath: null,
    ...over,
  };
}

function run(over: Partial<ConnectRun> = {}): ConnectRun {
  return {
    id: 1,
    kind: "connect",
    state: "running",
    startedAt: "2026-12-09T10:00:00.000Z",
    finishedAt: null,
    clients: [
      client("claude-code", { state: "working", step: "install_plugin" }),
      client("claude-desktop"),
    ],
    ...over,
  };
}

const CLIENT = { present: true, state: "not_connected", verified: null, matches: null } as const;

function status(over: Partial<ConnectionStatus> = {}): ConnectionStatus {
  return {
    claudeCode: { ...CLIENT, claudePath: "C:/claude.exe", viaShim: false, gitBash: true },
    claudeDesktop: { ...CLIENT, needsFirstStart: false, running: false },
    codex: { ...CLIENT, present: false },
    run: null,
    ...over,
  };
}

let fake: ReturnType<typeof fakeRpc>;
let store: ConnectStore;

beforeEach(() => {
  vi.useFakeTimers();
  fake = fakeRpc();
  fake.handlers.connectionStatus = () => status();
  fake.handlers.connectRun = () => null;
  store = createConnectStore({
    rpc: fake.rpc,
    pollMs: 2000,
    now: () => "2026-12-09T10:05:00.000Z",
  });
});

afterEach(() => {
  store.dispose();
  vi.useRealTimers();
});

/** Lets the fake's answers arrive. */
const settle = () => vi.advanceTimersByTimeAsync(0);

describe("the status read", () => {
  it("has no status, and no presence, until the first read answers (CF-5)", async () => {
    expect(store.getSnapshot().status).toBeNull();
    expect(presence(store.getSnapshot().status, "claude-desktop")).toBeNull();
    expect(primaryAction(store.getSnapshot().status)).toBeNull();
    const reading = store.refreshStatus();
    expect(store.getSnapshot().checking).toBe(true);
    await reading;
    expect(store.getSnapshot().checking).toBe(false);
    expect(presence(store.getSnapshot().status, "claude-desktop")).toBe(true);
    expect(presence(store.getSnapshot().status, "codex")).toBe(false);
  });

  it("a failed read is an error with Try again, never Checking… forever (CF-21)", async () => {
    fake.handlers.connectionStatus = () => {
      throw new Error("Memento's back end didn't answer. It may be restarting.");
    };
    await store.refreshStatus();
    expect(store.getSnapshot()).toMatchObject({ checking: false, statusError: true, status: null });
    fake.handlers.connectionStatus = () => status();
    await store.refreshStatus();
    expect(store.getSnapshot()).toMatchObject({ checking: false, statusError: false });
    expect(store.getSnapshot().status).not.toBeNull();
  });

  it("a late answer never overwrites a newer one", async () => {
    let answerFirst: (s: ConnectionStatus) => void = () => {};
    fake.handlers.connectionStatus = () => new Promise((resolve) => (answerFirst = resolve));
    const first = store.refreshStatus();
    fake.handlers.connectionStatus = () =>
      status({ claudeCode: { ...status().claudeCode, state: "connected" } });
    await store.refreshStatus();
    answerFirst(status());
    await first;
    expect(store.getSnapshot().status?.claudeCode.state).toBe("connected");
  });

  it("says Connect, or Reconnect when something needs reconnecting, only for apps on this PC", () => {
    expect(primaryAction(status())).toBe("connect");
    expect(
      primaryAction(status({ claudeDesktop: { ...status().claudeDesktop, state: "out_of_date" } })),
    ).toBe("reconnect");
    const connected = { ...CLIENT, state: "connected" as const };
    expect(
      primaryAction(
        status({
          claudeCode: { ...status().claudeCode, ...connected },
          claudeDesktop: { ...status().claudeDesktop, present: false },
        }),
      ),
    ).toBeNull();
  });

  it("picks up a run already going from the first read (a window reload mid-run) and follows it", async () => {
    fake.handlers.connectionStatus = () => status({ run: run() });
    fake.handlers.connectRun = () => run();
    await store.refreshStatus();
    expect(store.getSnapshot().run?.state).toBe("running");
    expect(store.getSnapshot().busy).toBe(true);
    await vi.advanceTimersByTimeAsync(2000);
    expect(fake.count("connectRun")).toBe(1);
  });
});

describe("one tap, one run at a time (CF-16, CF-27)", () => {
  it("connectAll starts one run however often it is called while one is going", async () => {
    fake.handlers.connectAll = () => run();
    fake.handlers.connectRun = () => run();
    const a = store.connectAll();
    const b = store.connectAll();
    await Promise.all([a, b]);
    expect(fake.count("connectAll")).toBe(1);
    expect(store.getSnapshot().busy).toBe(true);
    await store.connectAll();
    expect(fake.count("connectAll")).toBe(1);
    // Done: a new tap may start.
    fake.emit(
      run({
        state: "done",
        finishedAt: "x",
        clients: [client("claude-code", { state: "connected" })],
      }),
    );
    await settle();
    expect(store.getSnapshot().busy).toBe(false);
    await store.connectAll(["codex"]);
    expect(fake.count("connectAll")).toBe(2);
    expect(fake.calls.filter((c) => c.method === "connectAll").map((c) => c.params)).toEqual([
      {},
      { clients: ["codex"] },
    ]);
  });

  it("follows the run by its events, and polls every 2 s only while it runs", async () => {
    fake.handlers.connectAll = () => run();
    fake.handlers.connectRun = () => run();
    await store.connectAll();
    await vi.advanceTimersByTimeAsync(2000);
    await vi.advanceTimersByTimeAsync(2000);
    expect(fake.count("connectRun")).toBe(2);
    const before = fake.count("connectionStatus");
    fake.emit(
      run({
        state: "done",
        finishedAt: "x",
        clients: [client("claude-code", { state: "connected" })],
      }),
    );
    await settle();
    expect(store.getSnapshot().run?.state).toBe("done");
    // The status is read once when the run ends, not polled.
    expect(fake.count("connectionStatus")).toBe(before + 1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fake.count("connectRun")).toBe(2);
    expect(fake.count("connectionStatus")).toBe(before + 1);
  });

  it("a stale running answer never takes a finished run back to running", async () => {
    let answer: (r: ConnectRun) => void = () => {};
    fake.handlers.connectAll = () => run();
    fake.handlers.connectRun = () => new Promise((resolve) => (answer = resolve));
    await store.connectAll();
    await vi.advanceTimersByTimeAsync(2000); // the poll asks; its answer is late
    fake.emit(run({ state: "done", finishedAt: "x" }));
    answer(run());
    await settle();
    expect(store.getSnapshot().run?.state).toBe("done");
    expect(store.getSnapshot().busy).toBe(false);
  });

  it("a back end that restarts mid-run marks the clients left as failed with unknown", async () => {
    fake.handlers.connectAll = () =>
      run({
        clients: [
          client("claude-code", { state: "connected" }),
          client("claude-desktop", { state: "working", step: "write_config" }),
          client("codex", { state: "waiting" }),
        ],
      });
    await store.connectAll();
    // The new host has no run (or one of its own with the same id): this one is lost.
    fake.handlers.connectRun = () => run({ startedAt: "2026-12-09T10:04:00.000Z", state: "done" });
    fake.reconnect();
    await settle();
    const lost = store.getSnapshot().run;
    expect(lost?.state).toBe("done");
    expect(lost?.finishedAt).toBe("2026-12-09T10:05:00.000Z");
    expect(lost?.clients.map((c) => [c.client, c.state, c.failure?.code ?? null])).toEqual([
      ["claude-code", "connected", null],
      ["claude-desktop", "failed", "unknown"],
      ["codex", "failed", "unknown"],
    ]);
    expect(lost?.clients[1]?.failure).toEqual({ code: "unknown", action: "try_again" });
    expect(store.getSnapshot().busy).toBe(false);
    const polls = fake.count("connectRun");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fake.count("connectRun")).toBe(polls);
  });

  it("a poll that finds no run marks the run lost too", async () => {
    fake.handlers.connectAll = () => run();
    await store.connectAll();
    fake.handlers.connectRun = () => null;
    await vi.advanceTimersByTimeAsync(2000);
    expect(store.getSnapshot().run?.clients.map((c) => c.state)).toEqual(["failed", "failed"]);
  });

  it("a poll that keeps failing marks the run lost after three tries, so nothing stays disabled", async () => {
    fake.handlers.connectAll = () => run();
    await store.connectAll();
    fake.handlers.connectRun = () => {
      throw new Error("Memento's back end didn't answer. It may be restarting.");
    };
    await vi.advanceTimersByTimeAsync(2000);
    await vi.advanceTimersByTimeAsync(2000);
    expect(store.getSnapshot().run?.state).toBe("running");
    expect(store.getSnapshot().busy).toBe(true);
    await vi.advanceTimersByTimeAsync(2000);
    expect(store.getSnapshot().run?.state).toBe("done");
    expect(store.getSnapshot().run?.clients.map((c) => c.failure?.code)).toEqual([
      "unknown",
      "unknown",
    ]);
    expect(store.getSnapshot().busy).toBe(false);
    // It stops asking.
    const polls = fake.count("connectRun");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fake.count("connectRun")).toBe(polls);
  });

  it("a run lost after three failed polls is followed again when the host says it is still going", async () => {
    fake.handlers.connectAll = () => run();
    await store.connectAll();
    fake.handlers.connectRun = () => {
      throw new Error("no answer");
    };
    await vi.advanceTimersByTimeAsync(6000);
    expect(store.getSnapshot().run?.state).toBe("done");
    // The back end answers again, still running that run.
    fake.handlers.connectRun = () => run();
    fake.handlers.connectionStatus = () => status({ run: run() });
    await store.refreshStatus();
    expect(store.getSnapshot().run?.state).toBe("running");
    expect(store.getSnapshot().busy).toBe(true);
    // And its real end is shown.
    fake.emit(run({ state: "done", finishedAt: "x" }));
    await settle();
    expect(store.getSnapshot().run?.state).toBe("done");
    expect(store.getSnapshot().run?.clients.map((c) => c.failure?.code ?? null)).toEqual([
      null,
      null,
    ]);
  });

  it("a run that really ended is never taken back to running by a stale answer", async () => {
    fake.handlers.connectAll = () => run();
    await store.connectAll();
    fake.emit(run({ state: "done", finishedAt: "x" }));
    await settle();
    fake.handlers.connectionStatus = () => status({ run: run() });
    await store.refreshStatus();
    expect(store.getSnapshot().run?.state).toBe("done");
  });

  it("a poll that answers between failures starts the count again", async () => {
    fake.handlers.connectAll = () => run();
    await store.connectAll();
    let fail = true;
    fake.handlers.connectRun = () => {
      if (fail) throw new Error("no answer");
      return run();
    };
    await vi.advanceTimersByTimeAsync(4000); // two failures
    fail = false;
    await vi.advanceTimersByTimeAsync(2000); // an answer
    fail = true;
    await vi.advanceTimersByTimeAsync(4000); // two more failures
    expect(store.getSnapshot().run?.state).toBe("running");
    await vi.advanceTimersByTimeAsync(2000); // the third in a row
    expect(store.getSnapshot().run?.state).toBe("done");
  });

  it("a host that restarts mid-tap shows the lost run, not a tap failure as well (call fails first)", async () => {
    // The run starts (its event arrives), then the host dies before it answers the tap.
    fake.handlers.connectAll = () => {
      fake.emit(run());
      throw new Error("Memento's back end didn't answer. It may be restarting.");
    };
    fake.handlers.connectRun = () => {
      throw new Error("Memento's back end didn't answer. It may be restarting.");
    };
    await store.connectAll();
    expect(store.getSnapshot().connectFailure).toBeNull();
    // The new host has no run: the run is lost, and that is the one thing shown.
    fake.handlers.connectRun = () => null;
    await vi.advanceTimersByTimeAsync(2000);
    expect(store.getSnapshot().run?.state).toBe("done");
    expect(store.getSnapshot().connectFailure).toBeNull();
  });

  it("a host that restarts mid-tap shows the lost run, not a tap failure as well (run lost first)", async () => {
    let fail: (e: unknown) => void = () => {};
    fake.handlers.connectAll = () => {
      fake.emit(run());
      return new Promise((_, reject) => (fail = reject));
    };
    const tap = store.connectAll();
    await settle();
    fake.handlers.connectRun = () => null;
    fake.reconnect();
    await settle();
    expect(store.getSnapshot().run?.state).toBe("done");
    fail(new Error("Memento's back end didn't answer. It may be restarting."));
    await tap;
    expect(store.getSnapshot().connectFailure).toBeNull();
    expect(store.getSnapshot().run?.clients.every((c) => c.state === "failed")).toBe(true);
    expect(store.getSnapshot().busy).toBe(false);
  });

  it("a tap that fails keeps the clients it named, so Try again repeats exactly that tap", async () => {
    fake.handlers.connectAll = () => {
      throw new RpcError("raw", "invalid", { code: "claude_failed", action: "try_again" });
    };
    await store.connectAll(["codex"]);
    expect(store.getSnapshot().connectFailure?.code).toBe("claude_failed");
    expect(store.getSnapshot().connectFailureClients).toEqual(["codex"]);
    await store.connectAll();
    expect(store.getSnapshot().connectFailureClients).toBeNull();
    fake.handlers.connectAll = () => run({ id: 3 });
    await store.connectAll();
    expect(store.getSnapshot().connectFailure).toBeNull();
    expect(store.getSnapshot().connectFailureClients).toBeNull();
  });

  it("a tap that fails says a code, never the back end's message", async () => {
    fake.handlers.connectAll = () => {
      throw new RpcError("C:\\raw\\stack at line 3", "invalid", {
        code: "dev_build",
        action: "none",
      });
    };
    await store.connectAll();
    expect(store.getSnapshot().connectFailure).toEqual({ code: "dev_build", action: "none" });
    expect(JSON.stringify(store.getSnapshot())).not.toContain("raw");
    fake.handlers.connectAll = () => {
      throw new Error("Memento's back end didn't answer. It may be restarting.");
    };
    await store.connectAll();
    expect(store.getSnapshot().connectFailure).toEqual({ code: "unknown", action: "try_again" });
  });

  it("a tap whose answer was lost, but whose run is going, follows that run", async () => {
    fake.handlers.connectAll = () => {
      throw new Error("Memento's back end didn't answer. It may be restarting.");
    };
    fake.handlers.connectRun = () => run();
    await store.connectAll();
    expect(store.getSnapshot().connectFailure).toBeNull();
    expect(store.getSnapshot().run?.state).toBe("running");
    expect(store.getSnapshot().busy).toBe(true);
  });
});

describe("disconnect (CF-25)", () => {
  const PLAN = {
    changes: [{ path: "p", label: "l", diff: "d" }],
    token: "t1",
    manual: [],
    warnings: [],
    settingsPath: null,
  };
  const DONE = { written: ["p"], backups: [], backupFolders: ["C:/b"], manual: [] };

  it("plans and applies, and says done", async () => {
    fake.handlers.planConnection = () => PLAN;
    fake.handlers.applyConnection = () => DONE;
    await store.disconnect("claude-desktop");
    expect(
      fake.calls.filter((c) => c.method !== "connectionStatus").map((c) => [c.method, c.params]),
    ).toEqual([
      ["planConnection", { client: "claude-desktop", action: "disconnect" }],
      ["applyConnection", { token: "t1" }],
    ]);
    expect(store.getSnapshot().disconnect).toEqual({
      client: "claude-desktop",
      kind: "done",
      backupFolders: ["C:/b"],
    });
    expect(store.getSnapshot().disconnecting).toBeNull();
    expect(fake.count("connectionStatus")).toBe(1);
  });

  for (const code of ["config_changed", "not_found"]) {
    it(`plans again once on ${code}, then gives up with a code`, async () => {
      let n = 0;
      fake.handlers.planConnection = () => ({ ...PLAN, token: `t${++n}` });
      fake.handlers.applyConnection = () => {
        throw new RpcError("raw text", code, {
          code: code === "not_found" ? "plan_expired" : "config_changed",
          action: "try_again",
        });
      };
      await store.disconnect("claude-code");
      expect(fake.count("planConnection")).toBe(2);
      expect(fake.count("applyConnection")).toBe(2);
      expect(store.getSnapshot().disconnect).toEqual({
        client: "claude-code",
        kind: "failed",
        failure: {
          code: code === "not_found" ? "plan_expired" : "config_changed",
          action: "try_again",
        },
      });
    });
  }

  it("plans again once, and then succeeds", async () => {
    let n = 0;
    fake.handlers.planConnection = () => PLAN;
    fake.handlers.applyConnection = () => {
      if (n++ === 0)
        throw new RpcError("x", "config_changed", { code: "config_changed", action: "try_again" });
      return DONE;
    };
    await store.disconnect("claude-code");
    expect(store.getSnapshot().disconnect?.kind).toBe("done");
  });

  it("never says disconnected while Claude Code still has the plugin (manual steps left)", async () => {
    fake.handlers.planConnection = () => ({
      ...PLAN,
      manual: ["claude plugin uninstall kepler@kepler"],
    });
    fake.handlers.applyConnection = () => ({
      ...DONE,
      manual: ["claude plugin uninstall kepler@kepler"],
    });
    await store.disconnect("claude-code");
    expect(store.getSnapshot().disconnect).toEqual({ client: "claude-code", kind: "left" });
  });

  it("a disconnect past the time limit stays going until a status read answers (CF-27)", async () => {
    fake.handlers.planConnection = () => PLAN;
    fake.handlers.applyConnection = () => {
      throw new RpcError("Memento's back end hasn't answered yet.", "still_running");
    };
    fake.handlers.connectAll = () => run();
    await store.disconnect("claude-code");
    expect(store.getSnapshot().disconnect).toEqual({
      client: "claude-code",
      kind: "still_running",
    });
    expect(store.getSnapshot().busy).toBe(true);
    // It doesn't read the status on its own, and a tap starts nothing meanwhile.
    expect(fake.count("connectionStatus")).toBe(0);
    await store.connectAll();
    expect(fake.count("connectAll")).toBe(0);
    // Check again.
    await store.refreshStatus();
    expect(store.getSnapshot().busy).toBe(false);
    // Its outcome is settled by that read: the "still going" line goes.
    expect(store.getSnapshot().disconnect).toBeNull();
  });

  it("says nothing of Kepler's when the plan is empty", async () => {
    fake.handlers.planConnection = () => ({ ...PLAN, changes: [] });
    await store.disconnect("codex");
    expect(store.getSnapshot().disconnect).toEqual({ client: "codex", kind: "nothing" });
    expect(fake.count("applyConnection")).toBe(0);
  });

  it("starts nothing while a run or another disconnect is going, and blocks a tap meanwhile", async () => {
    let finish: (v: unknown) => void = () => {};
    fake.handlers.planConnection = () => PLAN;
    fake.handlers.applyConnection = () => new Promise((resolve) => (finish = resolve));
    fake.handlers.connectAll = () => run();
    const going = store.disconnect("claude-code");
    await settle();
    expect(store.getSnapshot()).toMatchObject({ disconnecting: "claude-code", busy: true });
    await store.disconnect("claude-desktop");
    await store.connectAll();
    expect(fake.count("planConnection")).toBe(1);
    expect(fake.count("connectAll")).toBe(0);
    finish(DONE);
    await going;
    expect(store.getSnapshot().busy).toBe(false);
  });
});

describe("the silent repair after an update (CF-18, window side)", () => {
  const outOfDate = () =>
    status({ claudeDesktop: { ...status().claudeDesktop, state: "out_of_date" } });

  it("runs once, after the first status read, only when something is out of date", async () => {
    fake.handlers.connectionStatus = outOfDate;
    let finish: (r: ConnectRun | null) => void = () => {};
    fake.handlers.repairConnections = () => new Promise((resolve) => (finish = resolve));
    store.start();
    await settle();
    expect(fake.count("repairConnections")).toBe(1);
    // The back end hasn't said whether it repairs: busy, deciding, not yet "Updating…".
    expect(store.getSnapshot()).toMatchObject({
      repairing: false,
      repairDeciding: true,
      busy: true,
    });
    // A tap meanwhile starts nothing.
    fake.handlers.connectAll = () => run();
    await store.connectAll();
    expect(fake.count("connectAll")).toBe(0);
    // Its run starting is the back end saying it repairs.
    fake.emit(run({ kind: "repair" }));
    expect(store.getSnapshot()).toMatchObject({ repairing: true, busy: true });
    const reads = fake.count("connectionStatus");
    finish(run({ kind: "repair", state: "done", finishedAt: "x" }));
    await settle();
    expect(store.getSnapshot()).toMatchObject({
      repairing: false,
      repairDeciding: false,
      busy: false,
    });
    expect(fake.count("connectionStatus")).toBe(reads + 1);
    await store.repairOnce();
    await store.refreshStatus();
    expect(fake.count("repairConnections")).toBe(1);
  });

  it("reads the status once after a repair whose progress came as events", async () => {
    fake.handlers.connectionStatus = outOfDate;
    let finish: (r: ConnectRun | null) => void = () => {};
    fake.handlers.repairConnections = () => new Promise((resolve) => (finish = resolve));
    store.start();
    await settle();
    fake.emit(run({ kind: "repair" }));
    expect(store.getSnapshot().repairing).toBe(true);
    const reads = fake.count("connectionStatus");
    fake.emit(run({ kind: "repair", state: "done", finishedAt: "x" }));
    finish(run({ kind: "repair", state: "done", finishedAt: "x" }));
    await settle();
    expect(fake.count("connectionStatus")).toBe(reads + 1);
    expect(store.getSnapshot().repairing).toBe(false);
  });

  it("never says Updating… when the back end won't repair: straight to the real state (fix round 1)", async () => {
    fake.handlers.connectionStatus = outOfDate;
    let finish: (r: ConnectRun | null) => void = () => {};
    fake.handlers.repairConnections = () => new Promise((resolve) => (finish = resolve));
    const seen: boolean[] = [];
    store.subscribe(() => seen.push(store.getSnapshot().repairing));
    store.start();
    await settle();
    expect(store.getSnapshot()).toMatchObject({ repairDeciding: true, repairing: false });
    finish(null);
    await settle();
    expect(seen).not.toContain(true);
    expect(store.getSnapshot()).toMatchObject({
      repairDeciding: false,
      repairing: false,
      busy: false,
    });
    expect(store.getSnapshot().status?.claudeDesktop.state).toBe("out_of_date");
  });

  it("doesn't ask for a repair when nothing is out of date", async () => {
    fake.handlers.repairConnections = () => null;
    store.start();
    await settle();
    expect(fake.count("repairConnections")).toBe(0);
    expect(store.getSnapshot().repairing).toBe(false);
  });

  it("waits for a status read that works before it decides", async () => {
    fake.handlers.connectionStatus = () => {
      throw new Error("no");
    };
    fake.handlers.repairConnections = () => null;
    store.start();
    await settle();
    expect(fake.count("repairConnections")).toBe(0);
    fake.handlers.connectionStatus = outOfDate;
    await store.refreshStatus();
    await settle();
    expect(fake.count("repairConnections")).toBe(1);
  });

  it("a repair the back end is still running keeps the store busy (still_running)", async () => {
    fake.handlers.connectionStatus = outOfDate;
    fake.handlers.repairConnections = () => {
      throw new RpcError("Memento's back end hasn't answered yet.", "still_running");
    };
    fake.handlers.connectRun = () => run({ kind: "repair" });
    store.start();
    await settle();
    expect(store.getSnapshot()).toMatchObject({ repairing: true, busy: true });
    expect(store.getSnapshot().run?.kind).toBe("repair");
  });
});

describe("Restart Claude Desktop (CF-19)", () => {
  it("runs one restart at a time, keeps how it ended, and reads the status after", async () => {
    let finish: (r: unknown) => void = () => {};
    fake.handlers.restartClaudeDesktop = () => new Promise((resolve) => (finish = resolve));
    const going = store.restartDesktop();
    await settle();
    expect(store.getSnapshot().restarting).toBe(true);
    await store.restartDesktop();
    expect(fake.count("restartClaudeDesktop")).toBe(1);
    const reads = fake.count("connectionStatus");
    finish({ restarted: false, reason: "not_back" });
    await going;
    expect(store.getSnapshot().restarting).toBe(false);
    expect(store.getSnapshot().restart).toEqual({
      kind: "result",
      result: { restarted: false, reason: "not_back" },
    });
    expect(fake.count("connectionStatus")).toBe(reads + 1);
  });

  it("counts as busy: nothing else starts while it runs, and it waits while anything else runs", async () => {
    let finish: (r: unknown) => void = () => {};
    fake.handlers.restartClaudeDesktop = () => new Promise((resolve) => (finish = resolve));
    fake.handlers.connectAll = () => run();
    fake.handlers.planConnection = () => ({
      changes: [],
      token: "t",
      manual: [],
      warnings: [],
      settingsPath: null,
    });
    const going = store.restartDesktop();
    await settle();
    expect(store.getSnapshot().busy).toBe(true);
    await store.connectAll();
    await store.disconnect("claude-code");
    expect(fake.count("connectAll")).toBe(0);
    expect(fake.count("planConnection")).toBe(0);
    finish({ restarted: true });
    await going;
    expect(store.getSnapshot().busy).toBe(false);
    // A run going: Restart waits.
    await store.connectAll();
    await store.restartDesktop();
    expect(fake.count("restartClaudeDesktop")).toBe(1);
  });

  it("a restart call that fails keeps no message", async () => {
    fake.handlers.restartClaudeDesktop = () => {
      throw new RpcError("C:\rawstack", "still_running");
    };
    await store.restartDesktop();
    expect(store.getSnapshot().restart).toEqual({ kind: "failed" });
    expect(JSON.stringify(store.getSnapshot())).not.toContain("raw");
  });

  it("a new run clears the last restart's result", async () => {
    fake.handlers.restartClaudeDesktop = () => ({ restarted: true });
    await store.restartDesktop();
    expect(store.getSnapshot().restart?.kind).toBe("result");
    fake.handlers.connectAll = () => run({ id: 9 });
    await store.connectAll();
    expect(store.getSnapshot().restart).toBeNull();
  });
});

describe("what the section shows last", () => {
  it("a new run clears the last Disconnect's outcome, so the two never disagree", async () => {
    fake.handlers.planConnection = () => ({
      changes: [],
      token: "t",
      manual: [],
      warnings: [],
      settingsPath: null,
    });
    await store.disconnect("claude-code");
    expect(store.getSnapshot().disconnect?.kind).toBe("nothing");
    fake.handlers.connectAll = () => run({ id: 4 });
    await store.connectAll();
    expect(store.getSnapshot().disconnect).toBeNull();
  });
});

describe("runUnconfirmed", () => {
  it("is true from a run's end until a status read answers", async () => {
    fake.handlers.connectAll = () => run();
    await store.connectAll();
    expect(store.getSnapshot().runUnconfirmed).toBe(false);
    let answer: (s: ConnectionStatus) => void = () => {};
    fake.handlers.connectionStatus = () => new Promise((resolve) => (answer = resolve));
    fake.emit(run({ state: "done", finishedAt: "x" }));
    await settle();
    expect(store.getSnapshot().runUnconfirmed).toBe(true);
    answer(status());
    await settle();
    expect(store.getSnapshot().runUnconfirmed).toBe(false);
  });
});
