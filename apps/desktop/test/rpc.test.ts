import type { HostMessage, HostRequest } from "@kepler/backend/protocol";
import { describe, expect, it, vi } from "vitest";
import {
  createRpcClient,
  isStillRunning,
  LONG_CALL_TIMEOUT_MS,
  RpcError,
} from "../src/renderer/src/rpc";

/** A fake back-end host on the other end of a real MessageChannel. */
function fakeHost(answer: (req: HostRequest) => HostMessage) {
  const channel = new MessageChannel();
  channel.port2.onmessage = (e: MessageEvent) => channel.port2.postMessage(answer(e.data));
  return { port: channel.port1, hostPort: channel.port2 };
}

describe("rpc client", () => {
  it("resolves a call with the host's result", async () => {
    const { port } = fakeHost((req) => ({ id: req.id, ok: true, result: [{ title: "T" }] }));
    const rpc = createRpcClient();
    rpc.attach(port);
    await expect(rpc.call("listMemories", {})).resolves.toEqual([{ title: "T" }]);
    port.close();
  });

  it("rejects a call the host answered with an error", async () => {
    const { port } = fakeHost((req) => ({ id: req.id, ok: false, error: "nope" }));
    const rpc = createRpcClient();
    rpc.attach(port);
    await expect(rpc.call("saveMemory", { title: "T", body: "B" })).rejects.toThrow("nope");
    port.close();
  });

  it("queues calls made before the port arrives", async () => {
    const rpc = createRpcClient();
    const pending = rpc.call("listMemories", {});
    const { port } = fakeHost((req) => ({ id: req.id, ok: true, result: "late" }));
    rpc.attach(port);
    await expect(pending).resolves.toBe("late");
    port.close();
  });

  it("passes change events to listeners", async () => {
    const { port, hostPort } = fakeHost((req) => ({ id: req.id, ok: true, result: null }));
    const rpc = createRpcClient();
    rpc.attach(port);
    const got = new Promise((resolve) => rpc.onChanges(resolve));
    hostPort.postMessage({
      event: "changes",
      changes: [{ tbl: "memory", rowId: "m1", op: "insert" }],
    });
    await expect(got).resolves.toEqual([{ tbl: "memory", rowId: "m1", op: "insert" }]);
    port.close();
  });
});

describe("rpc client and the one-tap connect (area 1, CF-16)", () => {
  it("passes connectRun events to their own listeners, and changes to theirs", async () => {
    const { port, hostPort } = fakeHost((req) => ({ id: req.id, ok: true, result: null }));
    const rpc = createRpcClient();
    rpc.attach(port);
    const changes = vi.fn();
    rpc.onChanges(changes);
    const run = {
      id: 1,
      kind: "connect",
      state: "running",
      startedAt: "2026-12-09T10:00:00.000Z",
      finishedAt: null,
      clients: [],
    };
    const got = new Promise((resolve) => rpc.onConnectRun(resolve));
    hostPort.postMessage({ event: "connectRun", run });
    await expect(got).resolves.toEqual(run);
    expect(changes).not.toHaveBeenCalled();
    port.close();
  });

  it("stops calling a connectRun listener after it unsubscribes", async () => {
    const { port, hostPort } = fakeHost((req) => ({ id: req.id, ok: true, result: null }));
    const rpc = createRpcClient();
    rpc.attach(port);
    const listener = vi.fn();
    const stop = rpc.onConnectRun(listener);
    stop();
    const later = new Promise((resolve) => rpc.onChanges(resolve));
    hostPort.postMessage({ event: "connectRun", run: { id: 2 } });
    hostPort.postMessage({ event: "changes", changes: [] });
    await later;
    expect(listener).not.toHaveBeenCalled();
    port.close();
  });
});

describe("rpc client when the host is gone (final review, Important 1)", () => {
  it("rejects a call the host never answers, so the screen can say so", async () => {
    const channel = new MessageChannel(); // nobody listens on port2
    const rpc = createRpcClient({ timeoutMs: 100 });
    rpc.attach(channel.port1);
    await expect(rpc.call("listMemories", {})).rejects.toThrow(/back end didn't answer/);
    channel.port1.close();
  });

  it("rejects calls left on the old port when a new port arrives", async () => {
    const dead = new MessageChannel();
    const rpc = createRpcClient({ timeoutMs: 10_000 });
    rpc.attach(dead.port1);
    const stranded = rpc.call("listMemories", {});
    const { port } = fakeHost((req) => ({ id: req.id, ok: true, result: "fresh" }));
    rpc.attach(port);
    await expect(stranded).rejects.toThrow(/reconnected/);
    await expect(rpc.call("listMemories", {})).resolves.toBe("fresh");
    dead.port1.close();
    port.close();
  });
});

describe("rpc client: long calls (Task 15 fix round 1)", () => {
  it("gives a restore, a backup, an export, an import, a connect and a scan their long limit; every other call still times out at 10 s", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const channel = new MessageChannel(); // nobody answers
      const rpc = createRpcClient();
      rpc.attach(channel.port1);
      const settled: Record<string, unknown> = {};
      const watch = (name: string, p: Promise<unknown>) =>
        p.then(
          () => {
            settled[name] = "resolved";
          },
          (error: unknown) => {
            settled[name] = error;
          },
        );
      watch("list", rpc.call("listMemories", {}));
      watch("restore", rpc.call("restoreBackup", { path: "x" }));
      watch("backup", rpc.call("backupNow", {}));
      watch("export", rpc.call("exportEverything", { dir: "x" }));
      watch("import", rpc.call("importBacklog", {}));
      // Connect runs `claude mcp` (up to a minute each); a scan reads every transcript (M2).
      watch("connect", rpc.call("applyConnection", { token: "x" }));
      watch("scan", rpc.call("scanNow", {}));

      await vi.advanceTimersByTimeAsync(10_001);
      expect(String(settled.list)).toMatch(/back end didn't answer/);
      expect(Object.keys(settled)).toEqual(["list"]);

      await vi.advanceTimersByTimeAsync(LONG_CALL_TIMEOUT_MS - 10_001 - 1);
      expect(Object.keys(settled)).toEqual(["list"]);

      await vi.advanceTimersByTimeAsync(2);
      for (const name of ["restore", "backup", "export", "import", "connect", "scan"]) {
        const error = settled[name];
        expect(error, name).toBeInstanceOf(RpcError);
        expect((error as RpcError).code, name).toBe("still_running");
        expect(isStillRunning(error), name).toBe(true);
        expect((error as Error).message, name).not.toMatch(/fail/i);
      }
      channel.port1.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a long call answered after 10 s still resolves", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const channel = new MessageChannel();
      const rpc = createRpcClient();
      rpc.attach(channel.port1);
      let request: HostRequest | undefined;
      channel.port2.onmessage = (e: MessageEvent<HostRequest>) => {
        request = e.data;
      };
      const restore = rpc.call("restoreBackup", { path: "x" });
      await vi.advanceTimersByTimeAsync(30_000);
      expect(request?.method).toBe("restoreBackup");
      channel.port2.postMessage({ id: request?.id, ok: true, result: { safetyBackup: "s.db" } });
      await expect(restore).resolves.toEqual({ safetyBackup: "s.db" });
      channel.port1.close();
      channel.port2.close();
    } finally {
      vi.useRealTimers();
    }
  });
});
