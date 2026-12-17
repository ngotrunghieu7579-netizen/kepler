import type { ClaudeStatus, HostMethod, ImportStatus, JobStatus } from "@kepler/backend/protocol";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// First-run setup in four steps: the welcome over the live space (three beats), Connect your AI
// apps (the agents list and the Claude Code summaries line), Make it smarter (two switches that
// start background work and never block Next), and You're all set, built from the real status.
// Skip setup on every step, Back on every step after the first, Esc does nothing; the end is the
// space, or the tour with Show me around.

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
import { AgentsSection } from "../src/renderer/src/sheets/settings/AgentsSection";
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
      // As the back end does: queued sessions leave the backlog.
      imported = { ...imported, autoSummarizeSince: "2026-12-09T10:00:00.000Z", backlog: 0 };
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
  openFolder: vi.fn<(path: string) => Promise<void>>(),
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

const dialog = () => screen.findByRole("dialog", { name: /./ });
const setup = async () => within(await dialog());
const title = async () =>
  (await setup()).getByRole("heading", { level: 1 }).textContent ?? "(no h1)";

type User = ReturnType<typeof userEvent.setup>;

const WELCOME = "One shared memory for your AI apps";
const CONNECT = "Connect your AI apps";
const SMARTER = "Make it smarter";
const DONE = "You're all set";

/** Waits for this step's heading (the welcome and the card are different dialogs). */
const at = (name: string) => screen.findByRole("heading", { name, level: 1 }, { timeout: 2000 });

/** From the welcome, Get started; from a card step, Next. */
async function goOn(user: User) {
  const step = await setup();
  const button =
    step.queryByRole("button", { name: "Get started" }) ??
    step.getByRole("button", { name: "Next" });
  await user.click(button);
}

/** Walks from the welcome to the step named. */
async function goTo(user: User, name: string) {
  const order = [WELCOME, CONNECT, SMARTER, DONE];
  await at(WELCOME);
  for (const step of order.slice(1, order.indexOf(name) + 1)) {
    await goOn(user);
    await at(step);
  }
  return setup();
}

const switchFor = async (name: string) =>
  (await setup()).findByRole("switch", { name }, { timeout: 2000 });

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
  kepler.openFolder.mockResolvedValue();
  Object.assign(window, { kepler });
});
afterEach(() => {
  cleanup();
  resetConnectStore();
});

