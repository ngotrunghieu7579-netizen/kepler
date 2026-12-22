import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The tour ("Show me around"): started from the palette or a button, five stops with Next, Back
// and the arrow keys, Esc ends it and focus goes back; Tab stays in its popover. With no project
// yet, the Example planet stands in for one, made without any call to the back end, and goes
// with the tour.

const host = vi.hoisted(() => ({
  calls: [] as { method: string; params: unknown }[],
  planets: [] as unknown[],
}));

vi.mock("../src/renderer/src/host", () => ({
  rpc: {
    call: async (method: string, params: unknown) => {
      host.calls.push({ method, params });
      switch (method) {
        case "spaceScene":
          return {
            sun: { radius: 1, band: null, memoryCount: 0, sessionCount: 0, lastActiveAt: null },
            planets: host.planets,
            moons: [],
            arcs: [],
            extent: 10,
          };
        case "jobStatus":
          return {
            waiting: 0,
            running: 0,
            failed: 0,
            waitingForClaude: 0,
            paused: false,
            claudeCode: "connected",
            claudeDesktop: "connected",
          };
        case "connectionStatus": {
          const on = { present: true, state: "connected", verified: true, matches: true };
          return {
            claudeCode: { ...on, claudePath: "C:/claude.exe", viaShim: false, gitBash: true },
            claudeDesktop: { ...on, needsFirstStart: false, running: false },
            codex: { ...on, present: false, state: "not_connected" },
            run: null,
          };
        }
        case "countAll":
          return { memories: 0, sessions: 0, projects: 0 };
        case "search":
          return [];
        case "homeFeed":
          return { recent: [], saved: [] };
        case "homeQuestion":
          return null;
        default:
          return [];
      }
    },
    onChanges: () => () => {},
    onReconnect: () => () => {},
    onConnectRun: () => () => {},
  },
}));

import { resetConnectStore } from "../src/renderer/src/data/connect";
import { resetOnboardingStore } from "../src/renderer/src/data/onboarding";
import { Shell } from "../src/renderer/src/shell/Shell";
import { clearSpaceRects, setBodyRect } from "../src/renderer/src/space/screen-rects";
import { AppStateProvider } from "../src/renderer/src/state/AppStateProvider";
import { type AppState, initialState, useAppState } from "../src/renderer/src/state/app-state";
import { placeCoach } from "../src/renderer/src/tour/Tour";
import { TOUR } from "../src/renderer/src/tour/tour-copy";

function Probe() {
  const [state] = useAppState();
  return <output data-testid="state">{JSON.stringify(state)}</output>;
}
const shown = (): AppState => JSON.parse(screen.getByTestId("state").textContent ?? "{}");

/** A trigger outside the window's inert part, as a stand-in for any control that starts it. */
function Starter() {
  const [, dispatch] = useAppState();
  return (
    <button type="button" onClick={() => dispatch({ type: "startTour" })}>
      Start here
    </button>
  );
}

function renderApp(webgl = true) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <AppStateProvider initial={initialState(webgl, true)}>
        <Shell />
        <Starter />
        <Probe />
      </AppStateProvider>
    </QueryClientProvider>,
  );
}

const coach = () => screen.getByRole("dialog");
const title = () => within(coach()).getByRole("heading", { level: 2 });
const atStop = (n: number) =>
  waitFor(() => expect(title().textContent).toBe(TOUR[n]?.title), { timeout: 2000 });
const searchButton = () =>
  document.querySelector<HTMLElement>('[aria-keyshortcuts="Control+K"]') as HTMLElement;

