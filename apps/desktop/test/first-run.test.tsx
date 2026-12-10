import type {
  ClaudeStatus,
  ConnectionPlan,
  HostMethod,
  ImportStatus,
  JobStatus,
} from "@kepler/backend/protocol";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({
  calls: [] as { method: string; params: Record<string, unknown> }[],
  handlers: {} as Record<string, (params: Record<string, unknown>) => unknown>,
}));

vi.mock("../src/renderer/src/host", () => ({
  rpc: {
    call: async (method: string, params: Record<string, unknown>) => {
      host.calls.push({ method, params });
      return host.handlers[method]?.(params) ?? null;
    },
    onChanges: () => () => {},
    onReconnect: () => () => {},
  },
}));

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

const PLAN: ConnectionPlan = {
  token: "plan-1",
  changes: [
    {
      path: String.raw`C:\Users\me\.claude\settings.json`,
      label: "Claude Code hooks",
      diff: '+ "SessionStart": [kepler hook session-start]',
    },
  ],
  manual: [],
  warnings: ["Git Bash was not found. Claude Code runs Kepler's hooks in Git Bash."],
};

let status: JobStatus;
let claude: ClaudeStatus;
let imported: ImportStatus;
let model: "ok" | "missing" | "corrupt";

/** What the host answers; a test overrides single handlers after. */
function serve() {
  status = { ...STATUS };
  claude = {
    found: true,
    signedIn: true,
    cmdShim: false,
    path: null,
    chosen: false,
    desktopFound: true,
    codexFound: false,
  };
  imported = { ...FRESH_IMPORT };
  model = "missing";
  host.handlers = {
    modelStatus: () => model,
    downloadModel: () => {
      model = "ok";
      return model;
    },
    jobStatus: () => status,
    claudeStatus: () => claude,
    importStatus: () => imported,
    getSummaryModel: () => ({ model: "haiku", choices: ["haiku", "sonnet"] }),
    desktopInstructions: () => "I keep my memory in Kepler.",
    planConnection: () => PLAN,
    applyConnection: () => ({ written: [PLAN.changes[0]?.path], backups: [], manual: [] }),
    scanNow: () => {
      imported = { ...imported, sessionsImported: 214, backlog: 38 };
      return { copied: 214, waiting: 0 };
    },
    importBacklog: () => 38,
    countAll: () => ({ memories: 0, sessions: 0, projects: 0 }),
    listMemoryRows: () => [],
  };
}

const called = (method: HostMethod) => host.calls.filter((c) => c.method === method);

const kepler = {
  getFirstRunDone: vi.fn<() => Promise<boolean>>(),
  setFirstRunDone: vi.fn<() => Promise<void>>(),
  getGraphicsQuality: vi.fn(),
};

function Probe() {
  const [state] = useAppState();
  return <output data-testid="state">{JSON.stringify(state)}</output>;
}
const appState = (): AppState => JSON.parse(screen.getByTestId("state").textContent ?? "{}");

let client: QueryClient;

function renderApp() {
  return render(
    <QueryClientProvider client={client}>
      <AppStateProvider initial={initialState(false, false)}>
        <FirstRunGate />
        <Shell />
        <Probe />
      </AppStateProvider>
    </QueryClientProvider>,
  );
}

const dialog = () => screen.findByRole("dialog");
const setup = async () => within(await dialog());

/** Walks to a step by choosing Get started and then the button that goes on. */
async function goTo(user: ReturnType<typeof userEvent.setup>, titles: string[]) {
  await user.click(await screen.findByRole("button", { name: "Get started" }));
  for (const title of titles) {
    await screen.findByRole("heading", { name: title });
    await user.keyboard("{Escape}");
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
  Object.assign(window, { kepler });
});
afterEach(cleanup);

