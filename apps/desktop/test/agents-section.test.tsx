// Settings → Connected agents on the connect store (area 1, part 2): no button until presence is
// known; one list with a row per agent on this PC (its mark, name, one line and one control);
// "Connect all N" through connectAll with the agents named, only when two or more can be connected;
// a step or a failure on the row it belongs to; the ⋯ menu (Check again, Restart, Disconnect); the
// agents that aren't here folded into one row; the success banner; "What does connecting change?"
// in plain sentences; Git for Windows; and where focus goes. The host is a fake: each method
// answers from `handlers`; run events are sent with `emit`.
import type {
  ConnectionPlan,
  ConnectionStatus,
  ConnectRun,
  ConnectRunClient,
  HostMethod,
} from "@kepler/backend/protocol";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
  connectActions,
  connectAndShow,
  getConnectStore,
  resetConnectStore,
} from "../src/renderer/src/data/connect";
import { createQueryClient, useClaudeStatus } from "../src/renderer/src/data/queries";
import { RpcError } from "../src/renderer/src/rpc";
import { AgentsSection } from "../src/renderer/src/sheets/settings/AgentsSection";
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
/** Both Claude apps connected and Claude Desktop open, as a restart needs. */
const desktopOpen = () =>
  status({
    claudeCode: { ...status().claudeCode, ...connected },
    claudeDesktop: { ...status().claudeDesktop, ...connected, running: true },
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
      <AgentsSection bare={bare} />
    </QueryClientProvider>,
  );
}

const section = () => screen.getByRole("region", { name: "Connected agents" });
/** One agent's row, by its id. */
const row = async (id: string) => {
  let found: HTMLElement | null = null;
  await waitFor(() => {
    found = section().querySelector<HTMLElement>(`[data-client="${id}"]`);
    expect(found).not.toBeNull();
  });
  return found as unknown as HTMLElement;
};
const CONNECT_BUTTON = /^Connect all \d|^Connect Claude$|^Connecting/;
const connectAll = (name: RegExp | string = CONNECT_BUTTON) =>
  within(section()).findByRole("button", { name });
const queryConnectAll = () => within(section()).queryByRole("button", { name: CONNECT_BUTTON });
/** The rows' ids, top to bottom (the Claude apps are nested in one Claude row, in order). */
const order = () =>
  Array.from(
    within(section()).getByRole("list", { name: "Agents" }).querySelectorAll("[data-client]"),
  ).map((li) => li.getAttribute("data-client"));
/** Opens an agent's ⋯ menu with the mouse. */
async function openMenu(user: ReturnType<typeof userEvent.setup>, name: string) {
  const more = within(section()).getByRole("button", { name: `More for ${name}` });
  await user.click(more);
  return { more, menu: await within(section()).findByRole("menu") };
}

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
    getTopicSettings: () => ({ agentsMayCreate: false }),
    setTopicSettings: (p) => p,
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
  it("shows no button until the status read answers, then Connect Claude", async () => {
    let answer: (s: ConnectionStatus) => void = () => {};
    host.handlers.connectionStatus = () => new Promise((resolve) => (answer = resolve));
    renderSection();
    expect(await within(section()).findByText("Checking your agents…")).toBeTruthy();
    expect(within(section()).queryByRole("button")).toBeNull();
    await act(async () => answer(status()));
    expect(await connectAll("Connect Claude")).toBeTruthy();
    expect(within(section()).queryByText("Checking your agents…")).toBeNull();
  });

  it("a status read that fails says so with Try again, which reads again", async () => {
    host.handlers.connectionStatus = () => {
      throw new Error("Memento's back end didn't answer. It may be restarting.");
    };
    const user = userEvent.setup();
    renderSection();
    expect(await within(section()).findByText("Memento couldn't check your agents.")).toBeTruthy();
    expect(queryConnectAll()).toBeNull();
    host.handlers.connectionStatus = () => status();
    await user.click(within(section()).getByRole("button", { name: "Try again" }));
    expect(await connectAll("Connect Claude")).toBeTruthy();
    expect(called("connectionStatus")).toHaveLength(2);
  });
});

describe("the head and the list", () => {
  it("counts the agents on this PC and how many are connected", async () => {
    host.handlers.connectionStatus = () =>
      status({ claudeDesktop: { ...status().claudeDesktop, ...connected } });
    renderSection();
    expect(await within(section()).findByText("1 on this PC, 1 connected")).toBeTruthy();
  });

  it("says only how many are here while none is connected", async () => {
    renderSection();
    expect(await within(section()).findByText("1 on this PC")).toBeTruthy();
  });

  it("offers Connect all N only when two or more can be connected, and counts them", async () => {
    // One to connect: its own row has the button, and there is no all.
    host.handlers.connectionStatus = () =>
      status({ claudeDesktop: { ...status().claudeDesktop, ...connected } });
    const first = renderSection();
    await row("claude-code");
    expect(queryConnectAll()).toBeNull();
    expect(
      within(await row("claude-code")).getByRole("button", { name: "Connect Claude Code" }),
    ).toBeTruthy();
    first.unmount();
    // Claude and Codex: Connect all 2 (the two Claude apps count once).
    resetConnectStore();
    host.handlers.connectionStatus = () => status({ codex: { ...CLIENT, present: true } });
    renderSection();
    expect(await connectAll("Connect all 2")).toBeTruthy();
  });

  it("everything connected: no Connect button, a Connected mark and a ⋯ menu on each row", async () => {
    host.handlers.connectionStatus = allConnected;
    renderSection();
    await row("claude-code");
    // The text diet: no sentence above the list says what being connected means.
    expect(within(section()).queryByText(/shares your memory/)).toBeNull();
    expect(queryConnectAll()).toBeNull();
    for (const id of ["claude-code", "claude-desktop"]) {
      const r = await row(id);
      expect(within(r).getByText("Connected")).toBeTruthy();
      expect(within(r).queryByRole("button", { name: /^Connect|^Reconnect/ })).toBeNull();
    }
    expect(within(section()).getByRole("button", { name: "More for Claude Code" })).toBeTruthy();
    expect(within(section()).getByRole("button", { name: "More for Claude Desktop" })).toBeTruthy();
  });

  it("is one bordered list of rows, not a grid of cards, and its marks are decorative", async () => {
    renderSection();
    await row("claude-code");
    const list = within(section()).getByRole("list", { name: "Agents" });
    expect(list.tagName).toBe("UL");
    for (const li of within(list).getAllByRole("listitem")) {
      const mark = li.querySelector("svg, img")?.closest('[aria-hidden="true"]');
      expect(mark).not.toBeNull();
    }
  });

  it("sorts what needs a look first, then to connect, then what is going on, then connected", async () => {
    host.handlers.connectionStatus = () =>
      status({
        claudeDesktop: { ...status().claudeDesktop, ...connected },
        codex: { ...CLIENT, present: true, state: "out_of_date" },
        agents: {
          zed: { ...CLIENT, present: true, ...connected },
          cursor: { ...CLIENT, present: true },
        },
      });
    renderSection();
    await row("claude-code");
    // Only the agents on this PC are rows; the rest are folded away.
    expect(order()).toEqual(["codex", "claude-code", "claude-desktop", "cursor", "zed"]);
  });

  it("a row that is going sorts after those to connect, and one that failed goes to the top", async () => {
    host.handlers.connectionStatus = () =>
      status({
        codex: { ...CLIENT, present: true },
        agents: { cursor: { ...CLIENT, present: true } },
      });
    host.handlers.connectAll = () =>
      run({ clients: [runClient("codex", { state: "working", step: "verify" })] });
    const user = userEvent.setup();
    renderSection();
    await row("cursor");
    expect(order()).toEqual(["claude-code", "claude-desktop", "codex", "cursor"]);
    await user.click(within(await row("codex")).getByRole("button", { name: "Connect Codex" }));
    await within(await row("codex")).findByText("Checking that Codex can reach Memento…");
    expect(order()).toEqual(["claude-code", "claude-desktop", "cursor", "codex"]);
    await emit(
      done([
        runClient("codex", {
          state: "failed",
          failure: { code: "verify_failed", action: "try_again" },
        }),
      ]),
    );
    await within(await row("codex")).findByRole("alert");
    expect(order()[0]).toBe("codex");
  });

  it("each agent not connected says what it gains in one line", async () => {
    host.handlers.connectionStatus = () =>
      status({
        codex: { ...CLIENT, present: true },
        agents: {
          cursor: { ...CLIENT, present: true },
          copilot: { ...CLIENT, present: true },
        },
      });
    renderSection();
    const lines: Record<string, string> = {
      "claude-code": "Briefed at each start. Sessions summarized.",
      "claude-desktop": "Searches and saves memories, sums up chats.",
      codex: "Briefed at each start. Sessions summarized.",
      cursor: "Searches and saves memories.",
      copilot: "Searches and saves memories in VS Code.",
    };
    // Keep the explanation available on hover even when a status message takes its place.
    for (const [id, line] of Object.entries(lines))
      expect(within(await row(id)).getByTitle(line)).toBeTruthy();
  });

  it("an agent that needs reconnecting says so with a ring and offers Reconnect", async () => {
    host.handlers.connectionStatus = () =>
      status({ claudeDesktop: { ...status().claudeDesktop, state: "out_of_date" } });
    renderSection();
    const desktop = await row("claude-desktop");
    expect(within(desktop).getByText("Needs reconnecting after an update.")).toBeTruthy();
    const reconnect = within(desktop).getByRole("button", { name: "Reconnect Claude Desktop" });
    expect(reconnect.textContent).toBe("Reconnect");
    // The state is a shape beside the words, not colour alone.
    expect(desktop.querySelector('[aria-hidden="true"]:empty')).not.toBeNull();
  });

  it("Connect all names every agent on this PC that isn't connected, a new agent too", async () => {
    host.handlers.connectionStatus = () =>
      status({
        codex: { ...CLIENT, present: true, state: "out_of_date" },
        agents: {
          cursor: { ...CLIENT, present: true },
          copilot: { ...CLIENT, present: true, ...connected },
          zed: { ...CLIENT, present: false },
        },
      });
    host.handlers.connectAll = () => run();
    const user = userEvent.setup();
    renderSection();
    await user.click(await connectAll("Connect all 3"));
    // In the list's order; Copilot is connected and Zed isn't on this PC, so neither is named.
    expect(called("connectAll")[0]?.params).toEqual({
      clients: ["claude-code", "claude-desktop", "codex", "cursor"],
    });
  });

  it("a row connects its own agent through connectAll([agent]), named by its visible verb", async () => {
    host.handlers.connectionStatus = () =>
      status({ codex: { ...CLIENT, present: true, state: "out_of_date" } });
    host.handlers.connectAll = () => run({ clients: [runClient("codex", { state: "working" })] });
    const user = userEvent.setup();
    renderSection();
    const codex = await row("codex");
    const button = within(codex).getByRole("button", { name: "Reconnect Codex" });
    await user.click(button);
    expect(called("connectAll")[0]?.params).toEqual({ clients: ["codex"] });
    // Its own row shows the progress, and nothing on it moves: no button to press while it works.
    const line = await within(codex).findByRole("status");
    expect(line.textContent).toBe("Reading Codex's settings…");
    expect(within(codex).queryByRole("button")).toBeNull();
    host.handlers.connectionStatus = () => status({ codex: { ...CLIENT, ...connected } });
    await emit(
      done([runClient("codex", { state: "connected", next: "new_session" })], {
        clients: [runClient("codex", { state: "connected", next: "new_session" })],
      }),
    );
    expect(await within(codex).findByText("Connected")).toBeTruthy();
    expect(within(codex).getByRole("button", { name: "More for Codex" })).toBeTruthy();
  });
});

