import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The Get started card: shown once setup has ended, ticked from what really happens (an agent
// connected, a Claude Code session after setup, a memory, the palette opened, a planet focused),
// each tick kept in config.json; it folds, it can be dismissed for good, and when everything is
// done it says so and goes by itself.

const SINCE = "2026-12-12T09:00:00.000Z";

const host = vi.hoisted(() => ({
  connected: false,
  memories: 0,
  sessions: [] as { id: string; client: string; startedAt: string }[],
  sessionQueries: [] as unknown[],
}));

vi.mock("../src/renderer/src/host", () => ({
  rpc: {
    call: async (method: string, params?: unknown) => {
      if (method === "listSessionRows") host.sessionQueries.push(params);
      switch (method) {
        case "jobStatus":
          return {
            waiting: 0,
            running: 0,
            failed: 0,
            waitingForClaude: 0,
            paused: false,
            claudeCode: host.connected ? "connected" : "not_connected",
            claudeDesktop: "not_connected",
          };
        case "connectionStatus": {
          const off = { present: true, state: "not_connected", verified: null, matches: null };
          const code = host.connected ? { ...off, state: "connected", verified: true } : off;
          return {
            claudeCode: { ...code, claudePath: "C:/claude.exe", viaShim: false, gitBash: true },
            claudeDesktop: { ...off, present: false, needsFirstStart: false, running: false },
            codex: { ...off, present: false },
            run: null,
          };
        }
        case "countAll":
          return { memories: host.memories, sessions: host.sessions.length, projects: 0 };
        case "listSessionRows":
          return host.sessions;
        case "getProject":
          // Still loading: the page itself is not under test.
          return new Promise(() => {});
        case "spaceScene":
          return {
            sun: { radius: 1, band: null, memoryCount: 0, sessionCount: 0, lastActiveAt: null },
            planets: [{ projectId: "p1", name: "Memento website", x: 4, z: 0, radius: 0.3 }],
            moons: [],
            arcs: [],
            extent: 10,
          };
        default:
          return [];
      }
    },
    onChanges: () => () => {},
    onReconnect: () => () => {},
    onConnectRun: () => () => {},
  },
}));

import { ALL_DONE_MS } from "../src/renderer/src/checklist/GetStarted";
import { resetConnectStore } from "../src/renderer/src/data/connect";
import { resetOnboardingStore } from "../src/renderer/src/data/onboarding";
import { Shell } from "../src/renderer/src/shell/Shell";
import { AppStateProvider } from "../src/renderer/src/state/AppStateProvider";
import { initialState, useAppState } from "../src/renderer/src/state/app-state";

let stored: Onboarding;
const setOnboarding = vi.fn(async (patch: Onboarding) => {
  stored = { ...stored, ...patch };
  return stored;
});

/** Buttons outside the window that do what a click in the space would. */
function Controls() {
  const [, dispatch] = useAppState();
  return (
    <>
      <button type="button" onClick={() => dispatch({ type: "focusProject", id: "p1" })}>
        Focus p1
      </button>
      <button type="button" onClick={() => dispatch({ type: "openSheet", sheet: "settings" })}>
        Open settings
      </button>
      <button
        type="button"
        onClick={() => dispatch({ type: "openSheet", sheet: "settings", target: "about" })}
      >
        Open About
      </button>
    </>
  );
}

function renderApp(webgl = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <AppStateProvider initial={initialState(webgl, true)}>
        <Shell />
        <Controls />
      </AppStateProvider>
    </QueryClientProvider>,
  );
}

const card = () => screen.findByRole("region", { name: /Get started|All done/ });
const item = (text: RegExp) => {
  const li = screen.getByText(text).closest("li");
  if (!li) throw new Error(`no item ${text}`);
  return li;
};
const ticked = (text: RegExp) => item(text).hasAttribute("data-done");
const persistedTicks = () =>
  setOnboarding.mock.calls.flatMap(([patch]) => patch.checklistTicks ?? []);

