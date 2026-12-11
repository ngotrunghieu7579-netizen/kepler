// useConnect() on the window's own store, with a host mock shaped like the other component tests'
// (no onConnectRun): it reads the status once, however many components use it.
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({
  calls: [] as string[],
}));

vi.mock("../src/renderer/src/host", () => ({
  rpc: {
    call: async (method: string) => {
      host.calls.push(method);
      if (method === "connectionStatus") {
        const client = { present: true, state: "connected", verified: true, matches: true };
        return {
          claudeCode: { ...client, claudePath: "C:/claude.exe", viaShim: false, gitBash: true },
          claudeDesktop: { ...client, needsFirstStart: false, running: false },
          codex: { ...client, present: false, state: "not_connected" },
          run: null,
        };
      }
      return null;
    },
    onChanges: () => () => {},
    onReconnect: () => () => {},
  },
}));

import { getConnectStore, resetConnectStore, useConnect } from "../src/renderer/src/data/connect";

afterEach(() => {
  resetConnectStore();
  host.calls = [];
});

describe("useConnect", () => {
  it("starts the shared store once and shows its status", async () => {
    const a = renderHook(() => useConnect());
    const b = renderHook(() => useConnect());
    expect(a.result.current.status).toBeNull();
    await waitFor(() => expect(a.result.current.status).not.toBeNull());
    expect(b.result.current.status?.claudeCode.state).toBe("connected");
    expect(host.calls.filter((m) => m === "connectionStatus")).toHaveLength(1);
    // Nothing is out of date: no repair asked for.
    expect(host.calls).not.toContain("repairConnections");
    // The store outlives its components.
    a.unmount();
    b.unmount();
    expect(getConnectStore().getSnapshot().status).not.toBeNull();
  });

  it("a fresh store after a reset reads again", async () => {
    const { result } = renderHook(() => useConnect());
    await waitFor(() => expect(result.current.status).not.toBeNull());
    await act(async () => getConnectStore().refreshStatus());
    expect(host.calls.filter((m) => m === "connectionStatus")).toHaveLength(2);
  });
});