describe("the agents that aren't on this PC", () => {
  it("fold into one row at the foot: their names, a chevron, and no row of their own", async () => {
    renderSection();
    await row("claude-code");
    expect(order()).toEqual(["claude-code", "claude-desktop"]);
    const fold = within(section()).getByRole("button", {
      name: "Codex, Cursor, GitHub Copilot, Gemini CLI, Antigravity and Zed aren't on this PC",
    });
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    expect(within(section()).queryByRole("link", { name: /^Get / })).toBeNull();
  });

  it("says only how many, beside their bare marks", async () => {
    renderSection();
    await row("claude-code");
    const fold = within(section()).getByRole("button", { name: /aren't on this PC$/ });
    expect(fold.textContent).toBe("6 not on this PC");
    expect(fold.getAttribute("title")).toMatch(/aren't on this PC$/);
  });

  it("opens to a row each: Not on this PC, and a Get <name> link to its page", async () => {
    const user = userEvent.setup();
    renderSection();
    await row("claude-code");
    const fold = within(section()).getByRole("button", { name: /aren't on this PC$/ });
    await user.click(fold);
    expect(fold.getAttribute("aria-expanded")).toBe("true");
    const codex = await row("codex");
    // The fold already said it: the row has no line of its own.
    expect(within(codex).queryByText("Not on this PC.")).toBeNull();
    const link = within(codex).getByRole("link", { name: /^Get Codex/ });
    expect(link.textContent).toBe("Get Codex");
    expect(link.getAttribute("href")).toBe("https://openai.com/codex/");
    expect(link.getAttribute("target")).toBe("_blank");
    // Nothing to connect there.
    expect(within(codex).queryByRole("button")).toBeNull();
    expect(order()).toHaveLength(8);
    await user.click(fold);
    expect(fold.getAttribute("aria-expanded")).toBe("false");
  });

  const others = {
    cursor: { ...CLIENT, present: true },
    copilot: { ...CLIENT, present: true },
    "gemini-cli": { ...CLIENT, present: true },
    antigravity: { ...CLIENT, present: true },
    zed: { ...CLIENT, present: true },
  };

  it("names a missing Claude app by its own name, and opens it inside the Claude row", async () => {
    const user = userEvent.setup();
    host.handlers.connectionStatus = () =>
      status({
        claudeDesktop: { ...CLIENT, present: false, needsFirstStart: false, running: false },
        codex: { ...CLIENT, present: true },
        agents: others,
      });
    renderSection();
    await row("claude-code");
    const fold = within(section()).getByRole("button", { name: "Claude Desktop isn't on this PC" });
    expect(fold.textContent).toBe("1 not on this PC");
    expect(section().querySelector('[data-client="claude-desktop"]')).toBeNull();
    await user.click(fold);
    const desktop = await row("claude-desktop");
    const group = section().querySelector('li[data-agent="claude"]');
    expect(group).not.toBeNull();
    expect(group?.contains(desktop)).toBe(true);
    expect(desktop.getAttribute("data-nested")).toBe("true");
    expect(within(desktop).getByRole("link", { name: /^Get Claude Desktop/ })).toBeTruthy();
    // One Claude row holds both apps; there is no top-level claude-desktop row.
    const topLevel = Array.from(
      within(section()).getByRole("list", { name: "Agents" }).children,
    ).filter((li) => li.getAttribute("data-client") === "claude-desktop");
    expect(topLevel).toHaveLength(0);
    expect(order().slice(0, 2)).toEqual(["claude-code", "claude-desktop"]);
  });

  it("counts both missing Claude apps as one Claude, with one mark", async () => {
    const user = userEvent.setup();
    host.handlers.connectionStatus = () =>
      status({
        claudeCode: { ...CLIENT, present: false, claudePath: null, viaShim: false, gitBash: null },
        claudeDesktop: { ...CLIENT, present: false, needsFirstStart: false, running: false },
        codex: { ...CLIENT, present: false },
        agents: others,
      });
    renderSection();
    const fold = await within(section()).findByRole("button", {
      name: "Claude and Codex aren't on this PC",
    });
    expect(fold.textContent).toBe("2 not on this PC");
    expect(fold.getAttribute("title")).not.toMatch(/Claude Code|Claude Desktop/);
    // One mark for Claude and one for Codex.
    expect(fold.firstElementChild?.children).toHaveLength(2);
    await user.click(fold);
    const group = section().querySelector('li[data-agent="claude"]') as HTMLElement;
    expect(group).not.toBeNull();
    expect(within(group).getByRole("link", { name: /^Get Claude Code/ })).toBeTruthy();
    expect(within(group).getByRole("link", { name: /^Get Claude Desktop/ })).toBeTruthy();
    expect(group.querySelectorAll("li[data-client]")).toHaveLength(2);
  });

  it("names one agent in the singular", async () => {
    host.handlers.connectionStatus = () =>
      status({
        codex: { ...CLIENT, present: true },
        agents: {
          cursor: { ...CLIENT, present: true },
          copilot: { ...CLIENT, present: true },
          "gemini-cli": { ...CLIENT, present: true },
          antigravity: { ...CLIENT, present: true },
        },
      });
    renderSection();
    await row("claude-code");
    expect(within(section()).getByRole("button", { name: "Zed isn't on this PC" })).toBeTruthy();
  });
});

describe("one tap (CF-3, CF-16, CF-27)", () => {
  it("calls connectAll once, stays focused and aria-disabled while it runs, and shows each row's step", async () => {
    host.handlers.connectAll = () => run();
    host.handlers.connectRun = () => run();
    const user = userEvent.setup();
    renderSection();
    const button = await connectAll("Connect Claude");
    await user.click(button);
    const working = await connectAll("Connecting…");
    expect(working).toBe(button);
    expect(working.getAttribute("aria-disabled")).toBe("true");
    expect((working as HTMLButtonElement).disabled).toBe(false);
    expect(document.activeElement).toBe(working);
    // One line per row, from its step, announced as progress.
    const code = await row("claude-code");
    expect(within(code).getByRole("status").textContent).toBe("Installing Memento's plugin…");
    expect(within(await row("claude-desktop")).getByRole("status").textContent).toBe(
      "Claude Desktop is next.",
    );
    // A second tap starts nothing.
    await user.click(working);
    expect(called("connectAll")).toHaveLength(1);
    // The agents are named: every one on this PC that isn't connected, never `{}`.
    expect(called("connectAll")[0]?.params).toEqual({ clients: ["claude-code", "claude-desktop"] });
    await emit(
      run({
        clients: [
          runClient("claude-code", { state: "connected", next: "new_session" }),
          runClient("claude-desktop", { state: "working", step: "verify" }),
        ],
      }),
    );
    expect(
      within(await row("claude-desktop")).getByText(
        "Checking that Claude Desktop can reach Memento…",
      ),
    ).toBeTruthy();
  });

  it("a row that is working or waiting keeps the room its button had", async () => {
    host.handlers.connectAll = () => run();
    const user = userEvent.setup();
    renderSection();
    const before = (await row("claude-desktop")).querySelectorAll("div").length;
    await user.click(await connectAll("Connect Claude"));
    const desktop = await row("claude-desktop");
    await within(desktop).findByRole("status");
    // Only its step line is new (a quiet row has no line): the right column is still there.
    expect(desktop.querySelectorAll("div").length).toBe(before + 1);
  });
});

describe("the success banner", () => {
  it("opens above the list when a run connected both, with the names, what to do next, and focus", async () => {
    host.handlers.connectAll = () => run();
    const user = userEvent.setup();
    renderSection();
    await user.click(await connectAll("Connect Claude"));
    host.handlers.connectionStatus = desktopOpen;
    await emit(
      done([
        runClient("claude-code", {
          state: "connected",
          next: "new_session",
          backupFolders: [String.raw`C:\Users\me\Kepler\backups\connect-20261209`],
        }),
        runClient("claude-desktop", { state: "connected", next: "restart_desktop" }),
      ]),
    );
    const title = await within(section()).findByText(
      "Claude Code and Claude Desktop are connected",
    );
    const text = title.closest("[data-banner-line]") as HTMLElement;
    expect(text.textContent).toContain("Start a new session in each one to use your memory.");
    expect(text.textContent).toContain("Restart Claude Desktop so it picks up the change.");
    // The banner is announced, and it comes before the list.
    expect(title.closest('[role="status"]')).not.toBeNull();
    const list = within(section()).getByRole("list", { name: "Agents" });
    expect(title.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The backup is a plain sentence, never a folder.
    expect(section().textContent).toContain("Memento backed up the files it changed.");
    expect(section().textContent).not.toMatch(/connect-20261209|backups/);
    // Everything is connected, so the button is gone; focus went to the banner, not to <body>.
    await waitFor(() => expect(queryConnectAll()).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(text));
    // Each row says Connected.
    expect(within(await row("claude-code")).getByText("Connected")).toBeTruthy();
    expect(within(await row("claude-desktop")).getByText("Connected")).toBeTruthy();
  });

  it("names one agent in the singular, with its own next step", async () => {
    host.handlers.connectionStatus = () =>
      status({ claudeDesktop: { ...status().claudeDesktop, ...connected } });
    host.handlers.connectAll = () =>
      run({ clients: [runClient("claude-code", { state: "working", step: "verify" })] });
    const user = userEvent.setup();
    renderSection();
    await user.click(
      within(await row("claude-code")).getByRole("button", { name: "Connect Claude Code" }),
    );
    host.handlers.connectionStatus = allConnected;
    await emit(done([runClient("claude-code", { state: "connected", next: "new_session" })]));
    const title = await within(section()).findByText("Claude Code is connected");
    expect(title.closest("[data-banner-line]")?.textContent).toContain(
      "Start a new Claude Code session: it opens with your briefing.",
    );
  });

  it("says Claude Desktop picks the change up when it starts, if it isn't open", async () => {
    host.handlers.connectionStatus = () =>
      status({ claudeCode: { ...status().claudeCode, ...connected } });
    host.handlers.connectAll = () =>
      run({ clients: [runClient("claude-desktop", { state: "working", step: "verify" })] });
    const user = userEvent.setup();
    renderSection();
    await user.click(
      within(await row("claude-desktop")).getByRole("button", { name: "Connect Claude Desktop" }),
    );
    host.handlers.connectionStatus = allConnected;
    await emit(
      done([runClient("claude-desktop", { state: "connected", next: "restart_desktop" })]),
    );
    const title = await within(section()).findByText("Claude Desktop is connected");
    expect(title.closest("[data-banner-line]")?.textContent).toContain(
      "Claude Desktop picks up the change the next time it starts.",
    );
  });

  it("stays until the next run, and goes with it", async () => {
    host.handlers.connectAll = () => run({ id: 1 });
    const user = userEvent.setup();
    renderSection();
    await user.click(await connectAll("Connect Claude"));
    host.handlers.connectionStatus = allConnected;
    await emit(
      done([
        runClient("claude-code", { state: "connected", next: "new_session" }),
        runClient("claude-desktop", { state: "connected" }),
      ]),
    );
    await within(section()).findByText("Claude Code and Claude Desktop are connected");
    // A new run starts (here from outside): the banner goes.
    await emit(run({ id: 2, clients: [runClient("codex", { state: "working" })] }));
    await waitFor(() =>
      expect(
        within(section()).queryByText(/Claude Code and Claude Desktop are connected/),
      ).toBeNull(),
    );
  });

  it("is not shown for a client the status says isn't connected", async () => {
    host.handlers.connectAll = () => run();
    const user = userEvent.setup();
    renderSection();
    await user.click(await connectAll("Connect Claude"));
    // The status disagrees (a later Disconnect would): only what it confirms counts.
    host.handlers.connectionStatus = () =>
      status({ claudeCode: { ...status().claudeCode, ...connected } });
    await emit(
      done([
        runClient("claude-code", { state: "connected", next: "new_session" }),
        runClient("claude-desktop", { state: "connected" }),
      ]),
    );
    expect(await within(section()).findByText("Claude Code is connected")).toBeTruthy();
    expect(within(section()).queryByText(/Claude Desktop is connected/)).toBeNull();
  });

  it("a run that ended while the section was away shows its banner once, and leaving dismisses it", async () => {
    host.handlers.connectAll = () => run();
    const user = userEvent.setup();
    const first = renderSection();
    await user.click(await connectAll("Connect Claude"));
    first.unmount();
    host.handlers.connectionStatus = allConnected;
    await emit(
      done([
        runClient("claude-code", { state: "connected", next: "new_session" }),
        runClient("claude-desktop", { state: "connected" }),
      ]),
    );
    const second = renderSection();
    expect(
      await within(section()).findByText("Claude Code and Claude Desktop are connected"),
    ).toBeTruthy();
    // Nothing is drawn as new when the section opens on a finished run.
    expect(section().querySelector("[data-draw]")).toBeNull();
    expect(called("connectAll")).toHaveLength(1);
    // Leaving with it showing is what dismisses it; the rows still say Connected.
    second.unmount();
    await act(async () => {});
    renderSection();
    expect(await within(await row("claude-code")).findByText("Connected")).toBeTruthy();
    expect(within(section()).queryByText(/are connected$/)).toBeNull();
  });

  it("a section React mounts again by itself doesn't dismiss the banner", async () => {
    host.handlers.connectAll = () => run();
    const user = userEvent.setup();
    const view = renderSection();
    await user.click(await connectAll("Connect Claude"));
    host.handlers.connectionStatus = allConnected;
    await emit(
      done([
        runClient("claude-code", { state: "connected", next: "new_session" }),
        runClient("claude-desktop", { state: "connected" }),
      ]),
    );
    await within(section()).findByText("Claude Code and Claude Desktop are connected");
    // Rendering again in place (as a parent does) leaves it showing.
    view.rerender(
      <QueryClientProvider client={client}>
        <AgentsSection bare={false} />
      </QueryClientProvider>,
    );
    await act(async () => {});
    expect(
      within(section()).getByText("Claude Code and Claude Desktop are connected"),
    ).toBeTruthy();
  });

  it("a check draws itself only on a row that just connected", async () => {
    host.handlers.connectAll = () => run();
    const user = userEvent.setup();
    renderSection();
    await user.click(await connectAll("Connect Claude"));
    host.handlers.connectionStatus = allConnected;
    await emit(
      done([
        runClient("claude-code", { state: "connected", next: "new_session" }),
        runClient("claude-desktop", { state: "connected" }),
      ]),
    );
    await within(section()).findByText("Claude Code and Claude Desktop are connected");
    await waitFor(() => expect(section().querySelectorAll("[data-draw]")).toHaveLength(2));
  });
});

describe("focus follows a row's own button", () => {
  it("after Connect on one row, focus stays in that row while it works, and doesn't jump to another button", async () => {
    host.handlers.connectionStatus = () =>
      status({
        codex: { ...CLIENT, present: true },
        agents: { cursor: { ...CLIENT, present: true } },
      });
    host.handlers.connectAll = () =>
      run({ clients: [runClient("cursor", { state: "working", step: "verify" })] });
    const user = userEvent.setup();
    renderSection();
    const cursor = await row("cursor");
    await user.click(within(cursor).getByRole("button", { name: "Connect Cursor" }));
    await within(cursor).findByText("Checking that Cursor can reach Memento…");
    await waitFor(() => expect(cursor.contains(document.activeElement)).toBe(true));
    expect(document.activeElement).not.toBe(document.body);
    // The run ends: focus stays with that row (its result), not on Connect all or another row.
    host.handlers.connectionStatus = () =>
      status({
        codex: { ...CLIENT, present: true },
        agents: { cursor: { ...CLIENT, present: true, ...connected } },
      });
    await emit(done([runClient("cursor", { state: "connected", next: "new_session" })]));
    await within(section()).findByText("Cursor is connected");
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    const active = document.activeElement as HTMLElement;
    expect(active.closest('[data-client="codex"]')).toBeNull();
    expect(active.closest("[data-primary]")).toBeNull();
  });
});

describe("a row that failed", () => {
  it("says one sentence in an alert and one button, never the raw text or a path, and focus goes to that button", async () => {
    host.handlers.connectAll = () => run();
    const user = userEvent.setup();
    renderSection();
    await user.click(await connectAll("Connect Claude"));
    const path = String.raw`C:\Users\me\AppData\Roaming\Claude\claude_desktop_config.json`;
    host.handlers.connectionStatus = () =>
      status({ claudeCode: { ...status().claudeCode, ...connected } });
    await emit(
      done([
        runClient("claude-code", { state: "connected", next: "new_session" }),
        runClient("claude-desktop", {
          state: "failed",
          failure: { code: "config_invalid", action: "open_file", path },
        }),
      ]),
    );
    const desktop = await row("claude-desktop");
    const alert = await within(desktop).findByRole("alert");
    // The short reason is drawn; the sentence is what a screen reader hears and the tooltip.
    expect(alert.textContent).toContain(
      "A settings file can't be read, so Memento changed nothing.",
    );
    expect(within(alert).getByText("Settings unreadable").getAttribute("title")).toBe(
      "A settings file can't be read, so Memento changed nothing.",
    );
    const open = within(desktop).getByRole("button", { name: "Open the file" });
    await waitFor(() => expect(document.activeElement).toBe(open));
    await user.click(open);
    expect(kepler.openConfigFile).toHaveBeenCalledWith(path);
    expect(section().textContent).not.toMatch(/config_invalid|position|JSON|claude_desktop_config/);
    expect(section().textContent).not.toContain("Users");
    // The one that connected still gets its banner.
    expect(await within(section()).findByText("Claude Code is connected")).toBeTruthy();
  });

  it("shows a failed agent as its mark with a red dot and a short reason, the sentence in a tooltip", async () => {
    host.handlers.connectAll = () => run();
    const user = userEvent.setup();
    renderSection();
    await user.click(await connectAll("Connect Claude"));
    await emit(
      done([
        runClient("claude-code", { state: "connected", next: "new_session" }),
        runClient("claude-desktop", {
          state: "failed",
          failure: { code: "config_locked", action: "try_again" },
        }),
      ]),
    );
    const desktop = await row("claude-desktop");
    // The red dot is on the Claude row's mark; the apps under it have no mark of their own.
    expect(desktop.querySelector("i")).toBeNull();
    const group = section().querySelector<HTMLElement>('[data-agent="claude"]');
    expect(group?.querySelector(":scope > div i")).not.toBeNull();
    expect(within(desktop).getByText("Settings locked").getAttribute("title")).toMatch(
      /in use or protected/,
    );
    // The row that didn't fail has no dot and no line.
    expect((await row("claude-code")).querySelector("i")).toBeNull();
  });

  it("Try again on a failed row taps again, for that agent only", async () => {
    host.handlers.connectAll = () => run();
    const user = userEvent.setup();
    renderSection();
    await user.click(await connectAll("Connect Claude"));
    await emit(
      done([
        runClient("claude-code", {
          state: "failed",
          failure: { code: "verify_timeout", action: "try_again" },
        }),
        runClient("claude-desktop", {
          state: "failed",
          failure: { code: "config_locked", action: "try_again" },
        }),
      ]),
    );
    const desktop = await row("claude-desktop");
    expect((await within(desktop).findByRole("alert")).textContent).toMatch(/in use or protected/);
    expect(within(await row("claude-code")).getByRole("alert").textContent).toContain(
      "Memento was added, but it didn't answer in time when checked.",
    );
    host.handlers.connectAll = () => run({ id: 2 });
    await user.click(within(desktop).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(called("connectAll")).toHaveLength(2));
    expect(called("connectAll").map((c) => c.params)).toEqual([
      { clients: ["claude-code", "claude-desktop"] },
      { clients: ["claude-desktop"] },
    ]);
  });

  it("Claude Code not found during the run offers Locate claude.exe…", async () => {
    host.handlers.connectAll = () => run();
    kepler.pickClaudeExe.mockResolvedValue(String.raw`D:\tools\claude.exe`);
    host.handlers.setClaudePath = () => undefined;
    const user = userEvent.setup();
    renderSection();
    await user.click(await connectAll("Connect Claude"));
    await emit(
      done([
        runClient("claude-code", {
          state: "failed",
          failure: { code: "claude_not_found", action: "locate_claude" },
        }),
        runClient("claude-desktop", { state: "skipped" }),
      ]),
    );
    const code = await row("claude-code");
    expect(
      await within(code).findByText("Memento can't find Claude Code on this PC."),
    ).toBeTruthy();
    const reads = called("connectionStatus").length;
    await user.click(within(code).getByRole("button", { name: "Locate claude.exe…" }));
    await waitFor(() =>
      expect(called("setClaudePath")[0]?.params).toEqual({ path: String.raw`D:\tools\claude.exe` }),
    );
    await waitFor(() => expect(called("connectionStatus").length).toBeGreaterThan(reads));
  });

  it("Claude Code too old links to its update page", async () => {
    host.handlers.connectAll = () => run();
    const user = userEvent.setup();
    renderSection();
    await user.click(await connectAll("Connect Claude"));
    await emit(
      done([
        runClient("claude-code", {
          state: "failed",
          failure: { code: "claude_too_old", action: "update_claude_code" },
        }),
        runClient("claude-desktop", { state: "connected" }),
      ]),
    );
    const link = await within(await row("claude-code")).findByRole("link", {
      name: "Update Claude Code",
    });
    expect(link.getAttribute("href")).toMatch(/^https:\/\//);
  });

  it("a tap that fails before any run says the code's sentence under the head, never the message", async () => {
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
    await user.click(await connectAll("Connect Claude"));
    expect(
      await within(section()).findByText(
        "This development copy of Memento can't connect your agents.",
      ),
    ).toBeTruthy();
    expect(section().textContent).not.toMatch(/kepler`|not allowed/);
    // The tap named two agents, so the sentence sits on no row.
    for (const li of within(section()).getAllByRole("listitem"))
      expect(within(li).queryByText(/development copy/)).toBeNull();
    // dev_build has nothing to do: no button beside it.
    expect(document.activeElement).not.toBe(document.body);
  });

  it("a failed one-agent tap shows on that agent's row, and Try again retries that agent only", async () => {
    host.handlers.connectionStatus = () =>
      status({ codex: { ...CLIENT, present: true, state: "not_connected" } });
    host.handlers.connectAll = () => {
      throw new Error("Memento's back end didn't answer. It may be restarting.");
    };
    const user = userEvent.setup();
    renderSection();
    const codex = await row("codex");
    await user.click(within(codex).getByRole("button", { name: "Connect Codex" }));
    expect(
      // Worded for any agent, Codex included (task 2 review).
      (await within(codex).findByRole("alert")).textContent,
    ).toContain("Something went wrong, so Memento couldn't finish the change.");
    const retry = within(codex).getByRole("button", { name: "Try again" });
    await waitFor(() => expect(document.activeElement).toBe(retry));
    host.handlers.connectAll = () => run({ clients: [runClient("codex", { state: "working" })] });
    await user.click(retry);
    expect(called("connectAll").map((c) => c.params)).toEqual([
      { clients: ["codex"] },
      { clients: ["codex"] },
    ]);
  });

  it("the run's warnings show under the row with their own button: settings_unreadable opens that file", async () => {
    host.handlers.connectAll = () => run();
    const settings = String.raw`C:\Users\me\.claude\settings.json`;
    const user = userEvent.setup();
    renderSection();
    await user.click(await connectAll("Connect Claude"));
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
    const code = await row("claude-code");
    expect(
      await within(code).findByText(
        "Connected, but Claude Code's own settings file can't be read, so Memento left it alone.",
      ),
    ).toBeTruthy();
    await user.click(within(code).getByRole("button", { name: "Open the file" }));
    expect(kepler.openConfigFile).toHaveBeenCalledWith(settings);
    expect(section().textContent).not.toContain("settings.json");
  });
});

describe("the ⋯ menu", () => {
  it("opens with Check again and Disconnect, moves with the arrow keys, and Esc gives focus back to the button", async () => {
    host.handlers.connectionStatus = allConnected;
    const user = userEvent.setup();
    renderSection();
    await row("claude-code");
    const { more, menu } = await openMenu(user, "Claude Code");
    expect(more.getAttribute("aria-expanded")).toBe("true");
    expect(more.getAttribute("aria-haspopup")).toBe("menu");
    const items = within(menu).getAllByRole("menuitem");
    expect(items.map((i) => i.textContent)).toEqual(["Check again", "Disconnect"]);
    // Claude Desktop alone has Restart, and only while it is open.
    await waitFor(() => expect(document.activeElement).toBe(items[0]));
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(items[1]);
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(items[0]);
    await user.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(items[1]);
    await user.keyboard("{Escape}");
    expect(document.activeElement).toBe(more);
    expect(more.getAttribute("aria-expanded")).toBe("false");
    await waitFor(() => expect(within(section()).queryByRole("menu")).toBeNull());
  });

  it("opens from the keyboard with the arrow key", async () => {
    host.handlers.connectionStatus = allConnected;
    const user = userEvent.setup();
    renderSection();
    await row("claude-code");
    within(section()).getByRole("button", { name: "More for Claude Code" }).focus();
    await user.keyboard("{ArrowDown}");
    expect(await within(section()).findByRole("menu")).toBeTruthy();
  });

  it("a press elsewhere closes it", async () => {
    host.handlers.connectionStatus = allConnected;
    const user = userEvent.setup();
    renderSection();
    await row("claude-code");
    await openMenu(user, "Claude Code");
    await user.click(document.body);
    await waitFor(() => expect(within(section()).queryByRole("menu")).toBeNull());
  });

  it("Check again reads the status again", async () => {
    host.handlers.connectionStatus = allConnected;
    const user = userEvent.setup();
    renderSection();
    await row("claude-code");
    const reads = called("connectionStatus").length;
    const { menu } = await openMenu(user, "Claude Code");
    await user.click(within(menu).getByRole("menuitem", { name: "Check again" }));
    await waitFor(() => expect(called("connectionStatus").length).toBeGreaterThan(reads));
  });

  it("Disconnect is per app, says what was done, and focus stays in the section when its button goes", async () => {
    host.handlers.connectionStatus = allConnected;
    host.handlers.planConnection = () => ({ ...PLAN, token: "out-1" });
    host.handlers.applyConnection = () => {
      host.handlers.connectionStatus = () =>
        status({ claudeCode: { ...status().claudeCode, ...connected } });
      return { written: [], backups: [], backupFolders: [], manual: [] };
    };
    const user = userEvent.setup();
    renderSection();
    await row("claude-desktop");
    const { menu } = await openMenu(user, "Claude Desktop");
    await user.click(within(menu).getByRole("menuitem", { name: "Disconnect" }));
    const desktop = await row("claude-desktop");
    const line = await within(desktop).findByText(
      "Claude Desktop is disconnected. Restart Claude Desktop so it lets go of Memento.",
    );
    expect(called("planConnection")[0]?.params).toEqual({
      client: "claude-desktop",
      action: "disconnect",
    });
    // It is an ordinary row again: Connect is back, the ⋯ menu is gone.
    await waitFor(() =>
      expect(within(desktop).queryByRole("button", { name: "More for Claude Desktop" })).toBeNull(),
    );
    expect(within(desktop).getByRole("button", { name: "Connect Claude Desktop" })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(line.closest("[data-result-line]")));
    expect(section().contains(document.activeElement)).toBe(true);
  });

  it("draws the Claude apps nested under one Claude row with its summary, each with its own control", async () => {
    host.handlers.connectionStatus = () =>
      status({
        claudeDesktop: { ...status().claudeDesktop, ...connected },
        codex: { ...CLIENT, present: true },
      });
    renderSection();
    const code = await row("claude-code");
    const desktop = await row("claude-desktop");
    // One Claude row, with no data-client of its own, holding both apps.
    const groups = section().querySelectorAll<HTMLElement>('[data-agent="claude"]');
    expect(groups).toHaveLength(1);
    const group = groups[0] as HTMLElement;
    expect(group.hasAttribute("data-client")).toBe(false);
    expect(within(group).getByText("Claude", { selector: "div" })).toBeTruthy();
    expect(group.querySelector("[data-claude-summary]")?.textContent).toBe(
      "Connected in Claude Desktop only",
    );
    const apps = within(group).getByRole("list", { name: "Claude apps" });
    expect(Array.from(apps.querySelectorAll("[data-client]"))).toEqual([code, desktop]);
    // The apps are nested rows with their own names and no mark; Codex stays a plain row.
    for (const app of [code, desktop]) {
      expect(app.hasAttribute("data-nested")).toBe(true);
      expect(app.firstElementChild?.querySelector("svg, img")).toBeNull();
    }
    expect(within(code).getByText("Claude Code")).toBeTruthy();
    expect(within(desktop).getByText("Claude Desktop")).toBeTruthy();
    const codex = await row("codex");
    expect(group.contains(codex)).toBe(false);
    expect(codex.hasAttribute("data-nested")).toBe(false);
    // Each app keeps its own control.
    expect(within(code).getByRole("button", { name: "Connect Claude Code" })).toBeTruthy();
    expect(within(desktop).getByRole("button", { name: "More for Claude Desktop" })).toBeTruthy();
    expect(within(desktop).queryByRole("button", { name: /^Connect/ })).toBeNull();
    // The head counts agents (Claude, Codex), not apps.
    expect(within(section()).getByText("2 on this PC, 1 connected")).toBeTruthy();
  });

  it("after Disconnect on Claude Desktop, focus is still inside the claude-desktop row", async () => {
    host.handlers.connectionStatus = allConnected;
    host.handlers.planConnection = () => ({ ...PLAN, token: "out-1" });
    host.handlers.applyConnection = () => {
      host.handlers.connectionStatus = () =>
        status({ claudeCode: { ...status().claudeCode, ...connected } });
      return { written: [], backups: [], backupFolders: [], manual: [] };
    };
    const user = userEvent.setup();
    renderSection();
    await row("claude-desktop");
    expect(section().querySelector("[data-claude-summary]")?.textContent).toBe(
      "Connected in both Claude apps",
    );
    const { more, menu } = await openMenu(user, "Claude Desktop");
    expect(more.closest("[data-client]")?.getAttribute("data-client")).toBe("claude-desktop");
    await user.click(within(menu).getByRole("menuitem", { name: "Disconnect" }));
    const desktop = await row("claude-desktop");
    await within(desktop).findByText(/Claude Desktop is disconnected/);
    await waitFor(() =>
      expect(within(desktop).getByRole("button", { name: /^Connect/ })).toBeTruthy(),
    );
    // Its ⋯ button went away, and focus landed on its own row's result, not on the body or on
    // Claude Code's row.
    await waitFor(() => expect(desktop.contains(document.activeElement)).toBe(true));
    expect((await row("claude-code")).contains(document.activeElement)).toBe(false);
    // The Claude row's summary follows the rows.
    expect(section().querySelector("[data-claude-summary]")?.textContent).toBe(
      "Connected in Claude Code only",
    );
  });

  it("never says disconnected while Claude Code still has the plugin; offers Locate claude.exe…", async () => {
    host.handlers.connectionStatus = allConnected;
    host.handlers.planConnection = () => ({
      ...PLAN,
      token: "out-1",
      manual: ["claude plugin uninstall"],
    });
    host.handlers.applyConnection = () => ({
      written: [],
      backups: [],
      backupFolders: [],
      manual: ["claude plugin uninstall kepler@kepler"],
    });
    const user = userEvent.setup();
    renderSection();
    await row("claude-code");
    const { menu } = await openMenu(user, "Claude Code");
    await user.click(within(menu).getByRole("menuitem", { name: "Disconnect" }));
    const code = await row("claude-code");
    expect(
      await within(code).findByText(
        "Memento can't find Claude Code, so its plugin is still turned on. Show Memento where Claude Code is to finish.",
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
    await row("claude-desktop");
    const { menu } = await openMenu(user, "Claude Desktop");
    await user.click(within(menu).getByRole("menuitem", { name: "Disconnect" }));
    const desktop = await row("claude-desktop");
    expect((await within(desktop).findByRole("alert")).textContent).toContain(
      "A settings file is in use or protected, so Memento changed nothing.",
    );
    expect(section().textContent).not.toMatch(/EPERM/);
    await user.click(within(desktop).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(called("planConnection")).toHaveLength(2));
    expect(called("planConnection")[1]?.params).toEqual({
      client: "claude-desktop",
      action: "disconnect",
    });
  });

  it("past its time limit says it is still going, keeps the menus off, and Check again frees them", async () => {
    host.handlers.connectionStatus = allConnected;
    host.handlers.planConnection = () => ({ ...PLAN, token: "out-1" });
    host.handlers.applyConnection = () => {
      throw new RpcError("Memento's back end hasn't answered yet.", "still_running");
    };
    const user = userEvent.setup();
    renderSection();
    await row("claude-code");
    const { menu } = await openMenu(user, "Claude Code");
    await user.click(within(menu).getByRole("menuitem", { name: "Disconnect" }));
    const code = await row("claude-code");
    expect(
      await within(code).findByText(
        "Memento is still taking itself out of Claude Code. Check again in a moment.",
      ),
    ).toBeTruthy();
    // Nothing else may start: Disconnect on the other row waits.
    await openMenu(user, "Claude Desktop");
    const other = within(section()).getByRole("menuitem", { name: "Disconnect" });
    expect(other.getAttribute("aria-disabled")).toBe("true");
    await user.click(other);
    expect(called("planConnection")).toHaveLength(1);
    await user.keyboard("{Escape}");
    await user.click(within(code).getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(within(code).queryByText(/still taking itself out/)).toBeNull());
  });

  it("Restart Claude Desktop isn't in its menu while Claude Desktop is closed, and Claude Code's never has it", async () => {
    host.handlers.connectionStatus = allConnected;
    const user = userEvent.setup();
    renderSection();
    await row("claude-desktop");
    const closed = await openMenu(user, "Claude Desktop");
    expect(
      within(closed.menu)
        .getAllByRole("menuitem")
        .map((i) => i.textContent),
    ).toEqual(["Check again", "Disconnect"]);
  });

  it("offers Restart Claude Desktop in its menu while it is open, and says how a failed restart ended", async () => {
    host.handlers.connectionStatus = desktopOpen;
    host.handlers.restartClaudeDesktop = () => ({ restarted: false, reason: "not_closed" });
    const user = userEvent.setup();
    renderSection();
    await row("claude-desktop");
    const { menu } = await openMenu(user, "Claude Desktop");
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((i) => i.textContent),
    ).toEqual(["Check again", "Restart Claude Desktop", "Disconnect"]);
    await user.click(within(menu).getByRole("menuitem", { name: "Restart Claude Desktop" }));
    await waitFor(() => expect(called("restartClaudeDesktop")).toHaveLength(1));
    const desktop = await row("claude-desktop");
    expect(
      await within(desktop).findByText("Claude Desktop didn't close, so restart it yourself."),
    ).toBeTruthy();
    expect(document.activeElement).not.toBe(document.body);
    // Claude Code's menu has no Restart.
    await openMenu(user, "Claude Code");
    expect(
      within(section()).queryAllByRole("menuitem", { name: "Restart Claude Desktop" }),
    ).toHaveLength(0);
  });

  it("a restart that worked says so, and one that finds Claude Desktop closed isn't a failure", async () => {
    host.handlers.connectionStatus = desktopOpen;
    host.handlers.restartClaudeDesktop = () => ({ restarted: true });
    const user = userEvent.setup();
    renderSection();
    await row("claude-desktop");
    const { menu } = await openMenu(user, "Claude Desktop");
    await user.click(within(menu).getByRole("menuitem", { name: "Restart Claude Desktop" }));
    expect(
      await within(await row("claude-desktop")).findByText(
        "Claude Desktop restarted and can use your memory.",
      ),
    ).toBeTruthy();
    host.handlers.restartClaudeDesktop = () => ({ restarted: false, reason: "not_running" });
    const again = await openMenu(user, "Claude Desktop");
    await user.click(within(again.menu).getByRole("menuitem", { name: "Restart Claude Desktop" }));
    const line = await within(await row("claude-desktop")).findByText(
      "Claude Desktop isn't running, so it picks up the change the next time it starts.",
    );
    expect(line.closest("[data-tone]")?.getAttribute("data-tone")).toBe("done");
  });

  it("a run that ends never puts focus on Restart: it is only in the menu", async () => {
    host.handlers.connectAll = () => run();
    host.handlers.restartClaudeDesktop = () => ({ restarted: true });
    // Ctrl+K and the chip tap through the store, then open Settings → Connected agents: the
    // section mounts with the run already going and focus outside it.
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
    await within(await row("claude-code")).findByText("Installing Memento's plugin…");
    host.handlers.connectionStatus = desktopOpen;
    await emit(
      done([
        runClient("claude-code", { state: "connected", next: "new_session" }),
        runClient("claude-desktop", { state: "connected", next: "restart_desktop" }),
      ]),
    );
    await within(section()).findByText("Claude Code and Claude Desktop are connected");
    await act(async () => {});
    expect(within(section()).queryByRole("button", { name: "Restart Claude Desktop" })).toBeNull();
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });
});

describe("What does connecting change?", () => {
  const popoverText = (dialog: HTMLElement) => dialog.textContent ?? "";

  it("is a link under the list that opens a dialog with plain sentences and moves focus into it", async () => {
    const user = userEvent.setup();
    renderSection();
    await row("claude-code");
    const trigger = within(section()).getByRole("button", { name: "What does connecting change?" });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    await user.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const dialog = await within(section()).findByRole("dialog", {
      name: "What connecting changes",
    });
    await waitFor(() => expect(document.activeElement).toBe(dialog));
    expect(within(dialog).getByRole("heading", { name: "What connecting changes" })).toBeTruthy();
    expect(
      within(dialog)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual([
      "Adds Memento to Claude Code's tools.",
      "Adds Memento to Claude Desktop's tools.",
      "Adds Memento's plugin to Claude Code, for its briefing.",
      "Keeps your other tools and settings as they are.",
      "Backs up every file before changing it.",
      "You can disconnect any app here in Settings.",
    ]);
    // Plain words: no code, no file, no path, no diff.
    expect(dialog.querySelector("pre, code")).toBeNull();
    expect(popoverText(dialog)).not.toMatch(/\\|\.json|\.toml|\/Users|\{|\}|\+ "/);
    // It asks the back end for nothing: it is words, not a plan.
    expect(called("planConnection")).toHaveLength(0);
  });

  it("leaves out the plugin when Claude Code isn't being connected, and lists no more than three agents", async () => {
    host.handlers.connectionStatus = () =>
      status({
        claudeCode: { ...status().claudeCode, ...connected },
        codex: { ...CLIENT, present: true },
        agents: {
          cursor: { ...CLIENT, present: true },
          copilot: { ...CLIENT, present: true },
          zed: { ...CLIENT, present: true },
        },
      });
    const user = userEvent.setup();
    renderSection();
    await row("claude-desktop");
    await user.click(
      within(section()).getByRole("button", { name: "What does connecting change?" }),
    );
    const dialog = await within(section()).findByRole("dialog");
    const lines = within(dialog)
      .getAllByRole("listitem")
      .map((li) => li.textContent);
    expect(lines[0]).toBe("Adds Memento to each app's tools.");
    expect(lines.some((l) => /plugin/.test(l ?? ""))).toBe(false);
    expect(lines).toHaveLength(4);
  });

  it("Esc closes it and returns focus to the link", async () => {
    const user = userEvent.setup();
    renderSection();
    await row("claude-code");
    const trigger = within(section()).getByRole("button", { name: "What does connecting change?" });
    await user.click(trigger);
    await within(section()).findByRole("dialog");
    await user.keyboard("{Escape}");
    expect(document.activeElement).toBe(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    await waitFor(() => expect(within(section()).queryByRole("dialog")).toBeNull());
  });

  it("a press outside closes it", async () => {
    const user = userEvent.setup();
    renderSection();
    await row("claude-code");
    await user.click(
      within(section()).getByRole("button", { name: "What does connecting change?" }),
    );
    await within(section()).findByRole("dialog");
    await user.click(document.body);
    await waitFor(() => expect(within(section()).queryByRole("dialog")).toBeNull());
  });

  it("a press on another control closes it and leaves focus there, even after the list redraws", async () => {
    const user = userEvent.setup();
    renderSection();
    const code = await row("claude-code");
    const trigger = within(section()).getByRole("button", { name: "What does connecting change?" });
    await user.click(trigger);
    await within(section()).findByRole("dialog");
    const connect = within(code).getByRole("button", { name: /^Connect Claude Code/ });
    // A mousedown elsewhere, without the click that would connect.
    await user.pointer({ keys: "[MouseLeft>]", target: connect });
    await waitFor(() => expect(within(section()).queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(connect);
    await user.pointer({ keys: "[/MouseLeft]", target: document.body });
  });

  it("moving focus out of the link and the dialog (Tab away) closes it", async () => {
    const user = userEvent.setup();
    renderSection();
    const code = await row("claude-code");
    const trigger = within(section()).getByRole("button", { name: "What does connecting change?" });
    await user.click(trigger);
    const dialog = await within(section()).findByRole("dialog");
    // Focus moving between the link and the dialog keeps it open.
    act(() => trigger.focus());
    expect(within(section()).queryByRole("dialog")).toBe(dialog);
    // Focus going to a control elsewhere closes it, and stays there.
    const connect = within(code).getByRole("button", { name: /^Connect Claude Code/ });
    act(() => connect.focus());
    await waitFor(() => expect(within(section()).queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(connect);
  });

  it("a press on plain space closes it without pulling focus back into the list", async () => {
    const user = userEvent.setup();
    renderSection();
    await row("claude-code");
    const trigger = within(section()).getByRole("button", { name: "What does connecting change?" });
    await user.click(trigger);
    await within(section()).findByRole("dialog");
    // Only the press (no focus moved by it), as a press on plain space or the page's text gives.
    fireEvent.mouseDown(document.body);
    await waitFor(() => expect(within(section()).queryByRole("dialog")).toBeNull());
    expect(document.activeElement).not.toBe(trigger);
    // The status is read again (the list redraws): focus isn't moved to a row's control.
    await act(() => connectActions().refreshStatus());
    await new Promise((r) => setTimeout(r, 50));
    const active = document.activeElement;
    expect(active === null || active === document.body).toBe(true);
  });

  it("is not offered when there is nothing left to connect", async () => {
    host.handlers.connectionStatus = allConnected;
    renderSection();
    await row("claude-code");
    expect(
      within(section()).queryByRole("button", { name: "What does connecting change?" }),
    ).toBeNull();
  });
});

describe("Git for Windows (the user's decision, 2026-12-08)", () => {
  it("Claude Code's row says the user's sentence with Get Git for Windows and Check again", async () => {
    host.handlers.connectionStatus = () =>
      status({ claudeCode: { ...status().claudeCode, ...connected, gitBash: false } });
    const user = userEvent.setup();
    renderSection();
    const code = await row("claude-code");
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
    await user.click(await connectAll("Connect Claude"));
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
    const code = await row("claude-code");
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
  it("Claude Code missing: it folds away, and one message has Locate claude.exe… and Check again", async () => {
    host.handlers.connectionStatus = () =>
      status({ claudeCode: { ...status().claudeCode, present: false, claudePath: null } });
    host.handlers.setClaudePath = () => {
      host.handlers.connectionStatus = () => status();
    };
    kepler.pickClaudeExe.mockResolvedValue(String.raw`D:\tools\claude.exe`);
    const user = userEvent.setup();
    renderSection();
    await row("claude-desktop");
    expect(order()).toEqual(["claude-desktop"]);
    await user.click(within(section()).getByRole("button", { name: /aren't on this PC$/ }));
    const code = await row("claude-code");
    expect(within(code).queryByText("Not on this PC.")).toBeNull();
    expect(within(code).getByRole("link", { name: /^Get Claude Code/ })).toBeTruthy();
    // Not on this PC at all: the row links to its site, and Locate is in the message.
    expect(within(code).queryByRole("button")).toBeNull();
    expect(within(section()).getAllByText(/can't find Claude Code/)).toHaveLength(1);
    await user.click(within(section()).getByRole("button", { name: "Locate claude.exe…" }));
    await waitFor(() =>
      expect(called("setClaudePath")[0]?.params).toEqual({ path: String.raw`D:\tools\claude.exe` }),
    );
    expect(await connectAll("Connect Claude")).toBeTruthy();
    expect(within(section()).queryByText(/can't find Claude Code/)).toBeNull();
  });

  it("Claude Code's folder without its program: its row says so and has Locate, before any run", async () => {
    // The chip's "Kepler can't find Claude Code" opens this section without a run: Locate must be here.
    host.handlers.connectionStatus = () =>
      status({ claudeCode: { ...status().claudeCode, state: "not_connected", claudePath: null } });
    renderSection();
    const code = await row("claude-code");
    // Said once, in its row, in plain words.
    expect(within(code).getByText("Claude Code's program wasn't found.")).toBeTruthy();
    expect(
      within(section()).getAllByText(/program wasn't found|can't find Claude Code/),
    ).toHaveLength(1);
    const locate = within(code).getByRole("button", { name: "Locate claude.exe…" });
    expect(locate).toBeTruthy();
    expect(within(code).queryByRole("button", { name: /^Connect Claude Code/ })).toBeNull();
    expect(called("connectAll")).toHaveLength(0);
  });

  it("in first run its row says so but leaves Locate to the summaries line below", async () => {
    host.handlers.connectionStatus = () =>
      status({ claudeCode: { ...status().claudeCode, state: "not_connected", claudePath: null } });
    renderSection(true);
    const code = await row("claude-code");
    expect(within(code).getByText("Claude Code's program wasn't found.")).toBeTruthy();
    expect(within(code).queryByRole("button")).toBeNull();
  });

  it("Claude Code unfound and Claude Desktop connected: Locate is on Claude Code's row, and there is nothing to Connect all (B-M1)", async () => {
    host.handlers.connectionStatus = () =>
      status({
        claudeCode: { ...status().claudeCode, state: "not_connected", claudePath: null },
        claudeDesktop: { ...status().claudeDesktop, ...connected },
      });
    renderSection();
    const locate = await within(section()).findByRole("button", { name: "Locate claude.exe…" });
    expect((await row("claude-code")).contains(locate)).toBe(true);
    expect(queryConnectAll()).toBeNull();
  });

  it("Claude Code unfound and Claude Desktop not connected: nothing to connect all, Desktop has its own button (B-M1)", async () => {
    host.handlers.connectionStatus = () =>
      status({
        claudeCode: { ...status().claudeCode, state: "not_connected", claudePath: null },
        claudeDesktop: { ...status().claudeDesktop, state: "not_connected" },
      });
    host.handlers.connectAll = () => run();
    const user = userEvent.setup();
    renderSection();
    expect(queryConnectAll()).toBeNull();
    await user.click(
      within(await row("claude-desktop")).getByRole("button", { name: "Connect Claude Desktop" }),
    );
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
      "Memento can't find Claude Code or Claude Desktop on this PC.",
    );
    expect(message).toBeTruthy();
    expect(within(section()).getAllByText(/can't find/)).toHaveLength(1);
    expect(queryConnectAll()).toBeNull();
    await user.click(within(section()).getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(called("connectionStatus")).toHaveLength(2));
  });

  it("Claude Desktop installed but never started says to open it once, with Check again", async () => {
    host.handlers.connectionStatus = () =>
      status({ claudeDesktop: { ...status().claudeDesktop, needsFirstStart: true } });
    renderSection();
    const desktop = await row("claude-desktop");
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
    expect(await screen.findByRole("heading", { name: "Connected agents", level: 2 })).toBeTruthy();
    first.unmount();
    renderSection(true);
    await row("claude-code");
    expect(screen.queryByRole("heading", { name: "Connected agents", level: 2 })).toBeNull();
    expect(screen.getByRole("region", { name: "Connected agents" })).toBeTruthy();
  });
});

describe("the Claude Desktop paragraph (CF-32)", () => {
  it("is optional and collapsed; Copy works without opening it, and Show the text opens it", async () => {
    host.handlers.desktopInstructions = () => "I keep my memory in Memento.";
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
    expect(region.textContent).toMatch(/Paste into Claude Desktop/);
    expect(region.textContent).not.toMatch(/\bmust\b|\bneeds? to\b/);
    const toggle = await within(region).findByRole("button", { name: "Show the text" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(within(region).queryByText("I keep my memory in Memento.")).toBeNull();
    await waitFor(() =>
      expect(within(region).getByRole("button", { name: "Copy" }).hasAttribute("disabled")).toBe(
        false,
      ),
    );
    await user.click(within(region).getByRole("button", { name: "Copy" }));
    expect(writeText).toHaveBeenCalledWith("I keep my memory in Memento.");
    expect(await within(region).findByText("Copied")).toBeTruthy();
    await user.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(within(region).getByText("I keep my memory in Memento.")).toBeTruthy();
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
        <AgentsSection />
        <ClaudeStatusReader />
      </QueryClientProvider>,
    );
    await user.click(await connectAll("Connect Claude"));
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

  it("a finished run's banner never claims a row the status says isn't connected", async () => {
    // Both connected by a run; then Claude Code is disconnected, then Claude Desktop.
    host.handlers.connectAll = () => run();
    const user = userEvent.setup();
    renderSection();
    await user.click(await connectAll("Connect Claude"));
    host.handlers.connectionStatus = allConnected;
    await emit(
      done([
        runClient("claude-code", { state: "connected", next: "new_session" }),
        runClient("claude-desktop", { state: "connected" }),
      ]),
    );
    expect(
      await within(section()).findByText("Claude Code and Claude Desktop are connected"),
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
    const code = await openMenu(user, "Claude Code");
    await user.click(within(code.menu).getByRole("menuitem", { name: "Disconnect" }));
    await within(await row("claude-code")).findByText(/Claude Code is disconnected/);
    // Only Claude Desktop is still claimed.
    await within(section()).findByText("Claude Desktop is connected");
    expect(
      within(section()).queryByText(/Claude Code and Claude Desktop are connected/),
    ).toBeNull();
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
    const desktop = await openMenu(user, "Claude Desktop");
    await user.click(within(desktop.menu).getByRole("menuitem", { name: "Disconnect" }));
    await within(await row("claude-desktop")).findByText(/Claude Desktop is disconnected/);
    await waitFor(() =>
      expect(within(section()).queryByText(/Claude Desktop is connected/)).toBeNull(),
    );
    expect(within(await row("claude-code")).getByTitle(/Briefed at each start/)).toBeTruthy();
  });

  it("shows the run's result at once, before the status read it starts has answered", async () => {
    host.handlers.connectAll = () => run();
    const user = userEvent.setup();
    renderSection();
    await user.click(await connectAll("Connect Claude"));
    let answer: (s: ConnectionStatus) => void = () => {};
    host.handlers.connectionStatus = () => new Promise((resolve) => (answer = resolve));
    await emit(
      done([
        runClient("claude-code", { state: "connected", next: "new_session" }),
        runClient("claude-desktop", { state: "connected" }),
      ]),
    );
    expect(
      await within(section()).findByText("Claude Code and Claude Desktop are connected"),
    ).toBeTruthy();
    // The rows already say Connected, not Connect, while the status is read.
    expect(within(await row("claude-code")).getByText("Connected")).toBeTruthy();
    await act(async () => answer(allConnected()));
    expect(within(await row("claude-code")).getByText("Connected")).toBeTruthy();
    expect(
      within(section()).getByText("Claude Code and Claude Desktop are connected"),
    ).toBeTruthy();
  });

  it("doesn't pull focus back after the person moved it away on purpose", async () => {
    host.handlers.connectionStatus = allConnected;
    host.handlers.connectAll = () => run({ clients: [runClient("codex", { state: "working" })] });
    renderSection();
    await row("claude-code");
    const button = within(section()).getByRole("button", { name: "More for Claude Code" });
    button.focus();
    expect(document.activeElement).toBe(button);
    button.blur(); // a click on empty space
    expect(document.activeElement).toBe(document.body);
    await emit(run({ id: 5, clients: [runClient("codex", { state: "working" })] }));
    await emit(run({ id: 5, clients: [runClient("codex", { state: "working", step: "verify" })] }));
    expect(document.activeElement).toBe(document.body);
  });
});

describe("no lead above the list, whatever is connected (text diet)", () => {
  it("doesn't promise briefings while Git for Windows is missing", async () => {
    host.handlers.connectionStatus = () =>
      status({
        claudeCode: { ...status().claudeCode, ...connected, gitBash: false },
        claudeDesktop: { ...status().claudeDesktop, ...connected },
      });
    renderSection();
    await row("claude-code");
    expect(within(section()).queryByText(/shares your memory/)).toBeNull();
    expect(within(section()).queryByText(/starts with a briefing/)).toBeNull();
  });

  it("drops the Claude Code session promise when Claude Code isn't on this PC", async () => {
    host.handlers.connectionStatus = () =>
      status({
        claudeCode: { ...status().claudeCode, present: false, claudePath: null },
        claudeDesktop: { ...status().claudeDesktop, ...connected },
      });
    renderSection();
    await row("claude-desktop");
    expect(within(section()).queryByText(/shares your memory/)).toBeNull();
    expect(within(section()).queryByText(/Claude Code session/)).toBeNull();
  });
});

describe("busy buttons and the keyboard (fix round 1)", () => {
  it("Enter and Space on a button that waits start nothing", async () => {
    host.handlers.connectionStatus = () =>
      status({
        claudeDesktop: { ...status().claudeDesktop, ...connected },
        codex: { ...CLIENT, present: true },
        agents: { cursor: { ...CLIENT, present: true } },
      });
    host.handlers.connectAll = () =>
      run({
        clients: [
          runClient("claude-code", { state: "working", step: "verify" }),
          runClient("codex"),
        ],
      });
    host.handlers.planConnection = () => PLAN;
    const user = userEvent.setup();
    renderSection();
    await user.click(await connectAll("Connect all 3"));
    const waiting = await connectAll("Connecting…");
    expect(waiting.getAttribute("aria-disabled")).toBe("true");
    waiting.focus();
    await user.keyboard("{Enter}");
    await user.keyboard(" ");
    // A row's own Connect waits too.
    const cursor = within(await row("cursor")).getByRole("button", { name: "Connect Cursor" });
    expect(cursor.getAttribute("aria-disabled")).toBe("true");
    await user.click(cursor);
    const { menu } = await openMenu(user, "Claude Desktop");
    const disconnect = within(menu).getByRole("menuitem", { name: "Disconnect" });
    expect(disconnect.getAttribute("aria-disabled")).toBe("true");
    disconnect.focus();
    await user.keyboard("{Enter}");
    await user.keyboard(" ");
    expect(called("connectAll")).toHaveLength(1);
    expect(called("planConnection")).toHaveLength(0);
  });
});

describe("letting agents name topics (topic governance)", () => {
  it("is off by default, and the checkbox writes the setting through the app", async () => {
    const user = userEvent.setup();
    renderSection();
    const box = await within(section()).findByRole("checkbox", {
      name: "Let agents manage topics",
    });
    expect((box as HTMLInputElement).checked).toBe(false);
    host.handlers.getTopicSettings = () => ({ agentsMayCreate: true });
    await user.click(box);
    await waitFor(() =>
      expect(called("setTopicSettings").map((c) => c.params)).toEqual([{ agentsMayCreate: true }]),
    );
    await waitFor(() => expect((box as HTMLInputElement).checked).toBe(true));
  });

  it("isn't in first-run setup", async () => {
    renderSection(true);
    await within(screen.getByRole("region")).findByText("1 on this PC");
    expect(screen.queryByRole("checkbox", { name: "Let agents manage topics" })).toBeNull();
  });
});