beforeEach(() => {
  host.calls = [];
  host.planets = [];
  window.kepler = {
    getGraphicsQuality: async () => "auto",
    setGraphicsQuality: async () => {},
    getFirstRunDone: async () => true,
    setFirstRunDone: async () => {},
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
  clearSpaceRects();
});

describe("the tour", () => {
  it("starts from the palette's Show me around, goes through five stops and ends on Done", async () => {
    const user = userEvent.setup();
    renderApp();
    await user.keyboard("{Control>}k{/Control}");
    await user.type(await screen.findByRole("combobox", { name: "Search everything" }), "show me");
    await user.click(await screen.findByRole("option", { name: /Show me around/ }));

    await atStop(0);
    expect(shown()).toMatchObject({ tour: 0, paletteOpen: false, focus: { kind: "system" } });
    expect(coach().getAttribute("aria-modal")).toBe("true");
    // The title takes focus at each stop; the count says where the tour is.
    await waitFor(() => expect(document.activeElement).toBe(title()));
    expect(within(coach()).getByText("1 of 5")).toBeTruthy();
    // The window under it is inert.
    expect(searchButton().closest("[inert]")).not.toBeNull();

    for (let n = 1; n < TOUR.length; n++) {
      await user.click(within(coach()).getByRole("button", { name: "Next" }));
      await atStop(n);
      await waitFor(() => expect(document.activeElement).toBe(title()));
      expect(within(coach()).getByText(`${n + 1} of 5`)).toBeTruthy();
    }
    await user.click(within(coach()).getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(shown().tour).toBeNull();
    // What had focus (the palette's box) is gone: the top bar's search has it.
    await waitFor(() => expect(document.activeElement).toBe(searchButton()));
    expect(searchButton().closest("[inert]")).toBeNull();
  });

  it("ArrowRight and ArrowLeft step; Back goes back", async () => {
    const user = userEvent.setup();
    renderApp();
    await user.click(screen.getByRole("button", { name: "Start here" }));
    await atStop(0);
    // No Back on the first stop.
    expect(within(coach()).queryByRole("button", { name: "Back" })).toBeNull();
    await user.keyboard("{ArrowRight}");
    await atStop(1);
    await user.keyboard("{ArrowRight}");
    await atStop(2);
    await user.keyboard("{ArrowLeft}");
    await atStop(1);
    await user.click(within(coach()).getByRole("button", { name: "Back" }));
    await atStop(0);
    // ArrowLeft on the first stop stays.
    await user.keyboard("{ArrowLeft}");
    expect(shown().tour).toBe(0);
  });

  it("Esc ends it and puts focus back on what started it", async () => {
    const user = userEvent.setup();
    renderApp();
    const start = screen.getByRole("button", { name: "Start here" });
    await user.click(start);
    await atStop(0);
    await user.keyboard("{ArrowRight}");
    await atStop(1);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(shown().tour).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(start));
  });

  it("Close ends it too", async () => {
    const user = userEvent.setup();
    renderApp();
    await user.click(screen.getByRole("button", { name: "Start here" }));
    await atStop(0);
    await user.click(within(coach()).getByRole("button", { name: "Close the tour" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("Tab and Shift+Tab stay in the popover", async () => {
    const user = userEvent.setup();
    renderApp();
    await user.click(screen.getByRole("button", { name: "Start here" }));
    await atStop(0);
    await user.keyboard("{ArrowRight}");
    await atStop(1);
    await waitFor(() => expect(document.activeElement).toBe(title()));
    const names: string[] = [];
    for (let i = 0; i < 4; i++) {
      await user.tab();
      expect(coach().contains(document.activeElement)).toBe(true);
      names.push(document.activeElement?.textContent || document.activeElement?.ariaLabel || "");
    }
    expect(names).toEqual(["Back", "Next", "Close the tour", "Back"]);
    await user.tab({ shift: true });
    expect(coach().contains(document.activeElement)).toBe(true);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Close the tour");
  });

  it("holds Ctrl+K while it shows", async () => {
    const user = userEvent.setup();
    renderApp();
    await user.click(screen.getByRole("button", { name: "Start here" }));
    await atStop(0);
    await user.keyboard("{Control>}k{/Control}");
    expect(shown().paletteOpen).toBe(false);
    expect(screen.queryByRole("combobox", { name: "Search everything" })).toBeNull();
  });

  it("shows the Example planet when there is no project, without a call to the back end, and removes it at the end", async () => {
    const user = userEvent.setup();
    renderApp();
    // The sun is on screen (the canvas would write this).
    act(() => setBodyRect("sun", 600, 400, 40));
    await user.click(screen.getByRole("button", { name: "Start here" }));
    await atStop(0);
    const example = await waitFor(() => {
      const el = document.querySelector<HTMLElement>("[data-example-planet]");
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    await waitFor(() => expect(example.hasAttribute("data-hidden")).toBe(false));
    expect(example.textContent).toContain("Example");

    await user.keyboard("{ArrowRight}");
    await atStop(1);
    expect(within(coach()).getByText(/This example goes away when the tour ends/)).toBeTruthy();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.querySelector("[data-example-planet]")).toBeNull());
    const writes = host.calls.filter((c) =>
      /create|save|update|write|import|link|set/i.test(c.method),
    );
    expect(writes).toEqual([]);
  });

  it("points at the first planet instead when there is a project", async () => {
    host.planets = [{ projectId: "p1", name: "Memento website", x: 4, z: 0, radius: 0.3 }];
    const user = userEvent.setup();
    renderApp();
    await user.click(screen.getByRole("button", { name: "Start here" }));
    await atStop(0);
    await user.keyboard("{ArrowRight}");
    await atStop(1);
    expect(within(coach()).getByText(/A star is a project/)).toBeTruthy();
    expect(document.querySelector("[data-example-planet]")).toBeNull();
  });

  it("a quick double click on Next or Back moves one stop, not two", async () => {
    const user = userEvent.setup();
    renderApp();
    await user.click(screen.getByRole("button", { name: "Start here" }));
    await atStop(0);
    await user.dblClick(within(coach()).getByRole("button", { name: "Next" }));
    await atStop(1);
    await new Promise((r) => setTimeout(r, 400));
    expect(shown().tour).toBe(1);
    await user.keyboard("{ArrowRight}");
    await atStop(2);
    await user.dblClick(within(coach()).getByRole("button", { name: "Back" }));
    await atStop(1);
    await new Promise((r) => setTimeout(r, 400));
    expect(shown().tour).toBe(1);
  });

  it("the sun's stop says it can be opened after the tour", async () => {
    const user = userEvent.setup();
    renderApp();
    await user.click(screen.getByRole("button", { name: "Start here" }));
    await atStop(0);
    expect(within(coach()).getByText(/Click it to read or organize them/)).toBeTruthy();
  });

  it("without WebGL it skips the sun and the planet: three stops over the window's chrome", async () => {
    const user = userEvent.setup();
    renderApp(false);
    await user.click(screen.getByRole("button", { name: "Start here" }));
    const chrome = TOUR.filter((s) => s.id !== "sun" && s.id !== "planet");
    const atChrome = (n: number) =>
      waitFor(() => expect(title().textContent).toBe(chrome[n]?.title), { timeout: 2000 });
    await atChrome(0);
    expect(within(coach()).getByText("1 of 3")).toBeTruthy();
    // Home stays the floor; no sheet over it hides the chrome.
    expect(shown().sheet).toBeNull();
    for (let n = 1; n < chrome.length; n++) {
      await user.click(within(coach()).getByRole("button", { name: "Next" }));
      await atChrome(n);
      expect(within(coach()).getByText(`${n + 1} of 3`)).toBeTruthy();
    }
    await user.click(within(coach()).getByRole("button", { name: "Done" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

describe("placeCoach", () => {
  const size = { width: 300, height: 150 };
  const win = { width: 1400, height: 900 };
  const sun = { x: 700, y: 450 };

  it("puts a planet's popover on the side away from the sun, growing from the planet", () => {
    const right = placeCoach({ x: 900, y: 400, w: 100, h: 100, rx: 50 }, size, win, { sun });
    expect(right.x).toBeGreaterThanOrEqual(1000);
    expect(right.origin.startsWith("0 ")).toBe(true);
    const left = placeCoach({ x: 500, y: 400, w: 100, h: 100, rx: 50 }, size, win, { sun });
    expect(left.x + size.width).toBeLessThanOrEqual(500);
    expect(left.origin.startsWith("100% ")).toBe(true);
  });

  it("puts the sun's popover beside the whole system when there is room", () => {
    const system = { x: 400, y: 300, w: 600, h: 300, rx: 150 };
    const at = placeCoach({ x: 660, y: 410, w: 80, h: 80, rx: 40 }, size, win, { sun, system });
    expect(at.x >= 1000 || at.x + size.width <= 400).toBe(true);
  });

  it("puts a short target in the top bar's row under it", () => {
    const at = placeCoach({ x: 600, y: 10, w: 200, h: 36, rx: 10 }, size, win);
    expect(at.y).toBeGreaterThanOrEqual(46);
    expect(at.origin.endsWith(" 0")).toBe(true);
  });

  it("centres it when there is no target", () => {
    expect(placeCoach(null, size, win)).toEqual({ x: 550, y: 375, origin: "50% 50%" });
  });
});
