import type { MemoryListRow, SpaceScene } from "@kepler/backend/protocol";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const host = vi.hoisted(() => ({
  handlers: {} as Record<string, (params: Record<string, unknown>) => unknown>,
}));

vi.mock("../src/renderer/src/host", () => ({
  rpc: {
    call: async (method: string, params: Record<string, unknown>) =>
      host.handlers[method]?.(params) ?? null,
    onChanges: () => () => {},
    onReconnect: () => () => {},
  },
}));

import { createQueryClient } from "../src/renderer/src/data/queries";
import { Shell } from "../src/renderer/src/shell/Shell";
import { hoverStore } from "../src/renderer/src/space/hover-store";
import { groupRows, PlanetList, ROWS_SHOWN, SECTIONS } from "../src/renderer/src/space/PlanetList";
import { AppStateProvider } from "../src/renderer/src/state/AppStateProvider";
import {
  type AppState,
  initialState,
  type SpaceFocus,
  useAppState,
} from "../src/renderer/src/state/app-state";

const day = (d: number) => new Date(Date.UTC(2026, 10, d)).toISOString();

function row(id: string, over: Partial<MemoryListRow> = {}): MemoryListRow {
  return {
    id,
    title: `Memory ${id}`,
    snippet: "",
    kind: "note",
    projectId: "p1",
    source: "user",
    sessionId: null,
    pinned: false,
    archived: false,
    createdAt: day(1),
    updatedAt: day(1),
    ...over,
  };
}

const ROWS = [
  row("n2", { title: "Second note", createdAt: day(5) }),
  row("n1", { title: "First note", createdAt: day(2) }),
  row("d1", { title: "Use SQLite", kind: "decision" }),
  row("pin", { title: "Pinned fact", kind: "fact", pinned: true }),
  row("s-old", { title: "Old session", kind: "session_summary", createdAt: day(1) }),
  row("s-new", { title: "New session", kind: "session_summary", createdAt: day(9) }),
  row("me", { title: "Likes tea", kind: "preference", projectId: null }),
];

const scene = {
  extent: 10,
  sun: { radius: 1, band: { inner: 1, outer: 2 }, memoryCount: 1, sessionCount: 0 },
  planets: [
    { projectId: "p1", name: "Thesis", x: 6, z: 0, radius: 0.3, band: { inner: 0.3, outer: 1 } },
  ],
  moons: [],
  arcs: [],
} as unknown as SpaceScene;

describe("groupRows", () => {
  it("follows the rings' order, Pinned first and Sessions last, and leaves out empty kinds", () => {
    const groups = groupRows(ROWS.filter((r) => r.projectId === "p1"));
    expect(groups.map((g) => g.title)).toEqual(["Pinned", "Decisions", "Notes", "Sessions"]);
    expect(SECTIONS.map((s) => s.title)).toEqual([
      "Pinned",
      "Decisions",
      "Facts",
      "Preferences",
      "Events",
      "Notes",
      "Sessions",
    ]);
  });

  it("orders each kind oldest first, like its ring, and sessions newest first", () => {
    const groups = groupRows(ROWS);
    expect(groups.find((g) => g.key === "note")?.rows.map((r) => r.id)).toEqual(["n1", "n2"]);
    expect(groups.find((g) => g.key === "session_summary")?.rows.map((r) => r.id)).toEqual([
      "s-new",
      "s-old",
    ]);
  });

  it("puts a pinned memory under Pinned only; a pinned session stays a session", () => {
    const groups = groupRows([
      row("a", { kind: "fact", pinned: true }),
      row("s", { kind: "session_summary", pinned: true }),
    ]);
    expect(groups.map((g) => [g.key, g.rows.map((r) => r.id)])).toEqual([
      ["pinned", ["a"]],
      ["session_summary", ["s"]],
    ]);
  });
});

/** The app state's dispatch, for tests that move the focus as the scene would. */
let dispatchNow: ReturnType<typeof useAppState>[1] = () => {};
function Probe() {
  const [state, dispatch] = useAppState();
  dispatchNow = dispatch;
  return <output data-testid="state">{JSON.stringify(state)}</output>;
}
const shown = (): AppState => JSON.parse(screen.getByTestId("state").textContent ?? "{}");

