// The status chip, its Activity rows and Ctrl+K's "Connect to Claude" on the connect store (area 1,
// part 2, task 4): they read the store's status (presence and every client, CF-15), and their
// Connect is the store's one tap, which also opens Settings → Claude so its progress shows (CF-16,
// CF-40). The host is a fake: each method answers from `handlers`.
import type { ConnectionStatus, ConnectRun, JobStatus } from "@kepler/backend/protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({
  calls: [] as { method: string; params: Record<string, unknown> }[],
  handlers: {} as Record<string, (params: Record<string, unknown>) => unknown>,
  runListener: null as ((run: unknown) => void) | null,
}));

vi.mock("../src/renderer/src/host", () => ({
  rpc: {
    call: async (method: string, params: Record<string, unknown>) => {
      host.calls.push({ method, params });
      const handler = host.handlers[method];
      if (!handler) throw new Error(`no handler for ${method}`);
      return handler(params);
    },
    onChanges: () => () => {},
    onReconnect: () => () => {},
    onConnectRun: (listener: (run: unknown) => void) => {
      host.runListener = listener;
      return () => {
        host.runListener = null;
      };
    },
  },
}));

import { type ConnectSnapshot, resetConnectStore } from "../src/renderer/src/data/connect";
import { COMMANDS } from "../src/renderer/src/palette/commands";
import { chipMessage, JobStatusChip } from "../src/renderer/src/shell/StatusChip";
import { SidebarStatus, SidebarTools } from "../src/renderer/src/shell/TopBar";
import { AppStateProvider } from "../src/renderer/src/state/AppStateProvider";
import { type AppState, initialState, useAppState } from "../src/renderer/src/state/app-state";

const idle: JobStatus = {
  waiting: 0,
  running: 0,
  failed: 0,
  waitingForClaude: 0,
  paused: false,
  // What jobStatus says about connections is no longer read: the store's status is.
  claudeCode: "not_connected",
  claudeDesktop: "not_connected",
  codex: "not_connected",
};

const CLIENT = { present: true, state: "connected", verified: true, matches: true } as const;

function status(over: Partial<ConnectionStatus> = {}): ConnectionStatus {
  return {
    claudeCode: { ...CLIENT, claudePath: "C:/claude.exe", viaShim: false, gitBash: true },
    claudeDesktop: { ...CLIENT, needsFirstStart: false, running: false },
    codex: { ...CLIENT, present: false, state: "not_connected" },
    run: null,
    ...over,
  };
}
const code = (over: Partial<ConnectionStatus["claudeCode"]>) => ({
  claudeCode: { ...status().claudeCode, ...over },
});
const desktop = (over: Partial<ConnectionStatus["claudeDesktop"]>) => ({
  claudeDesktop: { ...status().claudeDesktop, ...over },
});
const codex = (over: Partial<ConnectionStatus["codex"]>) => ({
  codex: { ...status().codex, ...over },
});

const RUN: ConnectRun = {
  id: 1,
  kind: "connect",
  state: "running",
  startedAt: "2026-12-09T10:00:00.000Z",
  finishedAt: null,
  clients: [],
};

function snap(over: Partial<ConnectSnapshot> = {}): ConnectSnapshot {
  return {
    status: status(),
    statusError: false,
    checking: false,
    run: null,
    connectFailure: null,
    connectFailureClients: null,
    repairing: false,
    repairDeciding: false,
    disconnecting: null,
    disconnect: null,
    busy: false,
    restarting: false,
    restart: null,
    runUnconfirmed: false,
    ...over,
  };
}

function Probe() {
  const [state] = useAppState();
  return <output data-testid="state">{JSON.stringify(state)}</output>;
}
const shown = (): AppState => JSON.parse(screen.getByTestId("state").textContent ?? "{}");

function renderIn(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <AppStateProvider initial={initialState(true, true)}>
        {ui}
        <Probe />
      </AppStateProvider>
    </QueryClientProvider>,
  );
}

const called = (method: string) => host.calls.filter((c) => c.method === method);

beforeEach(() => {
  resetConnectStore();
  host.calls = [];
  host.runListener = null;
  host.handlers = {
    jobStatus: () => idle,
    connectionStatus: () => status(),
    connectRun: () => null,
    repairConnections: () => null,
    connectAll: () => ({ ...RUN, clients: [] }),
  };
});