describe("the welcome", () => {
  it("opens on the welcome, with its heading focused, and not when setup was done", async () => {
    renderApp();
    const step = await setup();
    const h1 = await at(WELCOME);
    await waitFor(() => expect(document.activeElement).toBe(h1));
    expect(step.getByText("Everything stays on this PC.")).toBeTruthy();
    // The welcome has no count; the card's steps do.
    expect(step.queryByText(/^Step \d of 4$/)).toBeNull();
    // Exactly one h1 on the whole screen: the window under it is inert and hidden.
    expect(screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent)).toEqual([
      WELCOME,
    ]);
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

  it("lists three beats as buttons; the active one is the current step, and a click moves it", async () => {
    const user = userEvent.setup();
    renderApp();
    const step = await setup();
    const list = step.getByRole("list", { name: "How the space works" });
    const beats = within(list).getAllByRole("button");
    expect(beats.map((b) => b.textContent)).toEqual([
      "You’re at the centreAbout me holds what every AI app should know about you.",
      "Each star is a projectOpen a star to enter its system. Each planet is a topic.",
      "Explore a topicEnter a planet to see its memories. Select one to read it in List. Loose memories open directly from the system.",
    ]);
    expect(beats[0]?.getAttribute("aria-current")).toBe("step");
    await user.click(beats[2] as HTMLElement);
    expect(beats[2]?.getAttribute("aria-current")).toBe("step");
    expect(beats[0]?.hasAttribute("aria-current")).toBe(false);
  });

  it("plays the beats once: on the moons they stop, and a beat picked after that has no timer", async () => {
    const user = userEvent.setup();
    renderApp();
    const step = await setup();
    const list = step.getByRole("list", { name: "How the space works" });
    const beats = within(list).getAllByRole("button");
    const timer = (b: HTMLElement | undefined) =>
      b?.querySelector('span[aria-hidden="true"] > span');
    expect(timer(beats[0])).not.toBeNull();
    await user.click(beats[2] as HTMLElement);
    expect(timer(beats[2])).toBeNull();
    await user.click(beats[0] as HTMLElement);
    expect(beats[0]?.getAttribute("aria-current")).toBe("step");
    expect(timer(beats[0])).toBeNull();
  });

  it("Get started goes to the Connect card, with its heading focused", async () => {
    const user = userEvent.setup();
    renderApp();
    await at(WELCOME);
    await user.click(screen.getByRole("button", { name: "Get started" }));
    const h1 = await at(CONNECT);
    await waitFor(() => expect(document.activeElement).toBe(h1));
    expect((await setup()).getByText("Step 2 of 4")).toBeTruthy();
  });
});

describe("first-run setup", () => {
  it("goes through four steps, focusing each heading, with Back on every card step", async () => {
    const user = userEvent.setup();
    renderApp();
    await at(WELCOME);
    for (const [name, n] of [
      [CONNECT, 2],
      [SMARTER, 3],
      [DONE, 4],
    ] as const) {
      await goOn(user);
      const h1 = await at(name);
      await waitFor(() => expect(document.activeElement).toBe(h1));
      const step = await setup();
      expect(step.getByText(`Step ${n} of 4`)).toBeTruthy();
      expect(step.getByRole("button", { name: "Back" })).toBeTruthy();
      expect(step.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    }
    for (const back of [SMARTER, CONNECT, WELCOME]) {
      await user.click((await setup()).getByRole("button", { name: "Back" }));
      const h1 = await at(back);
      await waitFor(() => expect(document.activeElement).toBe(h1));
    }
  });

  it("Skip setup on every step records it and ends setup", async () => {
    for (const name of [WELCOME, CONNECT, SMARTER]) {
      const user = userEvent.setup();
      kepler.setFirstRunDone.mockClear();
      renderApp();
      const step = await goTo(user, name);
      await user.click(step.getByRole("button", { name: "Skip setup" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(kepler.setFirstRunDone, name).toHaveBeenCalledTimes(1);
      expect(appState().firstRun).toBeNull();
      cleanup();
      resetConnectStore();
    }
  });

  it("Esc does nothing on any step (CF-10)", async () => {
    const user = userEvent.setup();
    renderApp();
    for (const name of [WELCOME, CONNECT, SMARTER, DONE]) {
      await at(name);
      await user.keyboard("{Escape}{Escape}");
      expect(await title()).toBe(name);
      if (name !== DONE) await goOn(user);
    }
    expect(kepler.setFirstRunDone).not.toHaveBeenCalled();
  });

  it("Skip setup ends on the List at All memories with focus on the top bar's search (no WebGL)", async () => {
    const user = userEvent.setup();
    renderApp(false);
    await at(WELCOME);
    await user.click(screen.getByRole("button", { name: "Skip setup" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(appState()).toMatchObject({ firstRun: null, sheet: "list", sheetTarget: "all" });
    expect(screen.getByRole("main", { name: "Memories" })).toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: /Search everything/ }),
      ),
    );
  });

  it("I'll explore on my own records it and ends on the space, focus on the search (CF-34)", async () => {
    const user = userEvent.setup();
    renderApp(true);
    const step = await goTo(user, DONE);
    expect(step.queryByRole("button", { name: "Skip setup" })).toBeNull();
    await user.click(step.getByRole("button", { name: "I'll explore on my own" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(kepler.setFirstRunDone).toHaveBeenCalledTimes(1);
    expect(appState()).toMatchObject({ firstRun: null, sheet: null });
    expect(appState().tour ?? null).toBeNull();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: /Search everything/ }),
      ),
    );
  });

  it("Show me around ends setup, records it, and starts the tour", async () => {
    const user = userEvent.setup();
    renderApp(true);
    const step = await goTo(user, DONE);
    await user.click(step.getByRole("button", { name: "Show me around" }));
    await waitFor(() => expect(appState().firstRun).toBeNull());
    expect(kepler.setFirstRunDone).toHaveBeenCalledTimes(1);
    expect(appState().tour).toBe(0);
    const tour = await screen.findByRole("dialog", { name: "About me" });
    await waitFor(() =>
      expect(document.activeElement).toBe(within(tour).getByRole("heading", { name: "About me" })),
    );
  });

  it("keeps the palette and the other sheets shut while it shows", async () => {
    const user = userEvent.setup();
    renderApp();
    await at(WELCOME);
    await user.keyboard("{Control>}k{/Control}");
    await user.keyboard("{Control>},{/Control}");
    await user.keyboard("{Control>}n{/Control}");
    const state = appState();
    expect(state.paletteOpen).toBe(false);
    expect(state.sheet).toBe("list");
    expect(state.editing).toBe("none");
    const dock = screen.getByRole("navigation", { hidden: true });
    expect(dock.closest("[inert]")).not.toBeNull();
  });

  it("no step shows code, a path or a file name", async () => {
    const user = userEvent.setup();
    renderApp();
    for (const name of [WELCOME, CONNECT, SMARTER, DONE]) {
      await at(name);
      const box = screen.getByRole("dialog", { name });
      await waitFor(() => expect(box.textContent).not.toMatch(/Checking|Counting/));
      expect(box.querySelector("pre, code"), name).toBeNull();
      expect(box.textContent, name).not.toMatch(/[A-Za-z]:\\|\\Users|\.json|\/Users\//);
      if (name !== DONE) await goOn(user);
    }
  });
});

describe("the status chip while setup shows", () => {
  it("says nothing over the welcome or the card, and comes back once setup ends", async () => {
    // Something the chip would say: a failed job.
    status = { ...status, failed: 2 };
    const user = userEvent.setup();
    renderApp();
    await at(WELCOME);
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole("button", { name: /2 jobs failed/, hidden: true })).toBeNull();
    await goOn(user);
    await at(CONNECT);
    expect(screen.queryByRole("button", { name: /2 jobs failed/, hidden: true })).toBeNull();
    await user.click((await setup()).getByRole("button", { name: "Skip setup" }));
    expect(await screen.findByRole("button", { name: /2 jobs failed/ })).toBeTruthy();
  });
});

describe("when setup can't be recorded (CF-23)", () => {
  it("says so in one sentence with no path, focuses Try again, and Try again works", async () => {
    const user = userEvent.setup();
    kepler.setFirstRunDone.mockRejectedValue(
      new Error("EPERM: operation not permitted, rename 'config.json.1.tmp' -> 'config.json'"),
    );
    renderApp();
    await at(WELCOME);
    await user.click(screen.getByRole("button", { name: "Skip setup" }));
    const step = await setup();
    const alert = await step.findByRole("alert");
    expect(alert.textContent).toBe(
      "Kepler couldn't save your settings, so setup will show again next time.",
    );
    const box = screen.getByRole("dialog", { name: WELCOME });
    expect(box.textContent).not.toMatch(/EPERM|rename|tmp|config\.json|Users/);
    expect(box.querySelector("pre, code")).toBeNull();
    const again = step.getByRole("button", { name: "Try again" });
    await waitFor(() => expect(document.activeElement).toBe(again));

    kepler.setFirstRunDone.mockResolvedValue();
    await user.click(again);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(kepler.setFirstRunDone).toHaveBeenCalledTimes(2);
  });

  it("Open data folder opens it, without ever showing where it is", async () => {
    const user = userEvent.setup();
    kepler.setFirstRunDone.mockRejectedValue(new Error("EPERM"));
    renderApp();
    const step = await goTo(user, CONNECT);
    await user.click(step.getByRole("button", { name: "Skip setup" }));
    await user.click(await step.findByRole("button", { name: "Open data folder" }));
    expect(kepler.openFolder).toHaveBeenCalledWith(DATA_DIR);
    expect(screen.getByRole("dialog", { name: CONNECT }).textContent).not.toContain(DATA_DIR);
  });

  it("Try again after Show me around still starts the tour", async () => {
    const user = userEvent.setup();
    kepler.setFirstRunDone.mockRejectedValueOnce(new Error("EPERM"));
    renderApp(true);
    const step = await goTo(user, DONE);
    await user.click(step.getByRole("button", { name: "Show me around" }));
    await user.click(await step.findByRole("button", { name: "Try again" }));
    await waitFor(() => expect(appState().tour).toBe(0));
    expect(appState().firstRun).toBeNull();
  });

  it("Close shuts it for now without recording, focus on the top bar's search (CF-45)", async () => {
    const user = userEvent.setup();
    kepler.setFirstRunDone.mockRejectedValue(new Error("config.json isn't a valid settings file."));
    renderApp();
    await at(WELCOME);
    await user.click(screen.getByRole("button", { name: "Skip setup" }));
    await user.click(await screen.findByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(appState()).toMatchObject({ firstRun: null, sheet: "list" });
    expect(kepler.setFirstRunDone).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: /Search everything/ }),
      ),
    );
  });
});