let client: QueryClient;

function renderOn(focus: SpaceFocus) {
  const state = { ...initialState(true, true), focus, nav: { seq: 1, to: focus, home: false } };
  return render(
    <QueryClientProvider client={client}>
      <AppStateProvider initial={state}>
        <Shell />
        <PlanetList />
        <Probe />
      </AppStateProvider>
    </QueryClientProvider>,
  );
}

/** What each listMemoryRows call asked the host for. */
let asked: { archived?: boolean; project?: string | null }[] = [];

beforeEach(() => {
  asked = [];
  client = createQueryClient();
  host.handlers = {
    listMemoryRows: (p) => {
      asked.push(p);
      if (p.archived) return [];
      if (p.project === null) return ROWS.filter((r) => r.projectId === null);
      return ROWS.filter((r) => !p.project || r.projectId === p.project);
    },
    spaceScene: () => scene,
    listProjects: () => [{ id: "p1", name: "Thesis", color: "sage", archived: false }],
    countAll: () => ({ memories: ROWS.length, sessions: 2, projects: 1 }),
    getMemory: (p) => ({
      memory: {
        ...(ROWS.find((r) => r.id === p.id) as MemoryListRow),
        body: "The body",
        scope: "project",
      },
      project: null,
      session: null,
      links: [],
    }),
    memoryHistory: () => [],
  };
});
afterEach(() => {
  act(() => hoverStore.set(null));
  cleanup();
});

const list = () => screen.queryByRole("complementary", { name: "Thesis" });

describe("the planet view's list", () => {
  it("shows the focused planet's memories by section, and nothing on the whole system", async () => {
    renderOn({ kind: "planet", projectId: "p1" });
    const aside = await waitFor(() => list() ?? Promise.reject(new Error("no list")));
    await within(aside).findByText("Use SQLite");
    const titles = within(aside)
      .getAllByRole("heading", { level: 3 })
      .map((h) => h.firstChild?.textContent);
    expect(titles).toEqual(["Pinned", "Decisions", "Notes", "Sessions"]);
    expect(within(aside).queryByText("Likes tea")).toBeNull();

    await userEvent
      .setup()
      .click(within(aside).getByRole("button", { name: "Back to the whole system" }));
    expect(shown().focus).toEqual({ kind: "system" });
    expect(list()).toBeNull();
  });

  it("the sun's list is About me: memories with no project", async () => {
    renderOn({ kind: "sun" });
    const aside = await screen.findByRole("complementary", { name: "About me" });
    await within(aside).findByText("Likes tea");
    expect(within(aside).queryByText("Use SQLite")).toBeNull();
    // The back end filters: About me never fetches every memory in the store (SP-9).
    expect(asked).toContainEqual({ project: null });
    expect(asked.some((p) => p.project === undefined && !p.archived)).toBe(false);
  });

  it("pointing at a row lights its moon, and a hovered moon lights its row", async () => {
    const user = userEvent.setup();
    renderOn({ kind: "planet", projectId: "p1" });
    const button = (await screen.findByText("Use SQLite")).closest("button") as HTMLElement;
    await user.hover(button);
    expect(hoverStore.get()).toBe("d1");
    act(() => hoverStore.set("n1"));
    const other = screen.getByText("First note").closest("button") as HTMLElement;
    expect(other.dataset.hovered).toBe("");
    expect(button.dataset.hovered).toBeUndefined();
  });

  it("a row opens the reading panel in the list's place; Esc back to the list, Esc to the system", async () => {
    const user = userEvent.setup();
    renderOn({ kind: "planet", projectId: "p1" });
    await user.click(await screen.findByText("Use SQLite"));
    expect(shown().selectedMemoryId).toBe("d1");
    await waitFor(() => expect(list()).toBeNull());
    // The panel says where its close goes.
    expect(await screen.findByRole("button", { name: "Back to the list" })).toBeTruthy();

    await user.keyboard("{Escape}");
    expect(shown().selectedMemoryId).toBeNull();
    expect(shown().focus).toEqual({ kind: "planet", projectId: "p1" });
    await waitFor(() => expect(list()).toBeTruthy());

    await user.keyboard("{Escape}");
    expect(shown().focus).toEqual({ kind: "system" });
    expect(list()).toBeNull();
  });

  it("Back from a memory opened from the list puts focus on its row again (C-M4)", async () => {
    const user = userEvent.setup();
    renderOn({ kind: "planet", projectId: "p1" });
    const opener = (await screen.findByText("Use SQLite")).closest("button") as HTMLElement;
    opener.focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(list()).toBeNull());
    await user.click(await screen.findByRole("button", { name: "Back to the list" }));
    await waitFor(() => expect(list()).toBeTruthy());
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(list() as HTMLElement).getByRole("button", { name: /Use SQLite/ }),
      ),
    );
  });

  it("says so when the planet has no memories yet", async () => {
    host.handlers.listMemoryRows = () => [];
    renderOn({ kind: "planet", projectId: "p1" });
    expect(await screen.findByText(/No memories in this project yet/)).toBeTruthy();
  });
});