beforeEach(() => {
  host.connected = false;
  host.memories = 0;
  host.sessions = [];
  host.sessionQueries = [];
  stored = { setupFinishedAt: SINCE };
  setOnboarding.mockClear();
  window.kepler = {
    getGraphicsQuality: async () => "auto",
    setGraphicsQuality: async () => {},
    getFirstRunDone: async () => true,
    setFirstRunDone: async () => {},
    getOnboarding: async () => stored,
    setOnboarding,
    appInfo: async () => ({ version: "0.0.0", dataDir: "", logsDir: "" }),
    pickClaudeExe: async () => null,
    pickFolder: async () => null,
    openFolder: async () => {},
    openDocument: async () => {},
  };
});
afterEach(() => {
  cleanup();
  resetConnectStore();
  resetOnboardingStore();
  vi.useRealTimers();
});

describe("Get started", () => {
  it("doesn't show before setup has ended, nor once dismissed", async () => {
    stored = {};
    const { unmount } = renderApp();
    await waitFor(() => expect(screen.getByRole("button", { name: "Focus p1" })).toBeTruthy());
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole("region", { name: "Get started" })).toBeNull();
    unmount();
    resetOnboardingStore();
    stored = { setupFinishedAt: SINCE, checklistDismissed: true };
    renderApp();
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole("region", { name: "Get started" })).toBeNull();
  });

  it("ticks from real data and keeps each tick", async () => {
    host.connected = true;
    host.memories = 3;
    host.sessions = [{ id: "s1", client: "claude-code", startedAt: "2026-12-12T10:00:00.000Z" }];
    renderApp();
    const region = await card();
    await waitFor(() => expect(ticked(/Connect an AI app/)).toBe(true));
    await waitFor(() => expect(ticked(/Start a session in an AI app/)).toBe(true));
    await waitFor(() => expect(ticked(/Save your first memory/)).toBe(true));
    expect(ticked(/Search with/)).toBe(false);
    expect(ticked(/Open a project/)).toBe(false);
    expect(within(region).getByText("3 of 5")).toBeTruthy();
    await waitFor(() =>
      expect(new Set(persistedTicks())).toEqual(new Set(["connect", "session", "memory"])),
    );
  });

  it("a session in any app counts, Claude Desktop's too", async () => {
    host.sessions = [{ id: "s2", client: "claude-ai", startedAt: "2026-12-12T11:00:00.000Z" }];
    renderApp();
    await card();
    await waitFor(() => expect(ticked(/Start a session in an AI app/)).toBe(true));
    // Asked for sessions of every app since setup ended, not Claude Code's alone.
    expect(host.sessionQueries).toContainEqual({ since: SINCE, limit: 1 });
  });

  it("a session from before setup ended doesn't count", async () => {
    host.sessions = [{ id: "s0", client: "claude-code", startedAt: "2026-12-11T10:00:00.000Z" }];
    renderApp();
    await card();
    await new Promise((r) => setTimeout(r, 50));
    expect(ticked(/Start a session in an AI app/)).toBe(false);
  });

  it("ticks Search when the palette opens, and Open a project when one is focused", async () => {
    const user = userEvent.setup();
    renderApp();
    await card();
    await user.keyboard("{Control>}k{/Control}");
    // The palette covers the card; it keeps watching.
    await waitFor(() => expect(screen.queryByRole("region", { name: "Get started" })).toBeNull());
    await waitFor(() => expect(persistedTicks()).toContain("search"));
    await user.keyboard("{Escape}");
    await card();
    expect(ticked(/Search with/)).toBe(true);
    await user.click(screen.getByRole("button", { name: "Focus p1" }));
    // The planet view covers the home view's card; the tick is kept, and shows on the way back.
    await waitFor(() => expect(persistedTicks()).toContain("planet"));
    expect(screen.queryByRole("region", { name: "Get started" })).toBeNull();
    await user.keyboard("{Escape}");
    await card();
    await waitFor(() => expect(ticked(/Open a project/)).toBe(true));
  });

  it("shows without the 3D view, and ticks a project opened as a page", async () => {
    const user = userEvent.setup();
    renderApp(false);
    await card();
    await user.click(screen.getByRole("button", { name: "Focus p1" }));
    await waitFor(() => expect(persistedTicks()).toContain("planet"));
    expect(screen.queryByRole("region", { name: "Get started" })).toBeNull();
  });

  it("hides under a sheet", async () => {
    const user = userEvent.setup();
    renderApp();
    await card();
    await user.click(screen.getByRole("button", { name: "Open settings" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Get started" })).toBeNull());
    expect(screen.queryByRole("region", { name: "Get started" })).toBeNull();
  });

  it("folds its list away and back", async () => {
    const user = userEvent.setup();
    renderApp();
    const region = await card();
    const hide = within(region).getByRole("button", { name: "Hide the list" });
    expect(hide.getAttribute("aria-expanded")).toBe("true");
    await user.click(hide);
    const show = within(region).getByRole("button", { name: "Show the list" });
    expect(show.getAttribute("aria-expanded")).toBe("false");
    expect(region.hasAttribute("data-collapsed")).toBe(true);
    await user.click(show);
    expect(region.hasAttribute("data-collapsed")).toBe(false);
  });

  it("dismiss is kept, and focus goes to the search", async () => {
    const user = userEvent.setup();
    renderApp();
    const region = await card();
    await user.click(within(region).getByRole("button", { name: "Dismiss Get started" }));
    await waitFor(() => expect(setOnboarding).toHaveBeenCalledWith({ checklistDismissed: true }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Get started" })).toBeNull());
    expect(document.activeElement?.getAttribute("aria-keyshortcuts")).toBe("Control+K");
  });

  it("dismissing says so in the toast, and Undo brings the card back", async () => {
    const user = userEvent.setup();
    renderApp();
    const region = await card();
    await user.click(within(region).getByRole("button", { name: "Dismiss Get started" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Get started" })).toBeNull());
    const toast = await screen.findByText("Hid Get started");
    await user.click(
      within(toast.parentElement as HTMLElement).getByRole("button", { name: "Undo" }),
    );
    await waitFor(() => expect(setOnboarding).toHaveBeenCalledWith({ checklistDismissed: false }));
    expect(await card()).toBeTruthy();
  });

  it("Settings → About offers Show it again while it is dismissed with something left", async () => {
    stored = { setupFinishedAt: SINCE, checklistDismissed: true, checklistTicks: ["connect"] };
    const user = userEvent.setup();
    renderApp();
    await user.click(screen.getByRole("button", { name: "Open About" }));
    const about = (await screen.findByRole("heading", { name: "About", level: 2 })).closest(
      "section",
    ) as HTMLElement;
    // Let the opening animation frame focus the heading before interacting with the page.
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(about).getByRole("heading", { name: "About", level: 2 }),
      ),
    );
    const again = await within(about).findByRole("button", { name: "Show it again" });
    await user.click(again);
    await waitFor(() => expect(setOnboarding).toHaveBeenCalledWith({ checklistDismissed: false }));
    // Its row goes; focus goes to the line that says what happened, never the page.
    await waitFor(() =>
      expect(within(about).queryByRole("button", { name: "Show it again" })).toBeNull(),
    );
    await waitFor(() =>
      expect(document.activeElement?.textContent).toBe("Get started is back on All projects."),
    );
  });

  it("About offers nothing when everything was done", async () => {
    stored = {
      setupFinishedAt: SINCE,
      checklistDismissed: true,
      checklistTicks: ["connect", "session", "memory", "search", "planet"],
    };
    const user = userEvent.setup();
    renderApp();
    await user.click(screen.getByRole("button", { name: "Open About" }));
    const about = (await screen.findByRole("heading", { name: "About", level: 2 })).closest(
      "section",
    ) as HTMLElement;
    await within(about).findByRole("button", { name: "Show me around" });
    expect(within(about).queryByRole("button", { name: "Show it again" })).toBeNull();
  });

  it("all done: says so, then goes by itself and stays gone", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    stored = {
      setupFinishedAt: SINCE,
      checklistTicks: ["connect", "session", "memory", "search", "planet"],
    };
    renderApp();
    const region = await card();
    expect(within(region).getByRole("heading", { name: "All done" })).toBeTruthy();
    expect(
      within(region).getByText("Memento is set up. This card goes away on its own."),
    ).toBeTruthy();
    expect(within(region).getByText("5 of 5")).toBeTruthy();
    expect(setOnboarding).not.toHaveBeenCalledWith({ checklistDismissed: true });
    await act(async () => {
      vi.advanceTimersByTime(ALL_DONE_MS + 500);
    });
    await waitFor(() => expect(setOnboarding).toHaveBeenCalledWith({ checklistDismissed: true }));
    await waitFor(() => expect(screen.queryByRole("region", { name: /All done/ })).toBeNull());
    // Going by itself is no dismissal: no toast offers to undo it.
    expect(screen.queryByText("Hid Get started")).toBeNull();
  });
});