describe("Connect your AI apps", () => {
  it("leads with one line, then the agents list: Connect all N connects every agent found", async () => {
    const user = userEvent.setup();
    renderApp();
    const step = await goTo(user, CONNECT);
    expect(
      step.getByText("Kepler adds itself to each app, so they all share one memory."),
    ).toBeTruthy();
    await user.click(await step.findByRole("button", { name: /^Connect all \d/ }));
    expect(called("connectAll").map((c) => c.params)).toEqual([
      { clients: ["claude-code", "claude-desktop"] },
    ]);
    status = { ...status, claudeCode: "connected", claudeDesktop: "connected" };
    await act(async () =>
      host.runListener?.(
        connectRun("done", [
          { state: "connected", next: "new_session" },
          { state: "connected", next: "restart_desktop" },
        ]),
      ),
    );
    expect(await step.findByText("Claude Code and Claude Desktop are connected")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
  });

  it("names one agent in the singular when it alone was connected", async () => {
    claude = { ...claude, desktopFound: false, codexFound: true };
    const user = userEvent.setup();
    renderApp();
    const step = await goTo(user, CONNECT);
    await user.click(await step.findByRole("button", { name: /^Connect all \d/ }));
    status = { ...status, claudeCode: "connected" };
    await act(async () =>
      host.runListener?.(connectRun("done", [{ state: "connected" }, { state: "skipped" }])),
    );
    expect(await step.findByText("Claude Code is connected")).toBeTruthy();
  });

  it("Next is always there and never blocked, connected or not", async () => {
    const user = userEvent.setup();
    renderApp();
    const step = await goTo(user, CONNECT);
    const next = step.getByRole("button", { name: "Next" });
    expect(next.hasAttribute("disabled")).toBe(false);
    expect(next.getAttribute("aria-disabled")).toBeNull();
    await user.click(next);
    await at(SMARTER);
  });

  it("Esc while a run is going leaves setup and the run alone (CF-10, CF-45)", async () => {
    const user = userEvent.setup();
    renderApp();
    const step = await goTo(user, CONNECT);
    await user.click(await step.findByRole("button", { name: /^Connect all \d/ }));
    await user.keyboard("{Escape}{Escape}");
    expect(await title()).toBe(CONNECT);
    status = { ...status, claudeCode: "connected", claudeDesktop: "connected" };
    await act(async () =>
      host.runListener?.(
        connectRun("done", [{ state: "connected" }, { state: "connected", next: null }]),
      ),
    );
    expect(await step.findByText("Claude Code and Claude Desktop are connected")).toBeTruthy();
    expect(called("connectAll")).toHaveLength(1);
    expect(kepler.setFirstRunDone).not.toHaveBeenCalled();
  });

  it("says what connecting changes, ending with Settings for later", async () => {
    const user = userEvent.setup();
    renderApp();
    const step = await goTo(user, CONNECT);
    await user.click(await step.findByRole("button", { name: "What does connecting change?" }));
    expect(await screen.findByText("You can disconnect any app later in Settings.")).toBeTruthy();
    expect(screen.queryByText("You can disconnect any app here in Settings.")).toBeNull();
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
    const step = await goTo(user, CONNECT);
    expect(await step.findByRole("button", { name: "Show the text" })).toBeTruthy();
    await waitFor(() =>
      expect(step.getByRole("button", { name: "Copy" }).hasAttribute("disabled")).toBe(false),
    );
    await user.click(step.getByRole("button", { name: "Copy" }));
    expect(copy).toHaveBeenCalledWith("I keep my memory in Kepler.");
  });

  it("AgentsSection keeps its own heading and wording in Settings", async () => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={client}>
        <AgentsSection />
      </QueryClientProvider>,
    );
    expect(await screen.findByRole("heading", { name: "Connected agents", level: 2 })).toBeTruthy();
    await user.click(await screen.findByRole("button", { name: "What does connecting change?" }));
    expect(await screen.findByText("You can disconnect any app here in Settings.")).toBeTruthy();
  });
});