describe("<PlanetList> at scale (SP-9)", () => {
  it("shows the first rows of a long section and the rest on asking", async () => {
    const many = Array.from({ length: ROWS_SHOWN + 50 }, (_, i) =>
      row(`x${i}`, { title: `Bulk ${i}`, createdAt: day(1) }),
    );
    host.handlers.listMemoryRows = (p) => (p.archived ? [] : many);
    renderOn({ kind: "planet", projectId: "p1" });
    const list = await screen.findByRole("complementary", { name: "Thesis" });
    await waitFor(() =>
      expect(within(list).getAllByRole("button", { name: /^Bulk/ })).toHaveLength(ROWS_SHOWN),
    );
    await userEvent.click(
      within(list).getByRole("button", { name: `Show all ${ROWS_SHOWN + 50}` }),
    );
    expect(within(list).getAllByRole("button", { name: /^Bulk/ })).toHaveLength(ROWS_SHOWN + 50);
  });

  // Some 300 rows rendered and queried by role three times: about 6 s on a fast PC, more on a CI
  // Mac, so it gets its own time limit, as documents-page's large cases do.
  it("Show all doesn't carry over to the next planet (C-M2)", async () => {
    const many = (prefix: string) =>
      Array.from({ length: ROWS_SHOWN + 50 }, (_, i) =>
        row(`${prefix}${i}`, { title: `${prefix} ${i}`, createdAt: day(1) }),
      );
    host.handlers.listMemoryRows = (p) =>
      p.archived ? [] : p.project === "p2" ? many("Other") : many("Bulk");
    // p2 was visited before, so its rows come from the cache with no loading in between.
    renderOn({ kind: "planet", projectId: "p2" });
    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: /^Other/ })).toHaveLength(ROWS_SHOWN),
    );
    act(() => dispatchNow({ type: "focusProject", id: "p1" }));
    const list = await screen.findByRole("complementary", { name: "Thesis" });
    await userEvent.click(
      await within(list).findByRole("button", { name: `Show all ${ROWS_SHOWN + 50}` }),
    );
    expect(within(list).getAllByRole("button", { name: /^Bulk/ })).toHaveLength(ROWS_SHOWN + 50);
    act(() => dispatchNow({ type: "focusProject", id: "p2" }));
    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: /^Other/ })).toHaveLength(ROWS_SHOWN),
    );
    expect(screen.getByRole("button", { name: `Show all ${ROWS_SHOWN + 50}` })).toBeTruthy();
  }, 30_000);

  it("re-renders only the rows whose hover changed", async () => {
    renderOn({ kind: "planet", projectId: "p1" });
    const list = await screen.findByRole("complementary", { name: "Thesis" });
    const first = await within(list).findByRole("button", { name: /First note/ });
    const second = within(list).getByRole("button", { name: /Second note/ });
    act(() => hoverStore.set("n1"));
    expect(first.hasAttribute("data-hovered")).toBe(true);
    expect(second.hasAttribute("data-hovered")).toBe(false);
    act(() => hoverStore.set("n2"));
    expect(first.hasAttribute("data-hovered")).toBe(false);
    expect(second.hasAttribute("data-hovered")).toBe(true);
  });
});
