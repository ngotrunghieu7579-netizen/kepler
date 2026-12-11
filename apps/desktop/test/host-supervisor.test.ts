// The back-end host's supervisor: an update shuts the host down and, if the installer didn't start,
// brings it back. Electron's utilityProcess is replaced.
import type { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({ children: [] as unknown[] }));

vi.mock("electron", () => {
  class Child extends (require("node:events").EventEmitter as typeof EventEmitter) {
    posted: unknown[] = [];
    killed = false;
    postMessage(message: unknown) {
      this.posted.push(message);
    }
    kill() {
      this.killed = true;
      return true;
    }
  }
  return {
    app: { isPackaged: false },
    BrowserWindow: { getAllWindows: () => [] },
    MessageChannelMain: class {
      port1 = {};
      port2 = {};
    },
    utilityProcess: {
      fork: () => {
        const child = new Child();
        fake.children.push(child);
        return child;
      },
    },
  };
});

type FakeChild = EventEmitter & { posted: unknown[]; killed: boolean };

describe("the host supervisor", () => {
  beforeEach(() => {
    fake.children = [];
    vi.useFakeTimers();
  });

  async function supervise(options = {}) {
    const { superviseHost } = await import("../src/main/host");
    return superviseHost("host.js", "C:\\data", options);
  }

  it("shutdown asks the host to stop and resolves when it exits, without restarting it", async () => {
    const host = await supervise();
    const child = fake.children[0] as FakeChild;
    const done = host.shutdown();
    expect(child.posted).toEqual([{ type: "shutdown" }]);
    child.emit("exit", 0);
    await done;
    await vi.advanceTimersByTimeAsync(5000);
    expect(fake.children).toHaveLength(1);
    expect(child.killed).toBe(false);
  });

  it("kills a host that doesn't exit within 5 s", async () => {
    const host = await supervise();
    const child = fake.children[0] as FakeChild;
    const done = host.shutdown();
    await vi.advanceTimersByTimeAsync(5000);
    await done;
    expect(child.killed).toBe(true);
  });

  it("resume starts a new host once the old one is gone", async () => {
    const host = await supervise();
    const child = fake.children[0] as FakeChild;
    const done = host.shutdown();
    child.emit("exit", 0);
    await done;
    host.resume();
    expect(fake.children).toHaveLength(2);
  });

  it("a host that dies on its own is restarted after a second", async () => {
    await supervise();
    (fake.children[0] as FakeChild).emit("exit", 1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(fake.children).toHaveLength(2);
  });

  it("keeps restarting a failing host while an install is still fresh, then recovers", async () => {
    let installing = true;
    const states: string[] = [];
    const host = await supervise({
      stillInstalling: () => installing,
      onState: (state: { status: string }) => states.push(state.status),
    });
    for (let i = 0; i < 6; i++) {
      (fake.children.at(-1) as FakeChild).emit("exit", 1);
      await vi.advanceTimersByTimeAsync(5000);
    }
    expect(fake.children).toHaveLength(7);
    expect(states).not.toContain("failed");
    installing = false;
    (fake.children.at(-1) as FakeChild).emit("message", { type: "ready", doctor: {} });
    expect(host.state()).toEqual({ status: "ready" });
  });

  it("gives up after three failed starts when no install is under way", async () => {
    const host = await supervise({ stillInstalling: () => false });
    for (let i = 0; i < 3; i++) {
      (fake.children.at(-1) as FakeChild).emit("exit", 1);
      await vi.advanceTimersByTimeAsync(5000);
    }
    expect(fake.children).toHaveLength(3);
    expect(host.state().status).toBe("failed");
  });
});