describe("the Claude Code summaries line on the Connect step", () => {
  const summaries = async (user: User) => {
    const step = await goTo(user, CONNECT);
    return step.findByTestId("summaries-line");
  };

  it("says Claude Code is ready", async () => {
    renderApp();
    const line = await summaries(userEvent.setup());
    await waitFor(() =>
      expect(line.textContent).toBe("Claude Code is ready to write your session summaries."),
    );
    expect(within(line).queryByRole("button")).toBeNull();
  });

  it("not signed in: says so, with Check again, and focus stays on the line after (CF-13)", async () => {
    claude = { ...claude, signedIn: false };
    const user = userEvent.setup();
    renderApp();
    const line = await summaries(user);
    await waitFor(() => expect(line.textContent).toMatch(/isn't signed in/));
    expect(line.textContent).not.toMatch(/terminal|run claude|config\.json/);
    claude = { ...claude, signedIn: true };
    const check = within(line).getByRole("button", { name: "Check again" });
    check.focus();
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(line.textContent).toBe("Claude Code is ready to write your session summaries."),
    );
    await waitFor(() => expect(document.activeElement).toBe(within(line).getByRole("status")));
  });

  it("Claude Code not found: no summaries line, and Locate is offered once (CF-14, CF-36)", async () => {
    claude = { ...claude, found: false, signedIn: null };
    renderApp();
    const step = await goTo(userEvent.setup(), CONNECT);
    expect(await step.findByRole("button", { name: "Locate claude.exe…" })).toBeTruthy();
    expect(step.getAllByRole("button", { name: "Locate claude.exe…" })).toHaveLength(1);
    expect(step.queryByTestId("summaries-line")).toBeNull();
  });
});

describe("Make it smarter: Search by meaning", () => {
  it("is off until turned on; on starts the download, which ends Ready", async () => {
    const user = userEvent.setup();
    renderApp();
    await goTo(user, SMARTER);
    expect(
      (await setup()).getByText("Both run in the background. You can carry on while they work."),
    ).toBeTruthy();
    const toggle = await switchFor("Search by meaning");
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("false"));
    await user.click(toggle);
    expect(called("downloadModel")).toHaveLength(1);
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
    expect((await (await setup()).findByRole("status")).textContent).toBe("Ready");
    expect(toggle.getAttribute("aria-disabled")).toBe("true");
  });

  it("shows on and Ready at once when the model is already there", async () => {
    model = "ok";
    const user = userEvent.setup();
    renderApp();
    await goTo(user, SMARTER);
    const toggle = await switchFor("Search by meaning");
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
    await user.click(toggle);
    expect(called("downloadModel")).toHaveLength(0);
  });

  it("shows the download's numbers, and turning it off cancels the download", async () => {
    host.handlers.modelDownloadProgress = () => ({
      running: true,
      loaded: 40 * 1024 * 1024,
      total: 130 * 1024 * 1024,
    });
    const user = userEvent.setup();
    renderApp();
    await goTo(user, SMARTER);
    const toggle = await switchFor("Search by meaning");
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
    expect(await (await setup()).findByText("40 of 130 MB")).toBeTruthy();
    await user.click(toggle);
    expect(called("cancelModelDownload")).toHaveLength(1);
  });

  it("never blocks Next while the download runs, and the last step says it is downloading", async () => {
    host.handlers.downloadModel = () => new Promise(() => {});
    const user = userEvent.setup();
    renderApp();
    await goTo(user, SMARTER);
    await user.click(await switchFor("Search by meaning"));
    await user.click((await setup()).getByRole("button", { name: "Next" }));
    const step = await setup();
    await at(DONE);
    expect(await step.findByText("Search by meaning is downloading")).toBeTruthy();
  });
});