describe("first-run setup", () => {
  it("shows when it hasn't been done, over the List, and not when it has", async () => {
    renderApp();
    const welcome = await setup();
    expect(welcome.getByRole("heading", { name: "Welcome to Kepler" })).toBeTruthy();
    expect(welcome.getByText(/stays on this PC/)).toBeTruthy();
    expect(screen.getByRole("main", { name: "Memories" })).toBeTruthy();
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

  it("goes through the six steps in order, and Skip on a step goes on to the next", async () => {
    const user = userEvent.setup();
    renderApp();
    const headings = [] as string[];
    await user.click(await screen.findByRole("button", { name: "Get started" }));
    for (let i = 0; i < 3; i++) {
      const step = await setup();
      headings.push(step.getByRole("heading", { level: 2 }).textContent ?? "");
      await user.click(step.getByRole("button", { name: /^(Skip|Next)$/ }));
    }
    headings.push((await setup()).getByRole("heading", { level: 2 }).textContent ?? "");
    expect(headings).toEqual([
      "Summaries",
      "Search by meaning",
      "Connect to Claude",
      "Import your Claude Code history",
    ]);
    // Not now on the import step also goes on.
    await user.click(await screen.findByRole("button", { name: "Not now" }));
    expect(await screen.findByRole("heading", { name: "You're set up" })).toBeTruthy();
    expect(called("importBacklog")).toHaveLength(0);
  });

  it("Skip setup records it as done, closes, and leaves the List showing", async () => {
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole("button", { name: "Skip setup" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(kepler.setFirstRunDone).toHaveBeenCalledTimes(1);
    expect(appState().sheet).toBe("list");
    expect(appState().firstRun).toBeNull();
    expect(screen.getByRole("main", { name: "Memories" })).toBeTruthy();
  });

  it("Done records it as done and ends on the List", async () => {
    const user = userEvent.setup();
    imported = { ...FRESH_IMPORT, autoSummarizeSince: "2026-12-01T00:00:00.000Z" };
    renderApp();
    await goTo(user, ["Summaries", "Search by meaning", "Connect to Claude"]);
    await screen.findByRole("heading", { name: "You're set up" });
    expect(screen.queryByRole("button", { name: "Skip setup" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(kepler.setFirstRunDone).toHaveBeenCalledTimes(1);
    expect(appState().sheet).toBe("list");
  });

  it("Esc skips a step, and does nothing on the last one", async () => {
    const user = userEvent.setup();
    imported = { ...FRESH_IMPORT, autoSummarizeSince: "2026-12-01T00:00:00.000Z" };
    renderApp();
    await goTo(user, ["Summaries", "Search by meaning", "Connect to Claude"]);
    await screen.findByRole("heading", { name: "You're set up" });
    await user.keyboard("{Escape}");
    expect(screen.getByRole("heading", { name: "You're set up" })).toBeTruthy();
    expect(kepler.setFirstRunDone).not.toHaveBeenCalled();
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

  it("if it can't be recorded, says why and closes for now without recording", async () => {
    const user = userEvent.setup();
    kepler.setFirstRunDone.mockRejectedValue(new Error("config.json isn't a valid settings file."));
    renderApp();
    await user.click(await screen.findByRole("button", { name: "Skip setup" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("config.json isn't a valid settings file.");
    expect(screen.getByRole("dialog")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(appState().sheet).toBe("list");
    expect(kepler.setFirstRunDone).toHaveBeenCalledTimes(1);
  });
});

describe("the Search by meaning step", () => {
  it("downloads the model on request, then offers Next", async () => {
    const user = userEvent.setup();
    renderApp();
    await goTo(user, ["Summaries"]);
    const step = await setup();
    expect(step.getByRole("heading", { name: "Search by meaning" })).toBeTruthy();
    expect(await step.findByText(/isn't downloaded/)).toBeTruthy();
    expect(step.getByRole("button", { name: "Skip" })).toBeTruthy();
    await user.click(step.getByRole("button", { name: "Download model" }));
    expect(called("downloadModel")).toHaveLength(1);
    expect(await step.findByText("The model is downloaded.")).toBeTruthy();
    expect(await step.findByRole("button", { name: "Next" })).toBeTruthy();
    expect(step.queryByRole("button", { name: "Download model" })).toBeNull();
  });

  it("offers Next at once when the model is already there", async () => {
    model = "ok";
    const user = userEvent.setup();
    renderApp();
    await goTo(user, ["Summaries"]);
    const step = await setup();
    expect(await step.findByRole("button", { name: "Next" })).toBeTruthy();
    expect(step.queryByRole("button", { name: "Download model" })).toBeNull();
  });
});

describe("the Summaries step", () => {
  async function atSummaries() {
    const user = userEvent.setup();
    renderApp();
    await user.click(await screen.findByRole("button", { name: "Get started" }));
    await screen.findByRole("heading", { name: "Summaries" });
    return user;
  }

  it("explains there is no key and says Claude is ready, with the model", async () => {
    await atSummaries();
    const step = await setup();
    expect(step.getByText(/Claude subscription/)).toBeTruthy();
    expect(step.getByText(/no key/i)).toBeTruthy();
    expect(await step.findByText(/Claude Code is ready/)).toBeTruthy();
    expect(await step.findByText(/written with haiku/)).toBeTruthy();
    expect(step.getByRole("button", { name: "Next" })).toBeTruthy();
    expect(step.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("when Claude isn't signed in, says to sign in to Claude Code and then choose Retry", async () => {
    claude = {
      found: true,
      signedIn: false,
      cmdShim: false,
      path: null,
      chosen: false,
      desktopFound: true,
      codexFound: false,
    };
    const user = await atSummaries();
    const step = await setup();
    expect(await step.findByText(/Sign in to Claude Code.*Retry/)).toBeTruthy();
    expect(step.getByRole("button", { name: "Skip" })).toBeTruthy();

    claude = {
      found: true,
      signedIn: true,
      cmdShim: false,
      path: null,
      chosen: false,
      desktopFound: true,
      codexFound: false,
    };
    await user.click(step.getByRole("button", { name: "Retry" }));
    expect(await step.findByText(/Claude Code is ready/)).toBeTruthy();
    expect(called("claudeStatus").length).toBeGreaterThanOrEqual(2);
  });

  it("says when Claude isn't found, when the sign-in can't be read, and about a .cmd install", async () => {
    claude = {
      found: false,
      signedIn: null,
      cmdShim: false,
      path: null,
      chosen: false,
      desktopFound: true,
      codexFound: false,
    };
    await atSummaries();
    const step = await setup();
    expect(await step.findByText(/can't find Claude Code.*Retry/)).toBeTruthy();
    cleanup();

    claude = {
      found: true,
      signedIn: null,
      cmdShim: false,
      path: null,
      chosen: false,
      desktopFound: true,
      codexFound: false,
    };
    await atSummaries();
    expect(await (await setup()).findByText(/couldn't check.*Retry/)).toBeTruthy();
    cleanup();

    claude = {
      found: true,
      signedIn: true,
      cmdShim: true,
      path: null,
      chosen: false,
      desktopFound: true,
      codexFound: false,
    };
    await atSummaries();
    expect(await (await setup()).findByText(/claude\.exe/)).toBeTruthy();
  });
});

describe("the Connect to Claude step", () => {
  it("reuses the Settings section: one heading, one click connects every Claude app found", async () => {
    const user = userEvent.setup();
    renderApp();
    await goTo(user, ["Summaries", "Search by meaning"]);
    const step = await setup();
    expect(step.getByRole("heading", { name: "Connect to Claude", level: 2 })).toBeTruthy();
    // One heading for the step: the section's own is hidden, but the region keeps its name.
    expect(step.getAllByRole("heading", { level: 2 })).toHaveLength(1);
    expect(step.getByRole("region", { name: "Claude" })).toBeTruthy();

    await user.click(await step.findByRole("button", { name: "Connect to Claude" }));
    expect(await step.findByText(/Claude Code is connected/)).toBeTruthy();
    expect(step.getByText(/Claude Desktop is connected/)).toBeTruthy();
    expect(called("planConnection").map((c) => c.params)).toEqual([
      { client: "claude-code", action: "connect" },
      { client: "claude-desktop", action: "connect" },
    ]);
    expect(called("applyConnection")).toHaveLength(2);
  });

  it("a config that keeps changing is reported, not written", async () => {
    const { RpcError } = await import("../src/renderer/src/rpc");
    host.handlers.applyConnection = () => {
      throw new RpcError("A Claude config file changed after you looked at it.", "config_changed");
    };
    status = { ...status, claudeDesktop: "connected" };
    const user = userEvent.setup();
    renderApp();
    await goTo(user, ["Summaries", "Search by meaning"]);
    const step = await setup();
    await user.click(await step.findByRole("button", { name: "Connect to Claude" }));
    expect((await step.findByRole("alert")).textContent).toMatch(/changed after you looked/);
    expect(called("applyConnection")).toHaveLength(2);
  });

  it("offers Next once every Claude app found is connected, and Skip until then", async () => {
    claude = { ...claude, desktopFound: false };
    const user = userEvent.setup();
    renderApp();
    await goTo(user, ["Summaries", "Search by meaning"]);
    const step = await setup();
    expect(await step.findByRole("button", { name: "Skip" })).toBeTruthy();
    expect(step.queryByRole("button", { name: "Next" })).toBeNull();
    status = { ...status, claudeCode: "connected" };
    await act(() => client.invalidateQueries({ queryKey: ["jobStatus"] }));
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
    await goTo(user, ["Summaries", "Search by meaning"]);
    const step = await setup();
    expect(await step.findByText("I keep my memory in Kepler.")).toBeTruthy();
    await user.click(step.getByRole("button", { name: "Copy" }));
    expect(copy).toHaveBeenCalledWith("I keep my memory in Kepler.");
  });

  it("ClaudeSection has its own heading in Settings", async () => {
    render(
      <QueryClientProvider client={client}>
        <ClaudeSection />
      </QueryClientProvider>,
    );
    expect(await screen.findByRole("heading", { name: "Claude", level: 2 })).toBeTruthy();
  });
});

describe("the Import step", () => {
  it("is left out when the import already ran (auto_summarize_since is set)", async () => {
    imported = { ...FRESH_IMPORT, autoSummarizeSince: "2026-12-01T00:00:00.000Z", backlog: 5 };
    const user = userEvent.setup();
    renderApp();
    await goTo(user, ["Summaries", "Search by meaning", "Connect to Claude"]);
    expect(await screen.findByRole("heading", { name: "You're set up" })).toBeTruthy();
    expect(called("scanNow")).toHaveLength(0);
  });

  it("is kept for this run even when Summarize sets auto_summarize_since", async () => {
    const user = userEvent.setup();
    renderApp();
    await goTo(user, ["Summaries", "Search by meaning", "Connect to Claude"]);
    await screen.findByRole("heading", { name: "Import your Claude Code history" });
    imported = { ...imported, autoSummarizeSince: "2026-12-04T10:00:00.000Z" };
    await act(() => client.invalidateQueries({ queryKey: ["importStatus"] }));
    expect(screen.getByRole("heading", { name: "Import your Claude Code history" })).toBeTruthy();
  });

  it("copies the transcripts first, then asks with the real counts; Summarize queues the backlog", async () => {
    const user = userEvent.setup();
    renderApp();
    await goTo(user, ["Summaries", "Search by meaning", "Connect to Claude"]);
    const step = await setup();
    expect(
      await step.findByText(
        "Found 214 sessions. Summarize the 38 from the last 30 days, one at a time in the background?",
      ),
    ).toBeTruthy();
    expect(step.getByText(/either way/)).toBeTruthy();
    expect(called("importBacklog")).toHaveLength(0);
    await user.click(step.getByRole("button", { name: "Summarize" }));
    await screen.findByRole("heading", { name: "You're set up" });
    expect(called("scanNow")).toHaveLength(1);
    expect(called("importBacklog")).toHaveLength(1);
  });

  it("Not now queues nothing", async () => {
    const user = userEvent.setup();
    renderApp();
    await goTo(user, ["Summaries", "Search by meaning", "Connect to Claude"]);
    await user.click(await screen.findByRole("button", { name: "Not now" }));
    await screen.findByRole("heading", { name: "You're set up" });
    expect(called("importBacklog")).toHaveLength(0);
  });

  it("says so when nothing from the last 30 days needs a summary", async () => {
    host.handlers.scanNow = () => {
      imported = { ...imported, sessionsImported: 12, backlog: 0 };
      return { copied: 12, waiting: 0 };
    };
    const user = userEvent.setup();
    renderApp();
    await goTo(user, ["Summaries", "Search by meaning", "Connect to Claude"]);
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
    await goTo(user, ["Summaries", "Search by meaning", "Connect to Claude"]);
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
    await goTo(user, ["Summaries", "Search by meaning", "Connect to Claude"]);
    const step = await setup();
    await user.click(await step.findByRole("button", { name: "Summarize" }));
    expect((await step.findByRole("alert")).textContent).toContain("The database is busy.");
    expect(step.getByRole("button", { name: "Not now" })).toBeTruthy();
  });
});
