import type { ClaudeStatus, HostMethod, ImportStatus, JobStatus } from "@kepler/backend/protocol";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// First-run setup in four steps (area 1, part 2, task 3): Connect with the welcome line and the
// Claude Code summaries line, Search by meaning, Import only when it applies, and Done built from
// the real status. Back on every step after the first; Esc does nothing; the end is the space.

const host = vi.hoisted(() => ({
  calls: [] as { method: string; params: Record<string, unknown> }[],
  handlers: {} as Record<string, (params: Record<string, unknown>) => unknown>,
  runListener: null as ((run: unknown) => void) | null,
}));

vi.mock("../src/renderer/src/host", () => ({
  rpc: {
    call: async (method: string, params: Record<string, unknown>) => {
      host.calls.push({ method, params });
      return host.handlers[method]?.(params) ?? null;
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

import { resetConnectStore } from "../src/renderer/src/data/connect";
import { createQueryClient } from "../src/renderer/src/data/queries";
import { FirstRunGate } from "../src/renderer/src/first-run/FirstRun";
import { ClaudeSection } from "../src/renderer/src/sheets/settings/ClaudeSection";
import { Shell } from "../src/renderer/src/shell/Shell";
import { AppStateProvider } from "../src/renderer/src/state/AppStateProvider";
import { type AppState, initialState, useAppState } from "../src/renderer/src/state/app-state";

const STATUS: JobStatus = {
  waiting: 0,
  running: 0,
  failed: 0,
  waitingForClaude: 0,
  paused: false,
  claudeCode: "not_connected",
  claudeDesktop: "not_connected",
  codex: "not_connected",
};

const FRESH_IMPORT: ImportStatus = {
  lastSweepAt: null,
  sessionsImported: 0,
  sessionsSummarized: 0,
  backlog: 0,
  autoSummarizeSince: null,
};

const CLAUDE: ClaudeStatus = {
  found: true,
  signedIn: true,
  cmdShim: false,
  path: null,
  chosen: false,
  desktopFound: true,
  codexFound: false,
  desktopNeedsFirstStart: false,
  viaShim: false,
};

let status: JobStatus;
let claude: ClaudeStatus;
let imported: ImportStatus;
let model: "ok" | "missing" | "corrupt";

/** What the host answers; a test overrides single handlers after. */
function serve() {
  status = { ...STATUS };
  claude = { ...CLAUDE };
  imported = { ...FRESH_IMPORT };
  model = "missing";
  host.handlers = {
    modelStatus: () => model,
    downloadModel: () => {
      model = "ok";
      return model;
    },
    modelDownloadProgress: () => ({ running: false, loaded: 0, total: 0 }),
    jobStatus: () => status,
    claudeStatus: () => claude,
    importStatus: () => imported,
    getSummaryModel: () => ({ model: "haiku", choices: ["haiku", "sonnet"] }),
    desktopInstructions: () => "I keep my memory in Kepler.",
    connectionStatus: () => {
      const client = (present: boolean, state: JobStatus["claudeCode"]) => ({
        present,
        state,
        verified: null,
        matches: null,
      });
      return {
        claudeCode: {
          ...client(claude.found, status.claudeCode),
          // Found means Kepler knows its program; unfound Claude Code is "locate", never Connect.
          claudePath: claude.found ? "C:/claude.exe" : null,
          viaShim: false,
          gitBash: true,
        },
        claudeDesktop: {
          ...client(claude.desktopFound, status.claudeDesktop),
          needsFirstStart: false,
          running: false,
        },
        codex: client(claude.codexFound, status.codex),
        run: null,
      };
    },
    connectRun: () => null,
    repairConnections: () => null,
    connectAll: () => connectRun("running"),
    scanNow: () => {
      imported = { ...imported, sessionsImported: 214, backlog: 38 };
      return { copied: 214, waiting: 0 };
    },
    importBacklog: () => {
      imported = { ...imported, autoSummarizeSince: "2026-12-09T10:00:00.000Z" };
      return 38;
    },
    countAll: () => ({ memories: 0, sessions: 0, projects: 0 }),
    listMemoryRows: () => [],
  };
}

const called = (method: HostMethod) => host.calls.filter((c) => c.method === method);

/** A connect run for Claude Code and Claude Desktop, as the host sends it. */
function connectRun(state: "running" | "done", clients: Record<string, unknown>[] = []) {
  const base = {
    state: "waiting",
    step: null,
    failure: null,
    next: null,
    warnings: [],
    unchanged: false,
    backupFolders: [],
    settingsPath: null,
  };
  return {
    id: 1,
    kind: "connect",
    state,
    startedAt: "2026-12-09T10:00:00.000Z",
    finishedAt: state === "done" ? "2026-12-09T10:01:00.000Z" : null,
    clients: [
      { ...base, client: "claude-code", ...clients[0] },
      { ...base, client: "claude-desktop", ...clients[1] },
    ],
  };
}

const DATA_DIR = String.raw`C:\Users\me\Kepler`;

const kepler = {
  getFirstRunDone: vi.fn<() => Promise<boolean>>(),
  setFirstRunDone: vi.fn<() => Promise<void>>(),
  getGraphicsQuality: vi.fn(),
  appInfo: vi.fn(),
  pickClaudeExe: vi.fn(),
};

function Probe() {
  const [state] = useAppState();
  return <output data-testid="state">{JSON.stringify(state)}</output>;
}
const appState = (): AppState => JSON.parse(screen.getByTestId("state").textContent ?? "{}");

let client: QueryClient;

/** The app with setup over it; `webgl` false: the List is the base layer (no space drawn here). */
function renderApp(webgl = false) {
  return render(
    <QueryClientProvider client={client}>
      <AppStateProvider initial={initialState(webgl, true)}>
        <FirstRunGate />
        <Shell />
        <Probe />
      </AppStateProvider>
    </QueryClientProvider>,
  );
}

const dialog = () => screen.findByRole("dialog");
const setup = async () => within(await dialog());
const title = async () =>
  (await setup()).getByRole("heading", { level: 1 }).textContent ?? "(no h1)";

type User = ReturnType<typeof userEvent.setup>;

/** Goes on from the current step with its own Skip, Next or Not now. */
async function goOn(user: User) {
  const step = await setup();
  await user.click(
    await step.findByRole("button", { name: /^(Skip|Next|Not now)$/ }, { timeout: 2000 }),
  );
}

/** Walks from the Connect step through the steps named, leaving each with Skip, Next or Not now. */
async function goTo(user: User, through: string[]) {
  for (const name of through) {
    await (await setup()).findByRole("heading", { name, level: 1 });
    await goOn(user);
  }
}

beforeEach(() => {
  host.calls = [];
  client = createQueryClient();
  serve();
  for (const fn of Object.values(kepler)) fn.mockReset();
  kepler.getFirstRunDone.mockResolvedValue(false);
  kepler.setFirstRunDone.mockResolvedValue();
  kepler.getGraphicsQuality.mockResolvedValue("auto");
  kepler.appInfo.mockResolvedValue({ version: "0.1.0", dataDir: DATA_DIR, logsDir: DATA_DIR });
  kepler.pickClaudeExe.mockResolvedValue(null);
  Object.assign(window, { kepler });
});
afterEach(() => {
  cleanup();
  resetConnectStore();
});

describe("first-run setup", () => {
  it("opens on Connect to Claude with the welcome line, and not when setup was done", async () => {
    renderApp();
    const step = await setup();
    expect(await title()).toBe("Connect to Claude");
    expect(
      step.getByText(
        "Kepler gives your Claude apps one shared memory. Everything stays on this PC.",
      ),
    ).toBeTruthy();
    expect(step.getByRole("region", { name: "Connections" })).toBeTruthy();
    cleanup();

    kepler.getFirstRunDone.mockResolvedValue(true);
    renderApp();
    await waitFor(() => expect(kepler.getFirstRunDone).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not open when it can't tell whether it was done", async () => {
    kepler.getFirstRunDone.mockRejectedValue(new Error("no ipc"));
    renderApp();
    await waitFor(() => expect(kepler.getFirstRunDone).toHaveBeenCalled());
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("the dialog has exactly one h1, its title, and it takes focus on each step", async () => {
    const user = userEvent.setup();
    renderApp();
    const step = await setup();
    const h1s = step.getAllByRole("heading", { level: 1 });
    expect(h1s.map((h) => h.textContent)).toEqual(["Connect to Claude"]);
    // The window under it (the List's own h1 here) is inert and hidden: one h1 on the whole screen.
    expect(screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent)).toEqual([
      "Connect to Claude",
    ]);
    expect(screen.getByRole("dialog").getAttribute("aria-labelledby")).toBe(h1s[0]?.id);
    await waitFor(() => expect(document.activeElement).toBe(h1s[0]));
    await goOn(user);
    const search = await step.findByRole("heading", { name: "Search by meaning", level: 1 });
    await waitFor(() => expect(document.activeElement).toBe(search));
    expect(step.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  });

  it("goes through four steps in order, with Back on every step after the first (CF-11)", async () => {
    const user = userEvent.setup();
    renderApp();
    const step = await setup();
    await waitFor(() => expect(step.getByText("Step 1 of 4")).toBeTruthy());
    expect(step.queryByRole("button", { name: "Back" })).toBeNull();
    const seen = [await title()];
    for (let i = 0; i < 3; i++) {
      await goOn(user);
      await waitFor(async () => expect(await title()).not.toBe(seen.at(-1)));
      seen.push(await title());
      expect(step.getByText(`Step ${i + 2} of 4`)).toBeTruthy();
      expect(step.getByRole("button", { name: "Back" })).toBeTruthy();
    }
    expect(seen).toEqual([
      "Connect to Claude",
      "Search by meaning",
      "Import your Claude Code history",
      "You're set up",
    ]);
    for (const back of [
      "Import your Claude Code history",
      "Search by meaning",
      "Connect to Claude",
    ]) {
      await user.click(step.getByRole("button", { name: "Back" }));
      expect(await step.findByRole("heading", { name: back, level: 1 })).toBeTruthy();
    }
  });

  it("Esc does nothing on any step (CF-10)", async () => {
    const user = userEvent.setup();
    renderApp();
    for (const name of [
      "Connect to Claude",
      "Search by meaning",
      "Import your Claude Code history",
      "You're set up",
    ]) {
      await (await setup()).findByRole("heading", { name, level: 1 });
      await user.keyboard("{Escape}{Escape}");
      expect(await title()).toBe(name);
      if (name !== "You're set up") await goOn(user);
    }
    expect(kepler.setFirstRunDone).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("Skip setup records it, and ends on the List at All memories with focus on the top bar's search (no WebGL)", async () => {
    const user = userEvent.setup();
    renderApp(false);
    await user.click(await screen.findByRole("button", { name: "Skip setup" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(kepler.setFirstRunDone).toHaveBeenCalledTimes(1);
    expect(appState()).toMatchObject({ firstRun: null, sheet: "list", sheetTarget: "all" });
    expect(screen.getByRole("main", { name: "Memories" })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /Search everything/ }));
  });

  it("Done records it and ends on the space, with focus on the top bar's search (CF-34, UI-28)", async () => {
    const user = userEvent.setup();
    imported = { ...FRESH_IMPORT, autoSummarizeSince: "2026-12-01T00:00:00.000Z" };
    renderApp(true);
    await goTo(user, ["Connect to Claude", "Search by meaning"]);
    await (await setup()).findByRole("heading", { name: "You're set up", level: 1 });
    expect(screen.queryByRole("button", { name: "Skip setup" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(kepler.setFirstRunDone).toHaveBeenCalledTimes(1);
    expect(appState().sheet).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /Search everything/ }));
  });

  it("keeps the palette and the other sheets shut while it shows", async () => {
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("dialog");
    await user.keyboard("{Control>}k{/Control}");
    await user.keyboard("{Control>},{/Control}");
    await user.keyboard("{Control>}n{/Control}");
    const state = appState();
    expect(state.paletteOpen).toBe(false);
    expect(state.sheet).toBe("list");
    expect(state.editing).toBe("none");
    expect(screen.queryByRole("dialog", { name: /Search/ })).toBeNull();
    // What is behind can't take focus: the dock and the List are inert.
    const dock = screen.getByRole("navigation", { hidden: true });
    expect(dock.closest("[inert]")).not.toBeNull();
  });
});

describe("when setup can't be recorded (CF-23)", () => {
  it("names the file plainly, never the raw error, and offers Try again and Close", async () => {
    const user = userEvent.setup();
    kepler.setFirstRunDone.mockRejectedValue(
      new Error("EPERM: operation not permitted, rename 'config.json.1.tmp' -> 'config.json'"),
    );
    renderApp();
    await user.click(await screen.findByRole("button", { name: "Skip setup" }));
    const step = await setup();
    const alert = await step.findByRole("alert");
    expect(alert.textContent).toMatch(/config\.json/);
    expect(alert.textContent).not.toMatch(/EPERM|rename|tmp/);
    expect(await step.findByText(`${DATA_DIR}\\config.json`)).toBeTruthy();
    const again = step.getByRole("button", { name: "Try again" });
    expect(step.getByRole("button", { name: "Close" })).toBeTruthy();
    // The button that was pressed went away: focus goes to Try again, never <body>.
    await waitFor(() => expect(document.activeElement).toBe(again));

    kepler.setFirstRunDone.mockResolvedValue();
    await user.click(again);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(kepler.setFirstRunDone).toHaveBeenCalledTimes(2);
  });

  it("Close shuts it for now without recording", async () => {
    const user = userEvent.setup();
    kepler.setFirstRunDone.mockRejectedValue(new Error("config.json isn't a valid settings file."));
    renderApp();
    await user.click(await screen.findByRole("button", { name: "Skip setup" }));
    await user.click(await screen.findByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(appState()).toMatchObject({ firstRun: null, sheet: "list" });
    expect(kepler.setFirstRunDone).toHaveBeenCalledTimes(1);
  });

  it("Close puts focus on the top bar's search, never <body> (CF-45)", async () => {
    const user = userEvent.setup();
    kepler.setFirstRunDone.mockRejectedValue(new Error("EPERM"));
    renderApp();
    await user.click(await screen.findByRole("button", { name: "Skip setup" }));
    await user.click(await screen.findByRole("button", { name: "Close" }));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: /Search everything/ }),
      ),
    );
  });
});

describe("Esc while something on the Connect step is going (CF-10, CF-45)", () => {
  it("leaves setup and the run alone: the result shows when the run ends", async () => {
    const user = userEvent.setup();
    renderApp();
    const step = await setup();
    await user.click(await step.findByRole("button", { name: "Connect to Claude" }));
    await user.keyboard("{Escape}{Escape}");
    expect(await title()).toBe("Connect to Claude");
    status = { ...status, claudeCode: "connected", claudeDesktop: "connected" };
    await act(async () =>
      host.runListener?.(
        connectRun("done", [
          { state: "connected", next: "new_session" },
          { state: "connected", next: null },
        ]),
      ),
    );
    expect(await step.findByText("Claude Code is connected and answering.")).toBeTruthy();
    expect(called("connectAll")).toHaveLength(1);
    expect(kepler.setFirstRunDone).not.toHaveBeenCalled();
  });
});

describe("the Connect to Claude step", () => {
  it("reuses the Settings section: one click connects every Claude app found", async () => {
    const user = userEvent.setup();
    renderApp();
    const step = await setup();
    await user.click(await step.findByRole("button", { name: "Connect to Claude" }));
    expect(called("connectAll").map((c) => c.params)).toEqual([{}]);
    status = { ...status, claudeCode: "connected", claudeDesktop: "connected" };
    await act(async () =>
      host.runListener?.(
        connectRun("done", [
          { state: "connected", next: "new_session" },
          { state: "connected", next: "restart_desktop" },
        ]),
      ),
    );
    expect(await step.findByText("Claude Code is connected and answering.")).toBeTruthy();
    expect(step.getByText("Claude Desktop is connected and answering.")).toBeTruthy();
    // Focus stayed in the step: never <body> after Connect finishes.
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
  });

  it("a run's result is still there after going on and coming Back (CF-16)", async () => {
    const user = userEvent.setup();
    renderApp();
    const step = await setup();
    await user.click(await step.findByRole("button", { name: "Connect to Claude" }));
    await goOn(user);
    await step.findByRole("heading", { name: "Search by meaning", level: 1 });
    status = { ...status, claudeCode: "connected", claudeDesktop: "connected" };
    await act(async () =>
      host.runListener?.(
        connectRun("done", [{ state: "connected" }, { state: "connected", next: null }]),
      ),
    );
    await user.click(step.getByRole("button", { name: "Back" }));
    expect(await step.findByText("Claude Code is connected and answering.")).toBeTruthy();
  });

  it("offers Next once every Claude app found is connected, and Skip until then", async () => {
    claude = { ...claude, desktopFound: false };
    const user = userEvent.setup();
    renderApp();
    const step = await setup();
    expect(await step.findByRole("button", { name: "Skip" })).toBeTruthy();
    expect(step.queryByRole("button", { name: "Next" })).toBeNull();
    status = { ...status, claudeCode: "connected" };
    await user.click(await step.findByRole("button", { name: "Connect to Claude" }));
    await act(async () =>
      host.runListener?.(connectRun("done", [{ state: "connected" }, { state: "skipped" }])),
    );
    expect(await step.findByRole("button", { name: "Next" })).toBeTruthy();
  });

  it("once Claude Desktop is connected, carries its preferences paragraph with Copy", async () => {
    const user = userEvent.setup();
    const copy = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: copy },
      configurable: true,
    });
    status = { ...status, claudeDesktop: "connected" };
    renderApp();
    const step = await setup();
    expect(await step.findByRole("button", { name: "Show the text" })).toBeTruthy();
    await waitFor(() =>
      expect(step.getByRole("button", { name: "Copy" }).hasAttribute("disabled")).toBe(false),
    );
    await user.click(step.getByRole("button", { name: "Copy" }));
    expect(copy).toHaveBeenCalledWith("I keep my memory in Kepler.");
  });

  it("ClaudeSection keeps its own heading in Settings", async () => {
    render(
      <QueryClientProvider client={client}>
        <ClaudeSection />
      </QueryClientProvider>,
    );
    expect(await screen.findByRole("heading", { name: "Connections", level: 2 })).toBeTruthy();
  });
});

describe("the Claude Code summaries line on the Connect step", () => {
  const summaries = async () => {
    const step = await setup();
    return step.findByTestId("summaries-line");
  };

  it("says Claude Code is ready", async () => {
    renderApp();
    const line = await summaries();
    await waitFor(() =>
      expect(line.textContent).toBe("Claude Code is ready to write your session summaries."),
    );
    expect(within(line).queryByRole("button")).toBeNull();
  });

  it("not signed in: says so, with Check again, and never a command (CF-13)", async () => {
    claude = { ...claude, signedIn: false };
    const user = userEvent.setup();
    renderApp();
    const line = await summaries();
    await waitFor(() => expect(line.textContent).toMatch(/isn't signed in/));
    expect(line.textContent).not.toMatch(/terminal|run claude|config\.json/);
    const before = called("claudeStatus").length;
    claude = { ...claude, signedIn: true };
    const check = within(line).getByRole("button", { name: "Check again" });
    check.focus();
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(line.textContent).toBe("Claude Code is ready to write your session summaries."),
    );
    expect(called("claudeStatus").length).toBeGreaterThan(before);
    // Check again went away with the answer: focus is on the line, never <body> (fix round 1).
    await waitFor(() => expect(document.activeElement).toBe(within(line).getByRole("status")));
  });

  it("can't tell: says so, with Check again", async () => {
    claude = { ...claude, signedIn: null };
    renderApp();
    const line = await summaries();
    await waitFor(() => expect(line.textContent).toMatch(/couldn't tell/));
    expect(within(line).getByRole("button", { name: "Check again" })).toBeTruthy();
  });

  it("Claude Code's folder is here but its program isn't found: says so, with Locate (CF-14)", async () => {
    claude = { ...claude, found: false, signedIn: null };
    // The back end counts Claude Code as on this PC when its folder exists, even with no `claude`.
    const base = host.handlers.connectionStatus as () => {
      claudeCode: Record<string, unknown>;
    };
    host.handlers.connectionStatus = () => {
      const s = base();
      return { ...s, claudeCode: { ...s.claudeCode, present: true } };
    };
    kepler.pickClaudeExe.mockResolvedValue(String.raw`D:\tools\claude.exe`);
    host.handlers.setClaudePath = () => {
      claude = { ...claude, found: true, signedIn: true };
      return undefined;
    };
    const user = userEvent.setup();
    renderApp();
    const line = await summaries();
    await waitFor(() => expect(line.textContent).toMatch(/can't find Claude Code's program/));
    const step = await setup();
    // One Locate in the step: the line's.
    expect(step.getAllByRole("button", { name: "Locate claude.exe…" })).toHaveLength(1);
    await user.click(within(line).getByRole("button", { name: "Locate claude.exe…" }));
    expect(called("setClaudePath").map((c) => c.params)).toEqual([
      { path: String.raw`D:\tools\claude.exe` },
    ]);
    await waitFor(() =>
      expect(line.textContent).toBe("Claude Code is ready to write your session summaries."),
    );
    // Locate went away once Claude Code was found: focus is on the line, never <body>.
    await waitFor(() => expect(document.activeElement).toBe(within(line).getByRole("status")));
  });

  it("after a run that couldn't find Claude Code, Locate is offered once, by its row", async () => {
    claude = { ...claude, found: false, signedIn: null };
    const base = host.handlers.connectionStatus as () => {
      claudeCode: Record<string, unknown>;
    };
    host.handlers.connectionStatus = () => {
      const s = base();
      return { ...s, claudeCode: { ...s.claudeCode, present: true } };
    };
    const user = userEvent.setup();
    renderApp();
    await summaries();
    const step = await setup();
    await user.click(await step.findByRole("button", { name: "Connect to Claude" }));
    await act(async () =>
      host.runListener?.(
        connectRun("done", [
          { state: "failed", failure: { code: "claude_not_found", action: "locate_claude" } },
          { state: "skipped" },
        ]),
      ),
    );
    await step.findByText("Kepler can't find Claude Code on this PC.");
    await waitFor(() =>
      expect(step.getAllByRole("button", { name: "Locate claude.exe…" })).toHaveLength(1),
    );
    expect(step.queryByTestId("summaries-line")).toBeNull();
  });
  it("Claude Code not found: no summaries line, and Locate is offered once, by the section (CF-14, CF-36)", async () => {
    claude = { ...claude, found: false, signedIn: null };
    renderApp();
    const step = await setup();
    expect(await step.findByRole("button", { name: "Locate claude.exe…" })).toBeTruthy();
    expect(step.getAllByRole("button", { name: "Locate claude.exe…" })).toHaveLength(1);
    expect(step.queryByTestId("summaries-line")).toBeNull();
  });
});

describe("the Search by meaning step", () => {
  it("downloads the model on request, then offers Next", async () => {
    const user = userEvent.setup();
    renderApp();
    await goTo(user, ["Connect to Claude"]);
    const step = await setup();
    expect(await step.findByText(/isn't downloaded/)).toBeTruthy();
    expect(step.getByRole("button", { name: "Skip" })).toBeTruthy();
    await user.click(step.getByRole("button", { name: "Download model" }));
    expect(called("downloadModel")).toHaveLength(1);
    expect(await step.findByText("The model is downloaded.")).toBeTruthy();
    expect(await step.findByRole("button", { name: "Next" })).toBeTruthy();
  });

  it("offers Next at once when the model is already there", async () => {
    model = "ok";
    const user = userEvent.setup();
    renderApp();
    await goTo(user, ["Connect to Claude"]);
    const step = await setup();
    expect(await step.findByRole("button", { name: "Next" })).toBeTruthy();
    expect(step.queryByRole("button", { name: "Download model" })).toBeNull();
  });
});

describe("the Import step", () => {
  it("is left out when the import already ran (auto_summarize_since is set)", async () => {
    imported = { ...FRESH_IMPORT, autoSummarizeSince: "2026-12-01T00:00:00.000Z", backlog: 5 };
    const user = userEvent.setup();
    renderApp();
    await waitFor(async () => expect((await setup()).getByText("Step 1 of 3")).toBeTruthy());
    await goTo(user, ["Connect to Claude", "Search by meaning"]);
    expect(await (await setup()).findByRole("heading", { name: "You're set up" })).toBeTruthy();
    expect(called("scanNow")).toHaveLength(0);
  });

  it("is left out when Claude Code isn't on this PC (CF-36)", async () => {
    claude = { ...claude, found: false, signedIn: null };
    const user = userEvent.setup();
    renderApp();
    await waitFor(async () => expect((await setup()).getByText("Step 1 of 3")).toBeTruthy());
    await goTo(user, ["Connect to Claude", "Search by meaning"]);
    expect(await (await setup()).findByRole("heading", { name: "You're set up" })).toBeTruthy();
    expect(called("scanNow")).toHaveLength(0);
  });

  it("comes in when Claude Code is found on the Connect step", async () => {
    claude = { ...claude, found: false, signedIn: null };
    const user = userEvent.setup();
    renderApp();
    const step = await setup();
    await waitFor(() => expect(step.getByText("Step 1 of 3")).toBeTruthy());
    claude = { ...claude, found: true, signedIn: true };
    await user.click(step.getByRole("button", { name: "Check again" }));
    await waitFor(() => expect(step.getByText("Step 1 of 4")).toBeTruthy());
    await goTo(user, ["Connect to Claude", "Search by meaning"]);
    expect(
      await step.findByRole("heading", { name: "Import your Claude Code history", level: 1 }),
    ).toBeTruthy();
  });

  it("is kept for this run even when Summarize sets auto_summarize_since", async () => {
    const user = userEvent.setup();
    renderApp();
    await goTo(user, ["Connect to Claude", "Search by meaning"]);
    const step = await setup();
    await step.findByRole("heading", { name: "Import your Claude Code history" });
    imported = { ...imported, autoSummarizeSince: "2026-12-04T10:00:00.000Z" };
    await act(() => client.invalidateQueries({ queryKey: ["importStatus"] }));
    expect(step.getByRole("heading", { name: "Import your Claude Code history" })).toBeTruthy();
  });

  it("copies the transcripts first, then asks with the real counts; Summarize queues the backlog", async () => {
    const user = userEvent.setup();
    renderApp();
    await goTo(user, ["Connect to Claude", "Search by meaning"]);
    const step = await setup();
    expect(
      await step.findByText(
        "Found 214 sessions. Summarize the 38 from the last 30 days, one at a time in the background?",
      ),
    ).toBeTruthy();
    expect(step.getByText(/either way/)).toBeTruthy();
    expect(called("importBacklog")).toHaveLength(0);
    await user.click(step.getByRole("button", { name: "Summarize" }));
    await step.findByRole("heading", { name: "You're set up" });
    expect(called("scanNow")).toHaveLength(1);
    expect(called("importBacklog")).toHaveLength(1);
  });

  it("Esc while Summarize is going changes nothing, and the step goes on when it ends (CF-10, CF-45)", async () => {
    let finish: (n: number) => void = () => {};
    host.handlers.importBacklog = () => new Promise((resolve) => (finish = resolve));
    const user = userEvent.setup();
    renderApp();
    await goTo(user, ["Connect to Claude", "Search by meaning"]);
    const step = await setup();
    await user.click(await step.findByRole("button", { name: "Summarize" }));
    await user.keyboard("{Escape}{Escape}");
    expect(await title()).toBe("Import your Claude Code history");
    expect(called("importBacklog")).toHaveLength(1);
    await act(async () => finish(38));
    await step.findByRole("heading", { name: "You're set up" });
    expect(kepler.setFirstRunDone).not.toHaveBeenCalled();
  });

  it("counts one session in the singular (CF-33)", async () => {
    host.handlers.scanNow = () => {
      imported = { ...imported, sessionsImported: 1, backlog: 1 };
      return { copied: 1, waiting: 0 };
    };
    const user = userEvent.setup();
    renderApp();
    await goTo(user, ["Connect to Claude", "Search by meaning"]);
    expect(
      await (await setup()).findByText("Found 1 session. Summarize it in the background?"),
    ).toBeTruthy();
  });

  it("a refetch never flips the counts back to Counting (CF-33)", async () => {
    const user = userEvent.setup();
    renderApp();
    await goTo(user, ["Connect to Claude", "Search by meaning"]);
    const step = await setup();
    await step.findByText(/^Found 214 sessions/);
    host.handlers.importStatus = () => new Promise(() => {});
    void client.invalidateQueries({ queryKey: ["importStatus"] });
    await new Promise((r) => setTimeout(r, 20));
    expect(step.queryByText(/Counting/)).toBeNull();
    expect(step.getByText(/^Found 214 sessions/)).toBeTruthy();
  });

  it("a focused Skip keeps focus when the counts arrive and it becomes Not now (fix round 1)", async () => {
    let finishScan = () => {};
    host.handlers.scanNow = () =>
      new Promise((resolve) => {
        finishScan = () => {
          imported = { ...imported, sessionsImported: 214, backlog: 38 };
          resolve({ copied: 214, waiting: 0 });
        };
      });
    const user = userEvent.setup();
    renderApp();
    await goTo(user, ["Connect to Claude", "Search by meaning"]);
    const step = await setup();
    await step.findByText("Counting your Claude Code sessions…");
    const skip = step.getByRole("button", { name: "Skip" });
    skip.focus();
    await act(async () => finishScan());
    await step.findByText(/^Found 214 sessions/);
    const notNow = step.getByRole("button", { name: "Not now" });
    expect(document.activeElement).toBe(notNow);
  });
  it("counts that can't be read say so, with Try again, never Counting for good (B-M5)", async () => {
    const user = userEvent.setup();
    renderApp();
    await goTo(user, ["Connect to Claude"]);
    // From here on the counts can't be read, and nothing is cached.
    const good = host.handlers.importStatus;
    host.handlers.importStatus = () => {
      throw new Error("Kepler's back end didn't answer. It may be restarting.");
    };
    client.removeQueries({ queryKey: ["importStatus"] });
    await goTo(user, ["Search by meaning"]);
    const step = await setup();
    expect(await step.findByText(/couldn't count your Claude Code sessions/)).toBeTruthy();
    expect(step.queryByText(/Counting/)).toBeNull();
    // The step's own button still goes on.
    expect(step.getByRole("button", { name: "Next" })).toBeTruthy();
    host.handlers.importStatus = good as (typeof host.handlers)["importStatus"];
    await user.click(step.getByRole("button", { name: "Try again" }));
    const counts = await step.findByText(/^Found 214 sessions/);
    // Try again went away with the counts: focus went to them, never <body>.
    await waitFor(() => expect(document.activeElement).toBe(counts));
  });

  it("Not now queues nothing", async () => {
    const user = userEvent.setup();
    renderApp();
    await goTo(user, ["Connect to Claude", "Search by meaning"]);
    await user.click(await screen.findByRole("button", { name: "Not now" }));
    await (await setup()).findByRole("heading", { name: "You're set up" });
    expect(called("importBacklog")).toHaveLength(0);
  });

  it("says so when nothing from the last 30 days needs a summary", async () => {
    host.handlers.scanNow = () => {
      imported = { ...imported, sessionsImported: 12, backlog: 0 };
      return { copied: 12, waiting: 0 };
    };
    const user = userEvent.setup();
    renderApp();
    await goTo(user, ["Connect to Claude", "Search by meaning"]);
    const step = await setup();
    expect(await step.findByText(/Found 12 sessions\. None from the last 30 days/)).toBeTruthy();
    expect(step.queryByRole("button", { name: "Summarize" })).toBeNull();
    expect(step.getByRole("button", { name: "Next" })).toBeTruthy();
  });

  it("a scan that outlasts the long limit says it may still be running, not that it failed", async () => {
    const { RpcError } = await import("../src/renderer/src/rpc");
    host.handlers.scanNow = () => {
      throw new RpcError(
        "Kepler's back end hasn't answered yet. It may still be working.",
        "still_running",
      );
    };
    const user = userEvent.setup();
    renderApp();
    await goTo(user, ["Connect to Claude", "Search by meaning"]);
    const step = await setup();
    const said = await step.findByText(/Copying your sessions may still be running/);
    expect(said.getAttribute("role")).toBe("status");
    expect(step.queryByRole("alert")).toBeNull();
  });

  it("shows a failed Summarize and lets the person try again or go on", async () => {
    host.handlers.importBacklog = () => {
      throw new Error("The database is busy.");
    };
    const user = userEvent.setup();
    renderApp();
    await goTo(user, ["Connect to Claude", "Search by meaning"]);
    const step = await setup();
    await user.click(await step.findByRole("button", { name: "Summarize" }));
    expect((await step.findByRole("alert")).textContent).toContain("The database is busy.");
    expect(step.getByRole("button", { name: "Not now" })).toBeTruthy();
  });
});

describe("the last step, built from the real status (CF-12, CF-35)", () => {
  /** Skips to the last step and gives its text. */
  async function atDone(user: User) {
    renderApp();
    const step = await setup();
    while ((await title()) !== "You're set up") {
      const before = await title();
      await goOn(user);
      await waitFor(async () => expect(await title()).not.toBe(before));
    }
    return step;
  }

  it("names every app that is connected, and says nothing is left", async () => {
    status = { ...status, claudeCode: "connected", claudeDesktop: "connected" };
    model = "ok";
    imported = { ...FRESH_IMPORT, autoSummarizeSince: "2026-12-01T00:00:00.000Z" };
    const step = await atDone(userEvent.setup());
    expect(await step.findByText("Claude Code and Claude Desktop share your memory.")).toBeTruthy();
    expect(step.queryByRole("list", { name: "Left to do" })).toBeNull();
    expect(step.getByText(/can change any of this in Settings/)).toBeTruthy();
  });

  it("counts Codex when it is connected", async () => {
    claude = { ...claude, codexFound: true, desktopFound: false };
    status = { ...status, claudeCode: "connected", codex: "connected" };
    model = "ok";
    imported = { ...FRESH_IMPORT, autoSummarizeSince: "2026-12-01T00:00:00.000Z" };
    const step = await atDone(userEvent.setup());
    expect(await step.findByText("Claude Code and Codex share your memory.")).toBeTruthy();
  });

  it("with everything skipped, says nothing is connected and where each is in Settings", async () => {
    const step = await atDone(userEvent.setup());
    expect(await step.findByText("No Claude app is connected yet.")).toBeTruthy();
    const left = step.getByRole("list", { name: "Left to do" });
    const items = within(left)
      .getAllByRole("listitem")
      .map((li) => li.textContent);
    expect(items).toEqual([
      "Connect Claude Code and Claude Desktop in Settings, under Connections.",
      "Download the search model in Settings, under Search model, so search finds memories by meaning.",
      "Summarize your recent Claude Code sessions in Settings, under Import history.",
    ]);
    expect(step.queryByText(/now share one memory/)).toBeNull();
  });

  it("with only Claude Desktop on this PC, names it and nothing about Claude Code's history", async () => {
    claude = { ...claude, found: false, signedIn: null };
    status = { ...status, claudeDesktop: "connected" };
    model = "ok";
    const step = await atDone(userEvent.setup());
    expect(await step.findByText("Claude Desktop shares your memory.")).toBeTruthy();
    expect(step.queryByRole("list", { name: "Left to do" })).toBeNull();
  });

  it("when no Claude app was found, says so and where to connect later", async () => {
    claude = { ...claude, found: false, signedIn: null, desktopFound: false };
    model = "ok";
    const step = await atDone(userEvent.setup());
    expect(
      await step.findByText("Kepler didn't find Claude Code or Claude Desktop on this PC."),
    ).toBeTruthy();
    const left = step.getByRole("list", { name: "Left to do" });
    expect(left.textContent).toBe(
      "Connect them in Settings, under Connections, once they're installed.",
    );
  });

  it("asks to sign in to Claude Code when it is connected but signed out", async () => {
    claude = { ...claude, signedIn: false, desktopFound: false };
    status = { ...status, claudeCode: "connected" };
    model = "ok";
    imported = { ...FRESH_IMPORT, autoSummarizeSince: "2026-12-01T00:00:00.000Z" };
    const step = await atDone(userEvent.setup());
    const left = await step.findByRole("list", { name: "Left to do" });
    expect(left.textContent).toBe("Sign in to Claude Code so it can write your session summaries.");
  });

  it("when the status can't be read, doesn't claim anything is connected", async () => {
    host.handlers.connectionStatus = () => {
      throw new Error("down");
    };
    model = "ok";
    imported = { ...FRESH_IMPORT, autoSummarizeSince: "2026-12-01T00:00:00.000Z" };
    const step = await atDone(userEvent.setup());
    expect(
      await step.findByText(
        "Kepler couldn't check which Claude apps are connected. Settings, under Connections, shows it.",
      ),
    ).toBeTruthy();
    expect(step.queryByText(/share your memory|shares your memory/)).toBeNull();
  });
});
