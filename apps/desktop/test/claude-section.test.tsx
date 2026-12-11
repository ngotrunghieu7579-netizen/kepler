// Settings → Claude on the connect store (area 1, part 2, task 2): no button until presence is
// known, one tap through connectAll, one line per client from the run, the result's one action,
// Restart Claude Desktop, "See what changes", Disconnect, Codex, Git for Windows, and where focus
// goes. The host is a fake: each method answers from `handlers`; run events are sent with `emit`.
import type {
  ConnectionPlan,
  ConnectionStatus,
  ConnectRun,
  ConnectRunClient,
  HostMethod,
} from "@kepler/backend/protocol";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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

import {
  connectAndShow,
  getConnectStore,
  resetConnectStore,
} from "../src/renderer/src/data/connect";
import { createQueryClient, useClaudeStatus } from "../src/renderer/src/data/queries";
import { RpcError } from "../src/renderer/src/rpc";
import { ClaudeSection } from "../src/renderer/src/sheets/settings/ClaudeSection";
import { DesktopInstructionsSection } from "../src/renderer/src/sheets/settings/DesktopInstructionsSection";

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

const connected = { state: "connected", verified: true, matches: true } as const;
const allConnected = () =>
  status({
    claudeCode: { ...status().claudeCode, ...connected },
    claudeDesktop: { ...status().claudeDesktop, ...connected },
  });

function runClient(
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
      runClient("claude-code", { state: "working", step: "install_plugin" }),
      runClient("claude-desktop"),
    ],
    ...over,
  };
}

const done = (clients: ConnectRunClient[], over: Partial<ConnectRun> = {}) =>
  run({ state: "done", finishedAt: "2026-12-09T10:01:00.000Z", clients, ...over });

const PLAN: ConnectionPlan = {
  token: "plan-1",
  changes: [
    {
      path: String.raw`C:\Users\me\AppData\Roaming\Claude\claude_desktop_config.json`,
      label: "Claude Desktop's settings",
      diff: '+ "kepler": { "command": "Kepler.exe" }',
    },
  ],
  manual: [],
  warnings: [],
  settingsPath: null,
};

const called = (method: HostMethod) => host.calls.filter((c) => c.method === method);

/** Sends a run event from the host, as the back end does on every step. */
async function emit(r: ConnectRun) {
  await act(async () => host.runListener?.(r));
}

let client: QueryClient;
const kepler = {
  pickClaudeExe: vi.fn<() => Promise<string | null>>(),
  openConfigFile: vi.fn<(path: string) => Promise<void>>(),
};

function renderSection(bare = false) {
  return render(
    <QueryClientProvider client={client}>
      <ClaudeSection bare={bare} />
    </QueryClientProvider>,
  );
}

const section = () => screen.getByRole("region", { name: "Connections" });
/** One client's row, by its name. */
const row = async (name: string) =>
  (await within(section()).findByText(name, { selector: "span" })).closest("li") as HTMLElement;
const primary = (name: RegExp | string = /to Claude|Connecting/) =>
  within(section()).findByRole("button", { name });

beforeEach(() => {
  resetConnectStore();
  host.calls = [];
  host.runListener = null;
  client = createQueryClient();
  host.handlers = {
    connectionStatus: () => status(),
    connectRun: () => null,
    repairConnections: () => null,
    jobStatus: () => null,
    claudeStatus: () => null,
  };
  for (const fn of Object.values(kepler)) fn.mockReset();
  kepler.openConfigFile.mockResolvedValue();
  Object.assign(window, { kepler });
});

afterEach(() => {
  cleanup();
  resetConnectStore();
});

describe("before the status is known (CF-5, CF-21)", () => {
  it("shows no button until the status read answers, then Connect to Claude", async () => {
    let answer: (s: ConnectionStatus) => void = () => {};
    host.handlers.connectionStatus = () => new Promise((resolve) => (answer = resolve));
    renderSection();
    expect(await within(section()).findByText("Checking your Claude apps…")).toBeTruthy();
    expect(within(section()).queryByRole("button")).toBeNull();
    await act(async () => answer(status()));
    expect(await primary("Connect to Claude")).toBeTruthy();
    expect(within(section()).queryByText("Checking your Claude apps…")).toBeNull();
  });

  it("a status read that fails says so with Try again, which reads again", async () => {
    host.handlers.connectionStatus = () => {
      throw new Error("Kepler's back end didn't answer. It may be restarting.");
    };
    const user = userEvent.setup();
    renderSection();
    expect(
      await within(section()).findByText("Kepler couldn't check your Claude apps."),
    ).toBeTruthy();
    expect(within(section()).queryByRole("button", { name: /to Claude/ })).toBeNull();
    host.handlers.connectionStatus = () => status();
    await user.click(within(section()).getByRole("button", { name: "Try again" }));
    expect(await primary("Connect to Claude")).toBeTruthy();
    expect(called("connectionStatus")).toHaveLength(2);
  });

  it("says Reconnect to Claude when a Claude app needs reconnecting", async () => {
    host.handlers.connectionStatus = () =>
      status({ claudeDesktop: { ...status().claudeDesktop, state: "out_of_date" } });
    renderSection();
    expect(await primary("Reconnect to Claude")).toBeTruthy();
    expect(within(await row("Claude Desktop")).getByText("Needs reconnecting")).toBeTruthy();
  });

  it("everything connected: no Connect button, one Disconnect per app", async () => {
    host.handlers.connectionStatus = allConnected;
    renderSection();
    expect(
      await within(section()).findByText(/Every Claude app on this PC shares your memory/),
    ).toBeTruthy();
    expect(within(section()).queryByRole("button", { name: /to Claude/ })).toBeNull();
    expect(within(section()).getByRole("button", { name: "Disconnect Claude Code" })).toBeTruthy();
    expect(
      within(section()).getByRole("button", { name: "Disconnect Claude Desktop" }),
    ).toBeTruthy();
  });
});