describe("Make it smarter: Import your Claude Code history", () => {
  it("copies the transcripts, offers the real counts, and on queues the backlog", async () => {
    const user = userEvent.setup();
    renderApp();
    const step = await goTo(user, SMARTER);
    expect(
      await step.findByText("Found 214 sessions. Summarize the 38 from the last 30 days."),
    ).toBeTruthy();
    expect(called("scanNow")).toHaveLength(1);
    // The card's content slid in from the right, and still does after the counts came in.
    expect(
      step
        .getByRole("heading", { name: SMARTER })
        .closest("[data-from]")
        ?.getAttribute("data-from"),
    ).toBe("next");
    const toggle = await switchFor("Import your Claude Code history");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    await user.click(toggle);
    expect(called("importBacklog")).toHaveLength(1);
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
    expect(await step.findByText("0 of 38")).toBeTruthy();
    // The queued sessions left the backlog, but the offer keeps the counts it made.
    await waitFor(() => expect(called("importStatus").length).toBeGreaterThan(2));
    expect(
      step.getByText("Found 214 sessions. Summarize the 38 from the last 30 days."),
    ).toBeTruthy();
    expect(step.getByText(/Summarizing/).closest('[role="status"]')).not.toBeNull();
    // Once queued it can't be turned off, and the line says so.
    expect(toggle.getAttribute("aria-disabled")).toBe("true");
    expect(step.getByText(/can't be turned off here/)).toBeTruthy();
    await user.click(toggle);
    expect(called("importBacklog")).toHaveLength(1);
    // Going on and back keeps it on; the scan isn't run again.
    await user.click(step.getByRole("button", { name: "Next" }));
    await at(DONE);
    expect(
      await step.findByText("Your recent Claude Code sessions are being summarized"),
    ).toBeTruthy();
    await user.click(step.getByRole("button", { name: "Back" }));
    await at(SMARTER);
    expect((await switchFor("Import your Claude Code history")).getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(called("scanNow")).toHaveLength(1);
  });

  it("is left out when the import already ran (auto_summarize_since is set)", async () => {
    imported = { ...FRESH_IMPORT, autoSummarizeSince: "2026-12-01T00:00:00.000Z", backlog: 5 };
    renderApp();
    const step = await goTo(userEvent.setup(), SMARTER);
    await switchFor("Search by meaning");
    expect(step.queryByRole("switch", { name: "Import your Claude Code history" })).toBeNull();
    expect(called("scanNow")).toHaveLength(0);
  });

  it("stays off when connecting Claude Code sets auto_summarize_since with nothing queued", async () => {
    const user = userEvent.setup();
    renderApp();
    const step = await goTo(user, SMARTER);
    await step.findByText(/^Found 214 sessions/);
    imported = { ...imported, autoSummarizeSince: "2026-12-09T10:00:00.000Z" };
    await act(() => client.invalidateQueries({ queryKey: ["importStatus"] }));
    const toggle = await switchFor("Import your Claude Code history");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    await user.click(toggle);
    expect(called("importBacklog")).toHaveLength(1);
  });

  it("is left out when Claude Code isn't on this PC (CF-36)", async () => {
    claude = { ...claude, found: false, signedIn: null };
    renderApp();
    const user = userEvent.setup();
    const step = await goTo(user, CONNECT);
    await step.findByRole("button", { name: "Locate claude.exe…" });
    await goOn(user);
    await switchFor("Search by meaning");
    expect(step.queryByRole("switch", { name: "Import your Claude Code history" })).toBeNull();
    expect(called("scanNow")).toHaveLength(0);
  });

  it("counts one session in the singular, and offers nothing when none is recent", async () => {
    host.handlers.scanNow = () => {
      imported = { ...imported, sessionsImported: 1, backlog: 1 };
      return { copied: 1, waiting: 0 };
    };
    renderApp();
    const step = await goTo(userEvent.setup(), SMARTER);
    expect(await step.findByText("Found 1 session. Summarize it.")).toBeTruthy();
    cleanup();
    resetConnectStore();
    client = createQueryClient();

    host.handlers.scanNow = () => {
      imported = { ...imported, sessionsImported: 12, backlog: 0 };
      return { copied: 12, waiting: 0 };
    };
    renderApp();
    const again = await goTo(userEvent.setup(), SMARTER);
    expect(
      await again.findByText("Found 12 sessions. None from the last 30 days need a summary."),
    ).toBeTruthy();
    expect((await switchFor("Import your Claude Code history")).getAttribute("aria-disabled")).toBe(
      "true",
    );
  });

  it("is left out when Claude Code has no session to import at all", async () => {
    host.handlers.scanNow = () => ({ copied: 0, waiting: 0 });
    renderApp();
    const step = await goTo(userEvent.setup(), SMARTER);
    await switchFor("Search by meaning");
    await waitFor(() => expect(called("importStatus").length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 50));
    expect(step.queryByRole("switch", { name: "Import your Claude Code history" })).toBeNull();
  });

  it("nothing recent to summarize: the switch is unavailable and its line says why", async () => {
    host.handlers.scanNow = () => {
      imported = { ...imported, sessionsImported: 12, backlog: 0 };
      return { copied: 12, waiting: 0 };
    };
    renderApp();
    const step = await goTo(userEvent.setup(), SMARTER);
    const toggle = await switchFor("Import your Claude Code history");
    await waitFor(() => expect(toggle.getAttribute("aria-disabled")).toBe("true"));
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    const why = step.getByText("Found 12 sessions. None from the last 30 days need a summary.");
    expect(toggle.getAttribute("aria-describedby")).toBe(why.closest("[id]")?.id);
  });

  it("the live status says what the job does, never its numbers as they change", async () => {
    const user = userEvent.setup();
    renderApp();
    const step = await goTo(user, SMARTER);
    await step.findByText(/^Found 214 sessions/);
    await user.click(await switchFor("Import your Claude Code history"));
    const numbers = await step.findByText("0 of 38");
    expect(numbers.closest('[role="status"]')).toBeNull();
    expect(step.getByText("Summarizing").getAttribute("role")).toBe("status");
  });

  it("counts that can't be read say so, with Try again, and focus goes to the counts after", async () => {
    const user = userEvent.setup();
    const good = host.handlers.importStatus;
    renderApp();
    await goTo(user, CONNECT);
    host.handlers.importStatus = () => {
      throw new Error("Kepler's back end didn't answer. It may be restarting.");
    };
    client.removeQueries({ queryKey: ["importStatus"] });
    await goOn(user);
    const step = await at(SMARTER).then(() => setup());
    expect(await step.findByText(/couldn't count your Claude Code sessions/)).toBeTruthy();
    expect(step.getByRole("button", { name: "Next" })).toBeTruthy();
    host.handlers.importStatus = good as (typeof host.handlers)["importStatus"];
    await user.click(step.getByRole("button", { name: "Try again" }));
    const counts = await step.findByText(/^Found 214 sessions/);
    await waitFor(() => expect(document.activeElement).toBe(counts));
  });

  it("a failed queue says so, and the person can go on", async () => {
    host.handlers.importBacklog = () => {
      throw new Error("The database is busy.");
    };
    const user = userEvent.setup();
    renderApp();
    const step = await goTo(user, SMARTER);
    await step.findByText(/^Found 214 sessions/);
    await user.click(await switchFor("Import your Claude Code history"));
    expect((await step.findByRole("alert")).textContent).toContain("The database is busy.");
    expect(step.getByRole("button", { name: "Next" })).toBeTruthy();
  });
});

describe("You're all set, built from the real status (CF-12, CF-35)", () => {
  const standing = async (user: User) => {
    const step = await goTo(user, DONE);
    const list = await waitFor(() => {
      const ul = step.getByRole("list");
      expect(within(ul).getAllByRole("listitem").length).toBeGreaterThan(0);
      return ul;
    });
    return {
      step,
      items: () =>
        within(list)
          .getAllByRole("listitem")
          .map((li) => li.textContent),
    };
  };

  it("names every app that is connected, and what is ready", async () => {
    status = { ...status, claudeCode: "connected", claudeDesktop: "connected" };
    model = "ok";
    imported = { ...FRESH_IMPORT, autoSummarizeSince: "2026-12-01T00:00:00.000Z" };
    renderApp();
    const { step, items } = await standing(userEvent.setup());
    await waitFor(() =>
      expect(items()).toEqual([
        "Claude Code and Claude Desktop are connected",
        "Search by meaning is ready",
      ]),
    );
    expect(step.getByText("Here's where things stand. Anything left can wait.")).toBeTruthy();
    expect(step.getByText("Ctrl K").tagName).toBe("KBD");
  });

  it("with everything skipped, says what is off and where each is in Settings", async () => {
    renderApp();
    const { items } = await standing(userEvent.setup());
    await waitFor(() =>
      expect(items()).toEqual([
        "No AI app is connected yet. Connect one in Settings, under Connected agents.",
        "Search by meaning is off. Turn it on in Settings, under Search model.",
        "Your Claude Code history isn't imported. Import it in Settings, under Import history.",
      ]),
    );
  });

  it("asks to sign in to Claude Code when it is connected but signed out", async () => {
    claude = { ...claude, signedIn: false, desktopFound: false };
    status = { ...status, claudeCode: "connected" };
    model = "ok";
    imported = { ...FRESH_IMPORT, autoSummarizeSince: "2026-12-01T00:00:00.000Z" };
    renderApp();
    const { items } = await standing(userEvent.setup());
    await waitFor(() =>
      expect(items()).toEqual([
        "Claude Code is connected",
        "Sign in to Claude Code so it can write your session summaries.",
        "Search by meaning is ready",
      ]),
    );
  });

  it("when the status can't be read, doesn't claim anything is connected", async () => {
    host.handlers.connectionStatus = () => {
      throw new Error("down");
    };
    model = "ok";
    renderApp();
    const { step } = await standing(userEvent.setup());
    expect(
      await step.findByText(
        "Kepler couldn't check which apps are connected. Settings, under Connected agents shows it.",
      ),
    ).toBeTruthy();
    expect(step.queryByText(/ connected$/)).toBeNull();
  });
});
