import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const call = vi.hoisted(() => vi.fn());
vi.mock("../src/renderer/src/host", () => ({ rpc: { call, onChanges: () => () => {} } }));

import { resetConnectStore } from "../src/renderer/src/data/connect";
import { Palette } from "../src/renderer/src/palette/Palette";
import { Shell } from "../src/renderer/src/shell/Shell";
import { AppStateProvider } from "../src/renderer/src/state/AppStateProvider";
import { type AppState, initialState, useAppState } from "../src/renderer/src/state/app-state";

function Probe() {
  const [state] = useAppState();
  return <output data-testid="state">{JSON.stringify(state)}</output>;
}
const shown = (): AppState => JSON.parse(screen.getByTestId("state").textContent ?? "{}");

const hit = (id: string, title: string, type = "memory") => ({
  type,
  id,
  title,
  snippet: "",
  project: { id: "p1", name: "Quán" },
  pinned: false,
  updatedAt: "2026-12-01T10:00:00.000Z",
  score: 1,
});

const idle = {
  waiting: 0,
  running: 0,
  failed: 0,
  waitingForClaude: 0,
  paused: false,
  claudeCode: "connected",
  claudeDesktop: "connected",
};

/** Every Claude app on this PC connected: the connect store has nothing to say or do. */
const connected = { present: true, state: "connected", verified: true, matches: true };
const connections = {
  claudeCode: { ...connected, claudePath: "C:/claude.exe", viaShim: false, gitBash: true },
  claudeDesktop: { ...connected, needsFirstStart: false, running: false },
  codex: { ...connected, present: false, state: "not_connected" },
  run: null,
};

let hits: unknown[] = [];
beforeEach(() => {
  call.mockReset();
  hits = [];
  call.mockImplementation(async (method: string) => {
    switch (method) {
      case "search":
        return hits;
      case "listProjects":
        return [{ id: "p1", name: "Quán cà phê", memoryCount: 3 }];
      case "listSessionRows":
        return [{ id: "s1", title: "Planning the launch", startedAt: "2026-12-01T10:00:00.000Z" }];
      case "countAll":
        return {};
      case "jobStatus":
        return idle;
      case "connectionStatus":
        return connections;
      case "connectRun":
        return null;
      case "homeFeed":
        return { recent: [], saved: [] };
      case "homeQuestion":
        return null;
      default:
        throw new Error(`unexpected call ${method}`);
    }
  });
  window.kepler = {
    getGraphicsQuality: async () => "auto",
    setGraphicsQuality: async () => {},
    getFirstRunDone: async () => true,
    setFirstRunDone: async () => {},
    appInfo: async () => ({ version: "0.0.0", dataDir: "", logsDir: "" }),
    pickClaudeExe: async () => null,
    pickFolder: vi.fn(async () => null),
    openFolder: vi.fn(async () => {}),
    openDocument: async () => {},
  };
});
afterEach(() => {
  cleanup();
  resetConnectStore();
});

function open(ui = <Palette />) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <AppStateProvider initial={{ ...initialState(true, true), paletteOpen: true }}>
        {ui}
        <Probe />
      </AppStateProvider>
    </QueryClientProvider>,
  );
}

const live = () => document.querySelector("[aria-live]")?.textContent;
const box = () => screen.getByRole("combobox", { name: "Search everything" });