describe("one tap (CF-3, CF-16, CF-27)", () => {
  it("calls connectAll once, stays focused and aria-disabled while it runs, and shows each client's step", async () => {
    host.handlers.connectAll = () => run();
    host.handlers.connectRun = () => run();
    const user = userEvent.setup();
    renderSection();
    const button = await primary("Connect to Claude");
    await user.click(button);
    const working = await primary("Connecting…");
    expect(working).toBe(button);
    expect(working.getAttribute("aria-disabled")).toBe("true");
    expect((working as HTMLButtonElement).disabled).toBe(false);
    expect(document.activeElement).toBe(working);
    // One line per client, from its step.
    expect(within(await row("Claude Code")).getByText("Installing Kepler's plugin…")).toBeTruthy();
    expect(within(await row("Claude Desktop")).getByText("Claude Desktop is next.")).toBeTruthy();
    // A second tap starts nothing.
    await user.click(working);
    expect(called("connectAll")).toHaveLength(1);
    expect(called("connectAll")[0]?.params).toEqual({});
    await emit(
      run({
        clients: [
          runClient("claude-code", { state: "connected", next: "new_session" }),
          runClient("claude-desktop", { state: "working", step: "verify" }),
        ],
      }),
    );
    expect(
      within(await row("Claude Desktop")).getByText(
        "Checking that Claude Desktop can reach Kepler…",
      ),
    ).toBeTruthy();
  });

  it("ends with one result line per client, the next step and the backup folder, and focus never falls to <body>", async () => {
    host.handlers.connectAll = () => run();
    const user = userEvent.setup();
    renderSection();
    await user.click(await primary("Connect to Claude"));
    host.handlers.connectionStatus = allConnected;
    await emit(
      done([
        runClient("claude-code", {
          state: "connected",
          next: "new_session",
          backupFolders: [String.raw`C:\Users\me\Kepler\backups\connect-20261209`],
        }),
        runClient("claude-desktop", { state: "connected", unchanged: true, next: null }),
      ]),
    );
    const code = await row("Claude Code");
    expect(await within(code).findByText("Claude Code is connected and answering.")).toBeTruthy();
    expect(
      within(code).getByText("Start a new Claude Code session: it opens with your briefing."),
    ).toBeTruthy();
    expect(code.textContent).toContain(String.raw`C:\Users\me\Kepler\backups\connect-20261209`);
    const desktop = await row("Claude Desktop");
    expect(
      within(desktop).getByText("Claude Desktop was already connected and is answering."),
    ).toBeTruthy();
    // Everything is connected now, so the button is gone; focus didn't go with it.
    await waitFor(() =>
      expect(within(section()).queryByRole("button", { name: /to Claude/ })).toBeNull(),
    );
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(section().contains(document.activeElement)).toBe(true);
  });

  it("a client that fails says one sentence and one button, never the raw text, and focus goes to that button", async () => {
    host.handlers.connectAll = () => run();
    const user = userEvent.setup();
    renderSection();
    await user.click(await primary("Connect to Claude"));
    const path = String.raw`C:\Users\me\AppData\Roaming\Claude\claude_desktop_config.json`;
    await emit(
      done([
        runClient("claude-code", { state: "connected", next: "new_session" }),
        runClient("claude-desktop", {
          state: "failed",
          failure: { code: "config_invalid", action: "open_file", path },
        }),
      ]),
    );
    const desktop = await row("Claude Desktop");
    expect(
      await within(desktop).findByText(
        "One of Claude's settings files can't be read, so Kepler changed nothing.",
      ),
    ).toBeTruthy();
    const open = within(desktop).getByRole("button", { name: "Open the file" });
    await waitFor(() => expect(document.activeElement).toBe(open));
    await user.click(open);
    expect(kepler.openConfigFile).toHaveBeenCalledWith(path);
    expect(section().textContent).not.toMatch(/config_invalid|position|JSON/);
  });

  it("Try again on a failed client taps again", async () => {
    host.handlers.connectAll = () => run();
    const user = userEvent.setup();
    renderSection();
    await user.click(await primary("Connect to Claude"));
    await emit(
      done([
        runClient("claude-code", {
          state: "failed",
          failure: { code: "verify_timeout", action: "try_again" },
        }),
        runClient("claude-desktop", { state: "connected", next: null }),
      ]),
    );
    const code = await row("Claude Code");
    expect(
      await within(code).findByText("Kepler was added, but it didn't answer in time when checked."),
    ).toBeTruthy();
    host.handlers.connectAll = () => run({ id: 2 });
    await user.click(within(code).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(called("connectAll")).toHaveLength(2));
    // That client only, not both Claude apps (task 2 review, minor).
    expect(called("connectAll")[1]?.params).toEqual({ clients: ["claude-code"] });
  });

  it("Try again on a failed Claude Desktop beside a connected Claude Code retries Claude Desktop only", async () => {
    host.handlers.connectAll = () => run();
    const user = userEvent.setup();
    renderSection();
    await user.click(await primary("Connect to Claude"));
    await emit(
      done([
        runClient("claude-code", { state: "connected", next: null }),
        runClient("claude-desktop", {
          state: "failed",
          failure: { code: "config_locked", action: "try_again" },
        }),
      ]),
    );
    const desktop = await row("Claude Desktop");
    await within(desktop).findByText(/in use or protected/);
    host.handlers.connectAll = () => run({ id: 2 });
    await user.click(within(desktop).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(called("connectAll")).toHaveLength(2));
    expect(called("connectAll").map((c) => c.params)).toEqual([
      {},
      { clients: ["claude-desktop"] },
    ]);
  });

  it("Claude Code not found during the run offers Locate claude.exe…", async () => {
    host.handlers.connectAll = () => run();
    kepler.pickClaudeExe.mockResolvedValue(String.raw`D:\tools\claude.exe`);
    host.handlers.setClaudePath = () => undefined;
    const user = userEvent.setup();
    renderSection();
    await user.click(await primary("Connect to Claude"));
    await emit(
      done([
        runClient("claude-code", {
          state: "failed",
          failure: { code: "claude_not_found", action: "locate_claude" },
        }),
        runClient("claude-desktop", { state: "skipped" }),
      ]),
    );
    const code = await row("Claude Code");
    expect(await within(code).findByText("Kepler can't find Claude Code on this PC.")).toBeTruthy();
    expect(
      within(await row("Claude Desktop")).getByText("Claude Desktop isn't on this PC."),
    ).toBeTruthy();
    const reads = called("connectionStatus").length;
    await user.click(within(code).getByRole("button", { name: "Locate claude.exe…" }));
    await waitFor(() =>
      expect(called("setClaudePath")[0]?.params).toEqual({ path: String.raw`D:\tools\claude.exe` }),
    );
    await waitFor(() => expect(called("connectionStatus").length).toBeGreaterThan(reads));
  });

  it("a tap that fails before any run says the code's sentence, never the message", async () => {
    host.handlers.connectAll = () => {
      throw new RpcError(
        "Connecting from a development build is not allowed. Run `kepler`.",
        "invalid",
        {
          code: "dev_build",
          action: "none",
        },
      );
    };
    const user = userEvent.setup();
    renderSection();
    await user.click(await primary("Connect to Claude"));
    expect(
      await within(section()).findByText(
        "This development copy of Kepler can't connect your Claude apps.",
      ),
    ).toBeTruthy();
    expect(section().textContent).not.toMatch(/kepler`|not allowed/);
    // dev_build has nothing to do: no button beside it.
    expect(document.activeElement).not.toBe(document.body);
  });

  it("the run's warnings show with their own button: settings_unreadable opens that file", async () => {
    host.handlers.connectAll = () => run();
    const settings = String.raw`C:\Users\me\.claude\settings.json`;
    const user = userEvent.setup();
    renderSection();
    await user.click(await primary("Connect to Claude"));
    // The status read after the run agrees with it, as the back end's would.
    host.handlers.connectionStatus = allConnected;
    await emit(
      done([
        runClient("claude-code", {
          state: "connected",
          next: "new_session",
          warnings: ["settings_unreadable"],
          settingsPath: settings,
        }),
        runClient("claude-desktop", { state: "connected" }),
      ]),
    );
    const code = await row("Claude Code");
    expect(
      await within(code).findByText(
        "Connected, but Claude Code's own settings file can't be read, so Kepler left it alone.",
      ),
    ).toBeTruthy();
    await user.click(within(code).getByRole("button", { name: "Open the file" }));
    expect(kepler.openConfigFile).toHaveBeenCalledWith(settings);
  });
});

describe("Restart Claude Desktop (CF-19)", () => {
  const desktopDone = () =>
    done([
      runClient("claude-code", { state: "connected", next: "new_session" }),
      runClient("claude-desktop", { state: "connected", next: "restart_desktop" }),
    ]);

  it("isn't offered when Claude Desktop isn't running: it picks up the change when it starts", async () => {
    host.handlers.connectAll = () => run();
    const user = userEvent.setup();
    renderSection();
    await user.click(await primary("Connect to Claude"));
    host.handlers.connectionStatus = allConnected;
    await emit(desktopDone());
    const desktop = await row("Claude Desktop");
    expect(
      await within(desktop).findByText(
        "Claude Desktop picks up the change the next time it starts.",
      ),
    ).toBeTruthy();
    expect(within(desktop).queryByRole("button", { name: "Restart Claude Desktop" })).toBeNull();
  });

  it("is offered when it is running, and says how the restart ended", async () => {
    host.handlers.connectAll = () => run();
    const user = userEvent.setup();
    renderSection();
    await user.click(await primary("Connect to Claude"));
    host.handlers.connectionStatus = () =>
      status({
        claudeCode: { ...status().claudeCode, ...connected },
        claudeDesktop: { ...status().claudeDesktop, ...connected, running: true },
      });
    await emit(desktopDone());
    const desktop = await row("Claude Desktop");
    const restart = await within(desktop).findByRole("button", { name: "Restart Claude Desktop" });
    expect(
      within(desktop).getByText("Restart Claude Desktop so it picks up the change."),
    ).toBeTruthy();
    // Restart never takes focus on its own (it closes Claude Desktop and any open chat): focus
    // goes to Claude Desktop's result line, with Restart one Tab away.
    const line = within(desktop).getByText("Claude Desktop is connected and answering.");
    await waitFor(() => expect(document.activeElement).toBe(line));
    host.handlers.restartClaudeDesktop = () => ({ restarted: true });
    await user.keyboard("{Enter}");
    await user.keyboard(" ");
    expect(called("restartClaudeDesktop")).toHaveLength(0);
    await user.tab();
    expect(document.activeElement).toBe(restart);
    let finish: (r: unknown) => void = () => {};
    host.handlers.restartClaudeDesktop = () => new Promise((resolve) => (finish = resolve));
    await user.click(restart);
    const working = await within(desktop).findByRole("button", {
      name: "Restarting Claude Desktop…",
    });
    expect(working.getAttribute("aria-disabled")).toBe("true");
    await user.click(working);
    expect(called("restartClaudeDesktop")).toHaveLength(1);
    await act(async () => finish({ restarted: false, reason: "not_closed" }));
    expect(
      await within(desktop).findByText("Claude Desktop didn't close, so restart it yourself."),
    ).toBeTruthy();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("a restart that worked says so and isn't offered again", async () => {
    host.handlers.connectAll = () => run();
    host.handlers.restartClaudeDesktop = () => ({ restarted: true });
    const runningStatus = () =>
      status({
        claudeCode: { ...status().claudeCode, ...connected },
        claudeDesktop: { ...status().claudeDesktop, ...connected, running: true },
      });
    const user = userEvent.setup();
    renderSection();
    await user.click(await primary("Connect to Claude"));
    host.handlers.connectionStatus = runningStatus;
    await emit(desktopDone());
    const desktop = await row("Claude Desktop");
    await user.click(
      await within(desktop).findByRole("button", { name: "Restart Claude Desktop" }),
    );
    expect(
      await within(desktop).findByText("Claude Desktop restarted and can use your memory."),
    ).toBeTruthy();
    expect(within(desktop).queryByRole("button", { name: "Restart Claude Desktop" })).toBeNull();
  });

  it("Claude Desktop already closed is not a failure", async () => {
    host.handlers.connectAll = () => run();
    host.handlers.restartClaudeDesktop = () => ({ restarted: false, reason: "not_running" });
    const user = userEvent.setup();
    renderSection();
    await user.click(await primary("Connect to Claude"));
    host.handlers.connectionStatus = () =>
      status({
        claudeCode: { ...status().claudeCode, ...connected },
        claudeDesktop: { ...status().claudeDesktop, ...connected, running: true },
      });
    await emit(desktopDone());
    const desktop = await row("Claude Desktop");
    await user.click(
      await within(desktop).findByRole("button", { name: "Restart Claude Desktop" }),
    );
    const line = await within(desktop).findByText(
      "Claude Desktop isn't running, so it picks up the change the next time it starts.",
    );
    expect(line.closest("[data-tone]")?.getAttribute("data-tone")).toBe("done");
  });
});

describe("See what changes (CF-31)", () => {
  it("is a quiet disclosure, and each client's plan shows or fails on its own", async () => {
    host.handlers.planConnection = (p) => {
      if (p.client === "claude-code")
        throw new RpcError("raw parse position 3", "invalid", {
          code: "config_invalid",
          action: "open_file",
        });
      return PLAN;
    };
    const user = userEvent.setup();
    renderSection();
    const toggle = await within(section()).findByRole("button", { name: "See what changes" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await user.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(await within(section()).findByText(PLAN.changes[0]?.path as string)).toBeTruthy();
    expect(section().textContent).toContain('+ "kepler": { "command": "Kepler.exe" }');
    expect(
      within(section()).getByText(
        "One of Claude's settings files can't be read, so Kepler changed nothing.",
      ),
    ).toBeTruthy();
    expect(section().textContent).not.toMatch(/raw parse/);
    expect(called("planConnection").map((c) => c.params)).toEqual([
      { client: "claude-code", action: "connect" },
      { client: "claude-desktop", action: "connect" },
    ]);
    await user.click(toggle);
    expect(within(section()).queryByText(PLAN.changes[0]?.path as string)).toBeNull();
    expect(called("applyConnection")).toHaveLength(0);
    expect(called("connectAll")).toHaveLength(0);
  });

  it("names no command when Claude Code can't be found, only the sentence", async () => {
    host.handlers.planConnection = () => ({
      ...PLAN,
      manual: ["claude plugin install kepler@kepler --scope user"],
    });
    const user = userEvent.setup();
    renderSection();
    await user.click(await within(section()).findByRole("button", { name: "See what changes" }));
    expect(
      (await within(section()).findAllByText("Kepler can't find Claude Code on this PC.")).length,
    ).toBeGreaterThan(0);
    expect(section().textContent).not.toMatch(/claude plugin|terminal/);
  });
});

describe("Disconnect (CF-6, CF-25)", () => {
  const PLAN_OUT: ConnectionPlan = { ...PLAN, token: "out-1" };

  it("is per app, says what was done, and focus stays in the section when its button goes", async () => {
    host.handlers.connectionStatus = allConnected;
    host.handlers.planConnection = () => PLAN_OUT;
    host.handlers.applyConnection = () => {
      host.handlers.connectionStatus = () =>
        status({ claudeCode: { ...status().claudeCode, ...connected } });
      return { written: [], backups: [], backupFolders: [], manual: [] };
    };
    const user = userEvent.setup();
    renderSection();
    const button = await within(section()).findByRole("button", {
      name: "Disconnect Claude Desktop",
    });
    await user.click(button);
    expect(
      await within(await row("Claude Desktop")).findByText(
        "Claude Desktop is disconnected. Restart Claude Desktop so it lets go of Kepler.",
      ),
    ).toBeTruthy();
    expect(called("planConnection")[0]?.params).toEqual({
      client: "claude-desktop",
      action: "disconnect",
    });
    await waitFor(() =>
      expect(
        within(section()).queryByRole("button", { name: "Disconnect Claude Desktop" }),
      ).toBeNull(),
    );
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    expect(section().contains(document.activeElement)).toBe(true);
  });

  it("never says disconnected while Claude Code still has the plugin; offers Locate claude.exe…", async () => {
    host.handlers.connectionStatus = allConnected;
    host.handlers.planConnection = () => ({ ...PLAN_OUT, manual: ["claude plugin uninstall"] });
    host.handlers.applyConnection = () => ({
      written: [],
      backups: [],
      backupFolders: [],
      manual: ["claude plugin uninstall kepler@kepler"],
    });
    const user = userEvent.setup();
    renderSection();
    await user.click(
      await within(section()).findByRole("button", { name: "Disconnect Claude Code" }),
    );
    const code = await row("Claude Code");
    expect(
      await within(code).findByText(
        "Kepler can't find Claude Code, so its plugin is still turned on. Show Kepler where Claude Code is to finish.",
      ),
    ).toBeTruthy();
    expect(within(code).getByRole("button", { name: "Locate claude.exe…" })).toBeTruthy();
    expect(section().textContent).not.toMatch(/is disconnected|claude plugin/);
  });

  it("a failed disconnect says the code's sentence, and Try again disconnects again", async () => {
    host.handlers.connectionStatus = allConnected;
    host.handlers.planConnection = () => {
      throw new RpcError("EPERM: operation not permitted, rename", "invalid", {
        code: "config_locked",
        action: "try_again",
        path: "C:/x.json",
      });
    };
    const user = userEvent.setup();
    renderSection();
    await user.click(
      await within(section()).findByRole("button", { name: "Disconnect Claude Desktop" }),
    );
    const desktop = await row("Claude Desktop");
    expect(
      await within(desktop).findByText(
        "One of Claude's settings files is in use or protected, so Kepler changed nothing.",
      ),
    ).toBeTruthy();
    expect(section().textContent).not.toMatch(/EPERM/);
    await user.click(within(desktop).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(called("planConnection")).toHaveLength(2));
    expect(called("planConnection")[1]?.params).toEqual({
      client: "claude-desktop",
      action: "disconnect",
    });
  });

  it("past its time limit says it is still going, keeps the buttons off, and Check again frees them", async () => {
    host.handlers.connectionStatus = allConnected;
    host.handlers.planConnection = () => PLAN_OUT;
    host.handlers.applyConnection = () => {
      throw new RpcError("Kepler's back end hasn't answered yet.", "still_running");
    };
    const user = userEvent.setup();
    renderSection();
    await user.click(
      await within(section()).findByRole("button", { name: "Disconnect Claude Code" }),
    );
    const code = await row("Claude Code");
    expect(
      await within(code).findByText(
        "Kepler is still taking itself out of Claude Code. Check again in a moment.",
      ),
    ).toBeTruthy();
    const other = within(section()).getByRole("button", { name: "Disconnect Claude Desktop" });
    expect(other.getAttribute("aria-disabled")).toBe("true");
    await user.click(within(code).getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(other.getAttribute("aria-disabled")).not.toBe("true"));
    // The status has answered: the "still taking itself out" line goes with it.
    expect(within(code).queryByText(/still taking itself out/)).toBeNull();
  });
});

describe("Codex (CF-38)", () => {
  it("has its own row button named by its visible text, and connects through connectAll for Codex only", async () => {
    host.handlers.connectionStatus = () =>
      status({ codex: { ...CLIENT, present: true, state: "out_of_date" } });
    host.handlers.connectAll = () => run({ clients: [runClient("codex", { state: "working" })] });
    const user = userEvent.setup();
    renderSection();
    const codex = await row("Codex");
    expect(within(codex).getByText("Needs reconnecting")).toBeTruthy();
    const button = within(codex).getByRole("button", { name: "Reconnect Codex" });
    expect(button.textContent).toBe("Reconnect Codex");
    await user.click(button);
    expect(called("connectAll")[0]?.params).toEqual({ clients: ["codex"] });
    host.handlers.connectionStatus = () => status({ codex: { ...CLIENT, ...connected } });
    await emit(
      done([runClient("codex", { state: "connected", next: "new_session" })], {
        clients: [runClient("codex", { state: "connected", next: "new_session" })],
      }),
    );
    expect(await within(codex).findByText("Codex is connected and answering.")).toBeTruthy();
  });

  it("is left out when it isn't on this PC and has nothing of Kepler's", async () => {
    renderSection();
    await row("Claude Code");
    expect(within(section()).queryByText("Codex")).toBeNull();
  });
});

describe("Git for Windows (the user's decision, 2026-12-08)", () => {
  it("Claude Code's row says the user's sentence with Get Git for Windows and Check again", async () => {
    host.handlers.connectionStatus = () =>
      status({ claudeCode: { ...status().claudeCode, ...connected, gitBash: false } });
    const user = userEvent.setup();
    renderSection();
    const code = await row("Claude Code");
    expect(
      await within(code).findByText(
        "Connected, but briefings and session capture need Git for Windows.",
      ),
    ).toBeTruthy();
    const link = within(code).getByRole("link", { name: "Get Git for Windows" });
    expect(link.getAttribute("href")).toBe("https://git-scm.com/download/win");
    expect(link.getAttribute("target")).toBe("_blank");
    await user.click(within(code).getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(called("connectionStatus")).toHaveLength(2));
  });

  it("says it once, even when the run also warned about it", async () => {
    host.handlers.connectAll = () => run();
    const user = userEvent.setup();
    renderSection();
    await user.click(await primary("Connect to Claude"));
    host.handlers.connectionStatus = () =>
      status({ claudeCode: { ...status().claudeCode, ...connected, gitBash: false } });
    await emit(
      done([
        runClient("claude-code", {
          state: "connected",
          next: "new_session",
          warnings: ["git_bash_missing"],
        }),
        runClient("claude-desktop", { state: "connected" }),
      ]),
    );
    const code = await row("Claude Code");
    await waitFor(() =>
      expect(
        within(code).getAllByText(
          "Connected, but briefings and session capture need Git for Windows.",
        ),
      ).toHaveLength(1),
    );
  });
});

describe("no Claude app found (CF-39)", () => {
  it("Claude Code missing: one message with Locate claude.exe… and Check again", async () => {
    host.handlers.connectionStatus = () =>
      status({ claudeCode: { ...status().claudeCode, present: false, claudePath: null } });
    host.handlers.setClaudePath = () => {
      host.handlers.connectionStatus = () => status();
    };
    kepler.pickClaudeExe.mockResolvedValue(String.raw`D:\tools\claude.exe`);
    const user = userEvent.setup();
    renderSection();
    expect(within(await row("Claude Code")).getByText("Not found on this PC")).toBeTruthy();
    expect(within(section()).getAllByText(/can't find Claude Code/)).toHaveLength(1);
    await user.click(within(section()).getByRole("button", { name: "Locate claude.exe…" }));
    await waitFor(() =>
      expect(called("setClaudePath")[0]?.params).toEqual({ path: String.raw`D:\tools\claude.exe` }),
    );
    expect(await primary("Connect to Claude")).toBeTruthy();
    expect(within(section()).queryByText(/can't find Claude Code/)).toBeNull();
  });

  it("Claude Code's folder without its program: the same message and Locate, before any run (fix round 1)", async () => {
    // The chip's "Kepler can't find Claude Code" opens this section without a run: Locate must be here.
    host.handlers.connectionStatus = () =>
      status({ claudeCode: { ...status().claudeCode, state: "not_connected", claudePath: null } });
    renderSection();
    expect(within(await row("Claude Code")).getByText("Not connected")).toBeTruthy();
    expect(
      await within(section()).findByText(
        /^Kepler can't find Claude Code on this PC\. If it's installed/,
      ),
    ).toBeTruthy();
    expect(within(section()).getAllByText(/can't find Claude Code/)).toHaveLength(1);
    expect(within(section()).getByRole("button", { name: "Locate claude.exe…" })).toBeTruthy();
    expect(called("connectAll")).toHaveLength(0);
  });

  it("Claude Code unfound and Claude Desktop connected: Locate is the primary action, not Connect (B-M1)", async () => {
    host.handlers.connectionStatus = () =>
      status({
        claudeCode: { ...status().claudeCode, state: "not_connected", claudePath: null },
        claudeDesktop: { ...status().claudeDesktop, ...connected },
      });
    renderSection();
    const locate = await within(section()).findByRole("button", { name: "Locate claude.exe…" });
    expect(locate.className).toMatch(/primary/);
    expect(within(section()).queryByRole("button", { name: /to Claude/ })).toBeNull();
  });

  it("Claude Code unfound and Claude Desktop not connected: Connect covers Claude Desktop only (B-M1)", async () => {
    host.handlers.connectionStatus = () =>
      status({
        claudeCode: { ...status().claudeCode, state: "not_connected", claudePath: null },
        claudeDesktop: { ...status().claudeDesktop, state: "not_connected" },
      });
    const user = userEvent.setup();
    renderSection();
    await user.click(await primary("Connect to Claude"));
    await waitFor(() => expect(called("connectAll")).toHaveLength(1));
    expect(called("connectAll")[0]?.params).toEqual({ clients: ["claude-desktop"] });
  });

  it("neither app found: exactly one message, no Connect button", async () => {
    host.handlers.connectionStatus = () =>
      status({
        claudeCode: { ...status().claudeCode, present: false, claudePath: null },
        claudeDesktop: { ...status().claudeDesktop, present: false },
      });
    const user = userEvent.setup();
    renderSection();
    // One sentence, no second action in it: the buttons carry Locate and Check again.
    const message = await within(section()).findByText(
      "Kepler can't find Claude Code or Claude Desktop on this PC.",
    );
    expect(message).toBeTruthy();
    expect(within(section()).queryByText(/^Install Claude Code or Claude Desktop/)).toBeNull();
    expect(within(section()).getAllByText(/can't find/)).toHaveLength(1);
    expect(within(section()).queryByRole("button", { name: /to Claude/ })).toBeNull();
    await user.click(within(section()).getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(called("connectionStatus")).toHaveLength(2));
  });

  it("Claude Desktop installed but never started says to open it once, with Check again", async () => {
    host.handlers.connectionStatus = () =>
      status({ claudeDesktop: { ...status().claudeDesktop, needsFirstStart: true } });
    renderSection();
    const desktop = await row("Claude Desktop");
    expect(
      await within(desktop).findByText(
        "Open Claude Desktop once so it can set itself up, then check again.",
      ),
    ).toBeTruthy();
    expect(within(desktop).getByRole("button", { name: "Check again" })).toBeTruthy();
  });
});

describe("the section itself", () => {
  it("has its own heading in Settings, and none when bare (first run)", async () => {
    const first = renderSection();
    expect(await screen.findByRole("heading", { name: "Connections", level: 2 })).toBeTruthy();
    first.unmount();
    renderSection(true);
    await row("Claude Code");
    expect(screen.queryByRole("heading", { name: "Connections", level: 2 })).toBeNull();
    expect(screen.getByRole("region", { name: "Connections" })).toBeTruthy();
  });

  it("a result survives the section unmounting and mounting again", async () => {
    host.handlers.connectAll = () => run();
    const user = userEvent.setup();
    const first = renderSection();
    await user.click(await primary("Connect to Claude"));
    first.unmount();
    host.handlers.connectionStatus = allConnected;
    await emit(
      done([
        runClient("claude-code", { state: "connected", next: "new_session" }),
        runClient("claude-desktop", { state: "connected" }),
      ]),
    );
    renderSection();
    expect(
      await within(await row("Claude Code")).findByText("Claude Code is connected and answering."),
    ).toBeTruthy();
    expect(called("connectAll")).toHaveLength(1);
  });
});

describe("the Claude Desktop paragraph (CF-32)", () => {
  it("is optional and collapsed; Copy works without opening it, and Show the text opens it", async () => {
    host.handlers.desktopInstructions = () => "I keep my memory in Kepler.";
    const writeText = vi.fn(async () => {});
    const user = userEvent.setup();
    // user-event installs its own clipboard on setup; put the spy in after it.
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(
      <QueryClientProvider client={client}>
        <DesktopInstructionsSection />
      </QueryClientProvider>,
    );
    const region = await screen.findByRole("region", { name: "Claude Desktop instructions" });
    expect(region.textContent).toMatch(/already/);
    expect(region.textContent).not.toMatch(/\bmust\b|\bneeds? to\b/);
    const toggle = await within(region).findByRole("button", { name: "Show the text" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(within(region).queryByText("I keep my memory in Kepler.")).toBeNull();
    await waitFor(() =>
      expect(within(region).getByRole("button", { name: "Copy" }).hasAttribute("disabled")).toBe(
        false,
      ),
    );
    await user.click(within(region).getByRole("button", { name: "Copy" }));
    expect(writeText).toHaveBeenCalledWith("I keep my memory in Kepler.");
    expect(await within(region).findByText("Copied")).toBeTruthy();
    await user.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(within(region).getByText("I keep my memory in Kepler.")).toBeTruthy();
  });
});

/** Reads claudeStatus, as Settings → Summaries and first run do. */
function ClaudeStatusReader() {
  useClaudeStatus();
  return null;
}

describe("review round (task 2)", () => {
  it("reads claudeStatus again when the store's status changes, not on every run event", async () => {
    host.handlers.connectAll = () => run();
    host.handlers.connectRun = () => run();
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={client}>
        <ClaudeSection />
        <ClaudeStatusReader />
      </QueryClientProvider>,
    );
    await user.click(await primary("Connect to Claude"));
    await waitFor(() => expect(called("claudeStatus").length).toBeGreaterThan(0));
    const before = called("claudeStatus").length;
    for (const step of ["install_plugin", "verify", "write_config"] as const) {
      await emit(
        run({
          clients: [
            runClient("claude-code", { state: "working", step }),
            runClient("claude-desktop"),
          ],
        }),
      );
    }
    await act(async () => new Promise((r) => setTimeout(r, 50)));
    expect(called("claudeStatus").length).toBe(before);
  });

  it("a finished run's connected line never sits under a row the status says isn't connected", async () => {
    // Both connected by a run; then Claude Code is disconnected, then Claude Desktop.
    host.handlers.connectAll = () => run();
    const user = userEvent.setup();
    renderSection();
    await user.click(await primary("Connect to Claude"));
    host.handlers.connectionStatus = allConnected;
    await emit(
      done([
        runClient("claude-code", { state: "connected", next: "new_session" }),
        runClient("claude-desktop", { state: "connected" }),
      ]),
    );
    expect(
      await within(await row("Claude Code")).findByText("Claude Code is connected and answering."),
    ).toBeTruthy();
    host.handlers.planConnection = (p) => ({ ...PLAN, token: `out-${p.client}` });
    let codeOut = false;
    let desktopOut = false;
    host.handlers.connectionStatus = () =>
      status({
        claudeCode: { ...status().claudeCode, ...(codeOut ? {} : connected) },
        claudeDesktop: { ...status().claudeDesktop, ...(desktopOut ? {} : connected) },
      });
    host.handlers.applyConnection = (p) => {
      if (p.token === "out-claude-code") codeOut = true;
      else desktopOut = true;
      return { written: [], backups: [], backupFolders: [], manual: [] };
    };
    await user.click(within(section()).getByRole("button", { name: "Disconnect Claude Code" }));
    await within(await row("Claude Code")).findByText(/Claude Code is disconnected/);
    await user.click(
      await within(section()).findByRole("button", { name: "Disconnect Claude Desktop" }),
    );
    await within(await row("Claude Desktop")).findByText(/Claude Desktop is disconnected/);
    const code = await row("Claude Code");
    await waitFor(() => expect(within(code).getByText("Not connected")).toBeTruthy());
    expect(within(code).queryByText("Claude Code is connected and answering.")).toBeNull();
    expect(code.textContent).not.toMatch(/Start a new Claude Code session/);
  });

  it("shows the run's result at once, before the status read it starts has answered", async () => {
    host.handlers.connectAll = () => run();
    const user = userEvent.setup();
    renderSection();
    await user.click(await primary("Connect to Claude"));
    let answer: (s: ConnectionStatus) => void = () => {};
    host.handlers.connectionStatus = () => new Promise((resolve) => (answer = resolve));
    await emit(
      done([
        runClient("claude-code", { state: "connected", next: "new_session" }),
        runClient("claude-desktop", { state: "connected" }),
      ]),
    );
    expect(
      await within(await row("Claude Code")).findByText("Claude Code is connected and answering."),
    ).toBeTruthy();
    await act(async () => answer(allConnected()));
    expect(
      within(await row("Claude Code")).getByText("Claude Code is connected and answering."),
    ).toBeTruthy();
  });

  it("doesn't pull focus back after the person moved it away on purpose", async () => {
    host.handlers.connectionStatus = allConnected;
    host.handlers.connectAll = () => run({ clients: [runClient("codex", { state: "working" })] });
    renderSection();
    const button = await within(section()).findByRole("button", {
      name: "Disconnect Claude Code",
    });
    button.focus();
    expect(document.activeElement).toBe(button);
    button.blur(); // a click on empty space
    expect(document.activeElement).toBe(document.body);
    await emit(run({ id: 5, clients: [runClient("codex", { state: "working" })] }));
    await emit(run({ id: 5, clients: [runClient("codex", { state: "working", step: "verify" })] }));
    expect(document.activeElement).toBe(document.body);
  });
});

describe("Restart never takes focus on its own (fix round 1)", () => {
  it("a keyboard Disconnect while Restart is offered leaves focus on that client's line, and Enter restarts nothing", async () => {
    host.handlers.connectAll = () => run();
    host.handlers.restartClaudeDesktop = () => ({ restarted: true });
    const runningStatus = (codeConnected: boolean) => () =>
      status({
        claudeCode: { ...status().claudeCode, ...(codeConnected ? connected : {}) },
        claudeDesktop: { ...status().claudeDesktop, ...connected, running: true },
      });
    const user = userEvent.setup();
    renderSection();
    await user.click(await primary("Connect to Claude"));
    host.handlers.connectionStatus = runningStatus(true);
    await emit(
      done([
        runClient("claude-code", { state: "connected", next: "new_session" }),
        runClient("claude-desktop", { state: "connected", next: "restart_desktop" }),
      ]),
    );
    await within(await row("Claude Desktop")).findByRole("button", {
      name: "Restart Claude Desktop",
    });
    host.handlers.planConnection = () => ({ ...PLAN, token: "out" });
    host.handlers.applyConnection = () => {
      host.handlers.connectionStatus = runningStatus(false);
      return { written: [], backups: [], backupFolders: [], manual: [] };
    };
    const disconnect = within(section()).getByRole("button", { name: "Disconnect Claude Code" });
    disconnect.focus();
    await user.keyboard("{Enter}");
    const code = await row("Claude Code");
    const line = await within(code).findByText(/Claude Code is disconnected/);
    await waitFor(() =>
      expect(
        within(section()).queryByRole("button", { name: "Disconnect Claude Code" }),
      ).toBeNull(),
    );
    await waitFor(() => expect(document.activeElement).toBe(line));
    await user.keyboard("{Enter}");
    expect(called("restartClaudeDesktop")).toHaveLength(0);
  });

  it("a run started from the chip or Ctrl+K never puts focus on Restart when it ends (task 4)", async () => {
    host.handlers.connectAll = () => run();
    host.handlers.restartClaudeDesktop = () => ({ restarted: true });
    // Ctrl+K and the chip tap through the store, then open Settings → Claude: the section mounts
    // with the run already going and focus outside it (here, where the palette gave it back).
    const outside = document.createElement("button");
    outside.textContent = "Search everything";
    document.body.append(outside);
    outside.focus();
    // The tap needs the status read first (a tap before it starts nothing).
    const store = getConnectStore();
    store.start();
    await waitFor(() => expect(store.getSnapshot().status).not.toBeNull());
    connectAndShow(() => {});
    renderSection();
    await within(await row("Claude Code")).findByText("Installing Kepler's plugin…");
    host.handlers.connectionStatus = () =>
      status({
        claudeCode: { ...status().claudeCode, ...connected },
        claudeDesktop: { ...status().claudeDesktop, ...connected, running: true },
      });
    await emit(
      done([
        runClient("claude-code", { state: "connected", next: "new_session" }),
        runClient("claude-desktop", { state: "connected", next: "restart_desktop" }),
      ]),
    );
    const restart = await within(await row("Claude Desktop")).findByRole("button", {
      name: "Restart Claude Desktop",
    });
    await act(async () => {});
    expect(document.activeElement).not.toBe(restart);
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });
});

describe("a failed Codex tap (fix round 1)", () => {
  it("shows under Codex's row, and Try again retries Codex only", async () => {
    host.handlers.connectionStatus = () =>
      status({ codex: { ...CLIENT, present: true, state: "not_connected" } });
    host.handlers.connectAll = () => {
      throw new Error("Kepler's back end didn't answer. It may be restarting.");
    };
    const user = userEvent.setup();
    renderSection();
    const codex = await row("Codex");
    await user.click(within(codex).getByRole("button", { name: "Connect Codex" }));
    expect(
      // Worded for any app, Codex included (task 2 review).
      await within(codex).findByText("Something went wrong, so Kepler couldn't finish the change."),
    ).toBeTruthy();
    const retry = within(codex).getByRole("button", { name: "Try again" });
    await waitFor(() => expect(document.activeElement).toBe(retry));
    host.handlers.connectAll = () => run({ clients: [runClient("codex", { state: "working" })] });
    await user.click(retry);
    expect(called("connectAll").map((c) => c.params)).toEqual([
      { clients: ["codex"] },
      { clients: ["codex"] },
    ]);
  });
});

describe("the lead when everything is connected (fix round 1)", () => {
  it("doesn't promise briefings while Git for Windows is missing", async () => {
    host.handlers.connectionStatus = () =>
      status({
        claudeCode: { ...status().claudeCode, ...connected, gitBash: false },
        claudeDesktop: { ...status().claudeDesktop, ...connected },
      });
    renderSection();
    expect(
      await within(section()).findByText("Every Claude app on this PC shares your memory."),
    ).toBeTruthy();
    expect(within(section()).queryByText(/starts with a briefing/)).toBeNull();
  });

  it("names only Claude Desktop when it is the only Claude app on this PC", async () => {
    host.handlers.connectionStatus = () =>
      status({
        claudeCode: { ...status().claudeCode, present: false, claudePath: null },
        claudeDesktop: { ...status().claudeDesktop, ...connected },
      });
    renderSection();
    expect(
      await within(section()).findByText(
        "Claude Desktop shares your memory: its chats can read and save it.",
      ),
    ).toBeTruthy();
    expect(within(section()).queryByText(/Claude Code session/)).toBeNull();
  });
});

describe("busy buttons and the keyboard (fix round 1)", () => {
  it("Enter and Space on a button that waits start nothing", async () => {
    host.handlers.connectionStatus = () =>
      status({ claudeDesktop: { ...status().claudeDesktop, ...connected } });
    host.handlers.connectAll = () => run();
    host.handlers.planConnection = () => PLAN;
    const user = userEvent.setup();
    renderSection();
    await user.click(await primary());
    const waiting = await primary("Connecting…");
    expect(waiting.getAttribute("aria-disabled")).toBe("true");
    waiting.focus();
    await user.keyboard("{Enter}");
    await user.keyboard(" ");
    const disconnect = within(section()).getByRole("button", {
      name: "Disconnect Claude Desktop",
    });
    expect(disconnect.getAttribute("aria-disabled")).toBe("true");
    disconnect.focus();
    await user.keyboard("{Enter}");
    await user.keyboard(" ");
    expect(called("connectAll")).toHaveLength(1);
    expect(called("planConnection")).toHaveLength(0);
  });
});