afterEach(() => {
  cleanup();
  resetConnectStore();
});

describe("the chip's connection message comes from the store (CF-15)", () => {
  it("says nothing for Claude Desktop alone, connected, with no Claude Code on this PC", () => {
    expect(
      chipMessage(idle, snap({ status: status(code({ present: false, state: "not_connected" })) })),
    ).toBeNull();
  });

  it("says Claude isn't connected when a Claude app on this PC isn't", () => {
    expect(
      chipMessage(idle, snap({ status: status(desktop({ state: "not_connected" })) })),
    ).toEqual({
      text: "Claude isn't connected",
      target: "agents",
    });
    expect(
      chipMessage(idle, snap({ status: status(code({ state: "not_connected" })) }))?.text,
    ).toBe("Claude isn't connected");
  });

  it("says Claude needs reconnecting when a Claude app on this PC is out of date", () => {
    expect(
      chipMessage(idle, snap({ status: status(desktop({ state: "out_of_date" })) }))?.text,
    ).toBe("Claude needs reconnecting");
  });

  it("an app that isn't on this PC never counts, whatever its state reads", () => {
    const absent = status({
      ...code({ present: false, state: "out_of_date" }),
      ...desktop({ present: false, state: "not_connected" }),
    });
    expect(chipMessage(idle, snap({ status: absent }))).toBeNull();
  });

  it("Codex: out of date shows, not connected doesn't (it has its own button)", () => {
    expect(
      chipMessage(idle, snap({ status: status(codex({ present: true, state: "out_of_date" })) })),
    ).toEqual({ text: "Codex needs reconnecting", target: "agents" });
    expect(
      chipMessage(idle, snap({ status: status(codex({ present: true, state: "not_connected" })) })),
    ).toBeNull();
  });

  it("says what is going: the repair, then a run", () => {
    expect(chipMessage(idle, snap({ repairing: true }))).toEqual({
      text: "Updating Memento's connection…",
      target: "agents",
      busy: true,
    });
    expect(chipMessage(idle, snap({ run: RUN, busy: true }))).toEqual({
      text: "Connecting to Claude…",
      target: "agents",
      busy: true,
    });
  });

  it("says nothing about connections while the back end decides whether to repair (fix round 1)", async () => {
    const outOfDate = status(desktop({ state: "out_of_date" }));
    expect(
      chipMessage(idle, snap({ status: outOfDate, repairDeciding: true, busy: true })),
    ).toBeNull();
    // Once it said it repairs, its run is going: "Updating…".
    expect(
      chipMessage(
        idle,
        snap({ status: outOfDate, repairDeciding: true, repairing: true, busy: true }),
      )?.text,
    ).toBe("Updating Memento's connection…");
    // Jobs still show meanwhile.
    expect(
      chipMessage({ ...idle, failed: 1 }, snap({ status: outOfDate, repairDeciding: true }))?.text,
    ).toBe("1 job failed");
  });

  it("the chip goes from silent straight to the real state when nothing is repaired", async () => {
    host.handlers.connectionStatus = () => status(desktop({ state: "out_of_date" }));
    let finish: (r: ConnectRun | null) => void = () => {};
    host.handlers.repairConnections = () => new Promise((resolve) => (finish = resolve));
    renderIn(<JobStatusChip />);
    await waitFor(() => expect(called("repairConnections")).toHaveLength(1));
    await act(async () => {});
    expect(screen.queryByRole("button")).toBeNull();
    await act(async () => finish(null));
    expect(await screen.findByRole("button", { name: "Claude needs reconnecting" })).toBeTruthy();
    expect(screen.queryByText("Updating Memento's connection…")).toBeNull();
  });

  it("a run for Codex alone says Codex, not Claude", () => {
    const codexRun: ConnectRun = {
      ...RUN,
      clients: [
        {
          client: "codex",
          state: "working",
          step: "write_config",
          failure: null,
          next: null,
          warnings: [],
          unchanged: false,
          backupFolders: [],
          settingsPath: null,
        },
      ],
    };
    expect(chipMessage(idle, snap({ run: codexRun, busy: true }))?.text).toBe("Connecting Codex…");
  });

  it("says nothing about connections before the status is known, or when its read failed", () => {
    expect(chipMessage(idle, snap({ status: null }))).toBeNull();
    expect(chipMessage(idle, snap({ status: null, statusError: true }))).toBeNull();
    expect(chipMessage(idle, null)).toBeNull();
  });

  it("background work still comes first", () => {
    const notConnected = snap({ status: status(code({ state: "not_connected" })) });
    expect(chipMessage({ ...idle, failed: 2 }, notConnected)?.text).toBe("2 jobs failed");
    expect(chipMessage(undefined, notConnected)?.text).toBe("Claude isn't connected");
  });

  it("ignores what jobStatus says about connections: the store is the one source", async () => {
    renderIn(<JobStatusChip />);
    await waitFor(() => expect(called("connectionStatus")).toHaveLength(1));
    await waitFor(() => expect(called("jobStatus")).toHaveLength(1));
    await act(async () => {});
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("Activity's Connect is the one tap, and shows its progress (CF-16)", () => {
  it("Connect runs connectAll for the Claude apps and opens Settings → Claude", async () => {
    host.handlers.connectionStatus = () => status(code({ state: "not_connected" }));
    const user = userEvent.setup();
    renderIn(<JobStatusChip />);
    await user.click(await screen.findByRole("button", { name: "Claude isn't connected" }));
    await user.click(screen.getByRole("button", { name: "Connect" }));
    await waitFor(() => expect(called("connectAll")).toHaveLength(1));
    expect(called("connectAll")[0]?.params).toEqual({});
    expect(shown()).toMatchObject({
      sheet: "settings",
      sheetTarget: "agents",
      activityOpen: false,
    });
  });

  it("Reconnect says so when a Claude app is out of date", async () => {
    host.handlers.connectionStatus = () => status(desktop({ state: "out_of_date" }));
    const user = userEvent.setup();
    renderIn(<JobStatusChip />);
    await user.click(await screen.findByRole("button", { name: "Claude needs reconnecting" }));
    await user.click(screen.getByRole("button", { name: "Reconnect" }));
    await waitFor(() => expect(called("connectAll")).toHaveLength(1));
    expect(called("connectAll")[0]?.params).toEqual({});
  });

  it("Codex out of date reconnects Codex only", async () => {
    host.handlers.connectionStatus = () => status(codex({ present: true, state: "out_of_date" }));
    const user = userEvent.setup();
    renderIn(<JobStatusChip />);
    await user.click(await screen.findByRole("button", { name: "Codex needs reconnecting" }));
    await user.click(screen.getByRole("button", { name: "Reconnect" }));
    await waitFor(() => expect(called("connectAll")).toHaveLength(1));
    expect(called("connectAll")[0]?.params).toEqual({ clients: ["codex"] });
    expect(shown()).toMatchObject({ sheet: "settings", sheetTarget: "agents" });
  });

  it("shows a run going as it goes, with no second Connect", async () => {
    host.handlers.connectionStatus = () => status(code({ state: "not_connected" }));
    const user = userEvent.setup();
    renderIn(<JobStatusChip />);
    await screen.findByRole("button", { name: "Claude isn't connected" });
    await act(async () => host.runListener?.(RUN));
    const chip = await screen.findByRole("button", { name: "Connecting to Claude…" });
    await user.click(chip);
    expect(screen.getByRole("dialog", { name: "Activity" }).textContent).toContain(
      "Connecting to Claude…",
    );
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
  });

  it("a Connect that waits on a Disconnect going is aria-disabled and starts nothing", async () => {
    host.handlers.connectionStatus = () => status(code({ state: "not_connected" }));
    host.handlers.planConnection = () => new Promise(() => {});
    const { connectActions } = await import("../src/renderer/src/data/connect");
    const user = userEvent.setup();
    renderIn(<JobStatusChip />);
    await user.click(await screen.findByRole("button", { name: "Claude isn't connected" }));
    void connectActions().disconnect("claude-desktop");
    const connect = await screen.findByRole("button", { name: "Connect" });
    await waitFor(() => expect(connect.getAttribute("aria-disabled")).toBe("true"));
    await user.click(connect);
    expect(called("connectAll")).toHaveLength(0);
    expect(shown().sheet).toBeNull();
  });
});

describe("Claude Code's folder without its program (fix round 1)", () => {
  // The folder is there, so Claude Code counts as on this PC, but Kepler can't find claude.exe:
  // connecting it can only fail, so the chip names that and its action only opens Settings.
  const unfound = (over: Partial<ConnectionStatus> = {}) =>
    status({ ...code({ state: "not_connected", claudePath: null }), ...over });

  it("the chip says Claude Code not found, and nothing implies Desktop is disconnected", () => {
    expect(chipMessage(idle, snap({ status: unfound() }))).toEqual({
      text: "Claude Code not found",
      target: "agents",
    });
    expect(chipMessage(idle, snap({ status: unfound() }))?.text).not.toMatch(/isn't connected/);
  });

  it("Claude Desktop not connected beside it still says so, and its tap names Desktop only", async () => {
    host.handlers.connectionStatus = () => unfound(desktop({ state: "not_connected" }));
    expect(
      chipMessage(idle, snap({ status: unfound(desktop({ state: "not_connected" })) }))?.text,
    ).toBe("Claude isn't connected");
    const user = userEvent.setup();
    renderIn(<JobStatusChip />);
    await user.click(await screen.findByRole("button", { name: "Claude isn't connected" }));
    await user.click(screen.getByRole("button", { name: "Connect" }));
    await waitFor(() => expect(called("connectAll")).toHaveLength(1));
    expect(called("connectAll")[0]?.params).toEqual({ clients: ["claude-desktop"] });
  });

  it("Activity's row says so and its action opens Settings → Claude without a run", async () => {
    host.handlers.connectionStatus = () => unfound();
    const user = userEvent.setup();
    renderIn(<JobStatusChip />);
    await user.click(await screen.findByRole("button", { name: "Claude Code not found" }));
    const activity = screen.getByRole("dialog", { name: "Activity" });
    expect(activity.textContent).toContain("Claude Code not found");
    expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Open Settings" }));
    await act(async () => {});
    expect(called("connectAll")).toHaveLength(0);
    expect(shown()).toMatchObject({
      sheet: "settings",
      sheetTarget: "agents",
      activityOpen: false,
    });
  });

  it("Ctrl+K's Connect only opens Settings → Claude", async () => {
    host.handlers.connectionStatus = () => unfound();
    const { getConnectStore } = await import("../src/renderer/src/data/connect");
    getConnectStore().start();
    await waitFor(() => expect(getConnectStore().getSnapshot().status).not.toBeNull());
    const dispatch = vi.fn();
    const found = COMMANDS.find((c) => c.id === "connect-agents");
    found?.run(dispatch, { call: vi.fn() });
    await act(async () => {});
    expect(called("connectAll")).toHaveLength(0);
    expect(dispatch).toHaveBeenCalledWith({
      type: "openSheet",
      sheet: "settings",
      target: "agents",
    });
  });

  it("connected, with the program gone since, is no news", () => {
    expect(chipMessage(idle, snap({ status: status(code({ claudePath: null })) }))).toBeNull();
  });
});

describe("Ctrl+K's Connect your agents (CF-40)", () => {
  const command = () => {
    const found = COMMANDS.find((c) => c.id === "connect-agents");
    if (!found) throw new Error("no connect-agents command");
    return found;
  };

  it("connects every installed agent that isn't connected and opens Settings → Connected agents", async () => {
    host.handlers.connectionStatus = () => status(code({ state: "not_connected" }));
    const { getConnectStore } = await import("../src/renderer/src/data/connect");
    getConnectStore().start();
    await waitFor(() => expect(getConnectStore().getSnapshot().status).not.toBeNull());
    const dispatch = vi.fn();
    command().run(dispatch, { call: vi.fn() });
    await waitFor(() => expect(called("connectAll")).toHaveLength(1));
    // Settings' "Connect all installed": the agents on this PC that aren't connected, by name.
    expect(called("connectAll")[0]?.params).toEqual({ clients: ["claude-code"] });
    expect(dispatch).toHaveBeenCalledWith({
      type: "openSheet",
      sheet: "settings",
      target: "agents",
    });
  });

  it("only opens Settings → Claude before the status is known (fix round 1)", async () => {
    host.handlers.connectionStatus = () => new Promise(() => {});
    const { getConnectStore } = await import("../src/renderer/src/data/connect");
    getConnectStore().start();
    const dispatch = vi.fn();
    command().run(dispatch, { call: vi.fn() });
    await act(async () => {});
    expect(called("connectAll")).toHaveLength(0);
    expect(dispatch).toHaveBeenCalledWith({
      type: "openSheet",
      sheet: "settings",
      target: "agents",
    });
  });

  it("only opens Settings → Claude when the last status read failed (fix round 1)", async () => {
    host.handlers.connectionStatus = () => status(code({ state: "not_connected" }));
    const { getConnectStore } = await import("../src/renderer/src/data/connect");
    const store = getConnectStore();
    store.start();
    await waitFor(() => expect(store.getSnapshot().status).not.toBeNull());
    // A read that fails later keeps the last status: what it says may no longer hold.
    host.handlers.connectionStatus = () => {
      throw new Error("no");
    };
    await store.refreshStatus();
    expect(store.getSnapshot()).toMatchObject({ statusError: true });
    const dispatch = vi.fn();
    command().run(dispatch, { call: vi.fn() });
    await act(async () => {});
    expect(called("connectAll")).toHaveLength(0);
    expect(dispatch).toHaveBeenCalledWith({
      type: "openSheet",
      sheet: "settings",
      target: "agents",
    });
  });

  it("only opens Settings → Claude when every Claude app on this PC is connected", async () => {
    const { getConnectStore } = await import("../src/renderer/src/data/connect");
    getConnectStore().start();
    await waitFor(() => expect(getConnectStore().getSnapshot().status).not.toBeNull());
    const dispatch = vi.fn();
    command().run(dispatch, { call: vi.fn() });
    await act(async () => {});
    expect(called("connectAll")).toHaveLength(0);
    expect(dispatch).toHaveBeenCalledWith({
      type: "openSheet",
      sheet: "settings",
      target: "agents",
    });
  });
});

/** Esc as the shell handles it: Activity closes. */
function EscCloses() {
  const [, dispatch] = useAppState();
  return (
    <button type="button" onClick={() => dispatch({ type: "closeActivity" })}>
      Esc
    </button>
  );
}

describe("focus never falls to the page when the chip or Activity goes (B-I1)", () => {
  const searchButton = () => screen.getByRole("button", { name: /Search everything/ });

  it("Esc inside Activity gives focus back to the chip", async () => {
    host.handlers.connectionStatus = () => status(code({ state: "not_connected" }));
    const user = userEvent.setup();
    renderIn(
      <>
        <>
          <SidebarTools />
          <SidebarStatus />
        </>
        <EscCloses />
      </>,
    );
    const chip = await screen.findByRole("button", { name: "Claude isn't connected" });
    await user.click(chip);
    screen.getByRole("button", { name: "Connect" }).focus();
    // As Esc would: the shell closes Activity while focus is inside it.
    await act(async () =>
      screen
        .getByRole("button", { name: "Esc" })
        .dispatchEvent(new MouseEvent("click", { bubbles: true })),
    );
    expect(screen.queryByRole("dialog", { name: "Activity" })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(chip));
  });

  it("when a run ends and the chip goes, focus moves to the top bar's search", async () => {
    let current = status(code({ state: "not_connected" }));
    host.handlers.connectionStatus = () => current;
    renderIn(
      <>
        <SidebarTools />
        <SidebarStatus />
      </>,
    );
    await screen.findByRole("button", { name: "Claude isn't connected" });
    await act(async () => host.runListener?.(RUN));
    const chip = await screen.findByRole("button", { name: "Connecting to Claude…" });
    chip.focus();
    current = status();
    await act(async () =>
      host.runListener?.({ ...RUN, state: "done", finishedAt: "2026-12-09T10:01:00.000Z" }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /Claude|Connecting/ })).toBeNull(),
    );
    await waitFor(() => expect(document.activeElement).toBe(searchButton()));
  });

  it("when Retry clears the last failed job, Activity and the chip go, and focus moves to the search", async () => {
    let failed = 1;
    host.handlers.jobStatus = () => ({ ...idle, failed });
    host.handlers.retryFailedJobs = () => {
      failed = 0;
      return 1;
    };
    const user = userEvent.setup();
    renderIn(
      <>
        <SidebarTools />
        <SidebarStatus />
      </>,
    );
    await user.click(await screen.findByRole("button", { name: "1 job failed" }));
    await user.click(screen.getByRole("button", { name: /Retry/ }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Activity" })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(searchButton()));
  });
});