describe("palette", () => {
  it("opens with the box focused and commands listed", async () => {
    open();
    await waitFor(() => expect(document.activeElement).toBe(box()));
    expect(screen.getByRole("option", { name: /New memory/ })).toBeTruthy();
    // Memories are found by search; there is no command for a global Memories page.
    expect(
      screen.queryByRole("option", { name: /All memories|Show archived memories/ }),
    ).toBeNull();
    expect(screen.getByText("Commands")).toBeTruthy();
  });

  it("the box says whether a list is open, and names it only when there is one (UI-48)", async () => {
    const user = userEvent.setup();
    open();
    await waitFor(() => expect(document.activeElement).toBe(box()));
    expect(box().getAttribute("aria-expanded")).toBe("true");
    const list = screen.getByRole("listbox");
    expect(box().getAttribute("aria-controls")).toBe(list.id);
    await user.type(box(), "zzzz nothing matches this");
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    expect(box().getAttribute("aria-expanded")).toBe("false");
    expect(box().hasAttribute("aria-controls")).toBe(false);
  });

  it("Vietnamese memory hits render their titles intact", async () => {
    hits = [hit("m1", "Cà phê sữa đá")];
    const user = userEvent.setup();
    open();
    await user.type(box(), "ca phe");
    const option = await screen.findByRole("option", { name: /Cà phê sữa đá/ });
    expect(option.textContent).toContain("Cà phê sữa đá");
    expect(option.textContent).toContain("Quán");
    expect(await screen.findByRole("group", { name: "Memories" })).toBeTruthy();
  });

  it("arrow keys move across groups; Enter runs; Esc closes", async () => {
    hits = [hit("m1", "Manage notes")];
    const user = userEvent.setup();
    // Esc is the window's shortcut, so the palette is shown inside the Shell.
    call.mockImplementation(async (method: string) =>
      method === "search"
        ? hits
        : method === "jobStatus"
          ? idle
          : method === "homeFeed"
            ? { recent: [], saved: [] }
            : method === "homeQuestion"
              ? null
              : method === "connectionStatus"
                ? connections
                : [],
    );
    open(<Shell />);
    await user.type(box(), "manage");
    await screen.findByRole("group", { name: "Memories" });

    const options = await screen.findAllByRole("option");
    // Memories first, then the command.
    expect(options.map((o) => o.textContent)).toEqual(["Manage notesQuán", "Manage projects"]);
    expect(box().getAttribute("aria-activedescendant")).toBe(options[0]?.id);

    await user.keyboard("{ArrowDown}");
    expect(box().getAttribute("aria-activedescendant")).toBe(options[1]?.id);
    expect(options[1]?.getAttribute("aria-selected")).toBe("true");
    await user.keyboard("{ArrowUp}{ArrowUp}"); // wraps past the top
    expect(box().getAttribute("aria-activedescendant")).toBe(options[1]?.id);

    await user.keyboard("{Enter}");
    await waitFor(() => expect(shown()).toMatchObject({ sheet: "projects" }));
    expect(shown().paletteOpen).toBe(false);
    expect(screen.queryByRole("combobox", { name: "Search everything" })).toBeNull();
  });

  it("Esc closes the palette", async () => {
    const user = userEvent.setup();
    open(<Shell />);
    await user.keyboard("{Escape}");
    expect(shown().paletteOpen).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Enter on a memory selects it", async () => {
    hits = [hit("m1", "Plan")];
    const user = userEvent.setup();
    open();
    await user.type(box(), "plan");
    await screen.findByRole("group", { name: "Memories" });
    await user.keyboard("{Enter}");
    expect(shown()).toMatchObject({ selectedMemoryId: "m1", paletteOpen: false });
  });

  it("Enter while the next answer loads opens a hit of what is typed, never the last query's (UI-12)", async () => {
    const byQuery: Record<string, unknown[]> = {
      alpha: [hit("a1", "Alpha notes")],
      beta: [hit("b1", "Beta notes")],
    };
    const base = call.getMockImplementation();
    call.mockImplementation(async (method: string, params: { query?: string }) =>
      method === "search" ? (byQuery[params.query ?? ""] ?? []) : base?.(method, params),
    );
    const user = userEvent.setup();
    open();
    await user.type(box(), "alpha");
    await screen.findByRole("option", { name: /Alpha notes/ });
    await user.clear(box());
    await user.type(box(), "beta{Enter}");
    // The old hits are dimmed, not current, until the new answer comes.
    expect(shown().selectedMemoryId).toBeNull();
    await waitFor(() => expect(shown().selectedMemoryId).toBe("b1"));
  });

  it("Enter on a session opens the Sessions sheet at that session", async () => {
    const user = userEvent.setup();
    open();
    await user.type(box(), "launch");
    await user.click(await screen.findByRole("option", { name: /Planning the launch/ }));
    expect(shown()).toMatchObject({ sheet: "sessions", sheetTarget: "s1", paletteOpen: false });
  });

  it("Enter on a project focuses its planet, with no sheet", async () => {
    const user = userEvent.setup();
    open();
    await user.type(box(), "quan");
    await user.keyboard("{Enter}");
    // Enter waits for the search's answer to what is typed (UI-12), then runs.
    await waitFor(() =>
      expect(shown()).toMatchObject({
        sheet: null,
        paletteOpen: false,
        focus: { kind: "planet", projectId: "p1" },
      }),
    );
  });

  it("Enter on a project opens its page when the space can't be drawn", async () => {
    const user = userEvent.setup();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <AppStateProvider initial={{ ...initialState(false, false), paletteOpen: true }}>
          <Palette />
          <Probe />
        </AppStateProvider>
      </QueryClientProvider>,
    );
    await user.type(box(), "quan");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(shown()).toMatchObject({ sheet: "projects", sheetTarget: "p1" }));
  });

  it("Enter on a setting opens Settings at that section", async () => {
    const user = userEvent.setup();
    open();
    await user.type(box(), "what leaves");
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(shown()).toMatchObject({ sheet: "settings", sheetTarget: "outbound" }),
    );
  });

  it("the connect and manage-projects commands open their sheets", async () => {
    const user = userEvent.setup();
    const { unmount } = open();
    await user.type(box(), "connect your agents");
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(shown()).toMatchObject({ sheet: "settings", sheetTarget: "agents" }),
    );
    unmount();

    open();
    await user.type(box(), "manage projects");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(shown()).toMatchObject({ sheet: "projects" }));
  });

  it("lights the matching memories in the space, and keeps them lit after Enter", async () => {
    hits = [hit("m1", "Plan"), hit("m2", "Plan B")];
    const user = userEvent.setup();
    open();
    await user.type(box(), "plan");
    await waitFor(() => expect(shown().searchLit).toEqual(["m1", "m2"]));
    await user.keyboard("{Enter}");
    expect(shown().searchLit).toEqual(["m1", "m2"]);
  });

  it("clears the lighting when the box is emptied", async () => {
    hits = [hit("m1", "Plan")];
    const user = userEvent.setup();
    open();
    await user.type(box(), "plan");
    await waitFor(() => expect(shown().searchLit).toEqual(["m1"]));
    await user.clear(box());
    await waitFor(() => expect(shown().searchLit).toEqual([]));
  });

  it("says how many results there are, and when there are none", async () => {
    const user = userEvent.setup();
    open();
    // "Connect your agents", and the Settings page "Connected agents".
    await user.type(box(), "connect");
    await waitFor(() => expect(live()).toBe("2 results"));
    await user.type(box(), " nonsense");
    await waitFor(() => expect(live()).toBe("Nothing matches “connect nonsense”"));
  });

  it("finds a Settings page by the name its index shows", async () => {
    const user = userEvent.setup();
    open();
    await user.type(box(), "import history");
    await waitFor(() => expect(screen.getByRole("option", { name: /^Import/ })).toBeTruthy());
  });

  it("gives focus back to what had it", async () => {
    const user = userEvent.setup();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <AppStateProvider initial={initialState(true, true)}>
          <Shell />
          <Probe />
        </AppStateProvider>
      </QueryClientProvider>,
    );
    const dock = screen.getByRole("button", { name: "Settings" });
    dock.focus();
    await user.keyboard("{Control>}k{/Control}");
    await waitFor(() => expect(document.activeElement).toBe(box()));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(dock));
  });

  it("Tab narrows the search to one kind and Shift+Tab steps back; the tabs say which", async () => {
    const user = userEvent.setup();
    open();
    await waitFor(() => expect(document.activeElement).toBe(box()));
    const tab = (name: string) => screen.getByRole("button", { name });
    expect(tab("All").getAttribute("aria-pressed")).toBe("true");
    await user.keyboard("{Tab}{Tab}");
    expect(tab("Projects").getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe(box());
    // Narrowed to projects, they are listed before anything is typed.
    expect(await screen.findByRole("option", { name: /Quán cà phê/ })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /New memory/ })).toBeNull();
    await user.keyboard("{Shift>}{Tab}{/Shift}");
    expect(tab("Memories").getAttribute("aria-pressed")).toBe("true");
    await user.click(tab("All"));
    expect(screen.getByRole("option", { name: /New memory/ })).toBeTruthy();
  });

  it("marks the part of a title the query found", async () => {
    hits = [hit("m1", "Cà phê sữa đá")];
    const user = userEvent.setup();
    open();
    await user.type(box(), "sua");
    const option = await screen.findByRole("option", { name: /Cà phê sữa đá/ });
    expect(option.querySelector("mark")?.textContent).toBe("sữa");
  });
});
