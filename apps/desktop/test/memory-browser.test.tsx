import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { MemoryListRow } from "@kepler/backend/protocol";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
import { ReadingPanel } from "../src/renderer/src/panel/ReadingPanel";
import { ABOUT_ME } from "../src/renderer/src/sheets/BulkBar";
import { MemoryBrowser } from "../src/renderer/src/sheets/MemoryBrowser";
import { Toast } from "../src/renderer/src/shell/Toast";
import { useShortcuts } from "../src/renderer/src/shell/useShortcuts";
import { AppStateProvider } from "../src/renderer/src/state/AppStateProvider";
import { type AppState, initialState, useAppState } from "../src/renderer/src/state/app-state";

const T0 = Date.parse("2026-12-01T10:00:00.000Z");

function row(id: string, over: Partial<MemoryListRow> = {}): MemoryListRow {
  return {
    id,
    title: `Memory ${id}`,
    snippet: `About ${id}`,
    kind: "note",
    projectId: null,
    source: "user",
    sessionId: null,
    pinned: false,
    archived: false,
    createdAt: new Date(T0).toISOString(),
    updatedAt: new Date(T0).toISOString(),
    ...over,
  };
}

const PROJECTS = [
  { id: "p1", name: "Thesis", color: "slate-blue", archived: false },
  { id: "p2", name: "Quán", color: "sage", archived: false },
];

/** What the host answers: active rows, archived rows and the projects. */
function serve(active: MemoryListRow[], archived: MemoryListRow[] = []) {
  host.handlers = {
    listMemoryRows: (p) => (p.archived ? archived : active),
    listProjects: () => PROJECTS,
    updateMemory: (p) => row(p.id as string),
    updateSession: (p) => ({ session: { id: p.id, title: "A session", projectId: p.project } }),
    archiveMemory: (p) => row(p.id as string, { archived: true }),
    restoreMemory: (p) => row(p.id as string),
    mergeMemories: (p) => row(p.keep as string),
    deleteMemoryForever: (p) => ({ id: p.id }),
    getMemory: (p) => ({
      memory: { ...row(p.id as string), body: "The body", scope: "general" },
      project: null,
      session: null,
      links: [],
    }),
    memoryHistory: () => [],
    countAll: () => ({ memories: active.length, sessions: 0, projects: 0 }),
  };
}

function Probe() {
  const [state] = useAppState();
  return <output data-testid="state">{JSON.stringify(state)}</output>;
}
function Shortcuts() {
  useShortcuts();
  return null;
}
const called = (method: string) => host.calls.filter((c) => c.method === method);
const shown = (): AppState => JSON.parse(screen.getByTestId("state").textContent ?? "{}");

let client: QueryClient;

/**
 * The Records pane the way a project's Knowledge tab holds it: in a sized flex container. About me
 * unless a project is given. `withPanel` adds the reading panel and the window's shortcuts, which
 * the pane works with once a memory is opened.
 */
function renderBrowser(
  props: { project?: string; ids?: readonly string[] } = {},
  over: Partial<AppState> = {},
  withPanel = false,
) {
  const tree = (project: string, ids?: readonly string[]) => (
    <QueryClientProvider client={client}>
      <AppStateProvider initial={{ ...initialState(true, true), ...over }}>
        <div style={{ display: "flex", flexDirection: "column", height: 600 }}>
          <MemoryBrowser project={project} ids={ids} />
        </div>
        {withPanel && (
          <>
            <ReadingPanel />
            <Shortcuts />
          </>
        )}
        <Toast />
        <Probe />
      </AppStateProvider>
    </QueryClientProvider>
  );
  const view = render(tree(props.project ?? ABOUT_ME, props.ids));
  return {
    ...view,
    /** The same tree with another scope, as when the person opens another project. */
    scope: (project: string, ids?: readonly string[]) => view.rerender(tree(project, ids)),
  };
}

beforeEach(() => {
  host.calls = [];
  client = createQueryClient();
});
afterEach(cleanup);

/** Project p1's memories, and others that must never show in it. */
const P1 = [
  row("a", { title: "Allergic to peanuts", kind: "fact", pinned: true, projectId: "p1" }),
  row("b", { title: "Chapter two outline", kind: "decision", projectId: "p1" }),
  row("c", { title: "Phở at Bát Đàn", kind: "note", projectId: "p1" }),
];
const ELSEWHERE = [
  row("q", { title: "Quán opening hours", projectId: "p2" }),
  row("n", { title: "Nobody's memory", projectId: null }),
];

describe("the Records pane (a project's memories, scoped)", () => {
  it("bounds the visible records, pages by keyboard and clears selections between pages", async () => {
    serve(Array.from({ length: 4001 }, (_, i) => row(String(i))));
    renderBrowser();
    const list = await screen.findByRole("listbox", { name: "All records" });
    const count = () => list.querySelectorAll("[data-id]").length;
    await waitFor(() => expect(count()).toBe(200));
    const first = list.querySelector("[data-id]");
    fireEvent.click(first as Element, { ctrlKey: true });
    expect(list.querySelector('[aria-checked="true"]')).toBeTruthy();
    fireEvent.keyDown(list, { key: "PageDown" });
    expect(screen.getByText("201–400 / 4001")).toBeTruthy();
    expect(list.contains(first)).toBe(false);
    expect(list.querySelector('[aria-checked="true"]')).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Previous" }));
    expect(screen.getByText("1–200 / 4001")).toBeTruthy();
  });
  it("lists only the project's memories, with its views and kinds counted, and no global places", async () => {
    serve([...P1, ...ELSEWHERE], [row("z", { archived: true, projectId: "p1" })]);
    renderBrowser({ project: "p1" });
    const views = await screen.findByRole("listbox", { name: "Views" });
    const option = (name: RegExp) => within(views).getByRole("option", { name });
    expect(await within(views).findByRole("option", { name: /Archived\s*1/ })).toBeTruthy();
    expect(option(/All records\s*3/).getAttribute("aria-selected")).toBe("true");
    expect(option(/Always in the briefing\s*1/)).toBeTruthy();
    expect(option(/Fact\s*1/)).toBeTruthy();
    expect(option(/Decision\s*1/)).toBeTruthy();
    expect(option(/Note\s*1/)).toBeTruthy();
    // Nothing of another project, About me or the project list is offered.
    expect(within(views).queryByRole("group", { name: "Projects" })).toBeNull();
    expect(within(views).queryByRole("option", { name: /About me|Thesis|Quán/ })).toBeNull();
    const list = screen.getByRole("listbox", { name: "All records" });
    expect(within(list).getAllByRole("option")).toHaveLength(3);
    expect(within(list).queryByText("Quán opening hours")).toBeNull();
    expect(within(list).queryByText("Nobody's memory")).toBeNull();
    // The first record of the view is read on the right (the fake host titles it by id).
    const memory = screen.getByRole("article", { name: "Memory" });
    expect(await within(memory).findByRole("heading", { name: "Memory b" })).toBeTruthy();
    // The pane brings no page of its own: no sheet, no heading, no close button.
    expect(screen.queryByRole("main")).toBeNull();
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Close/ })).toBeNull();
    // It asks the host for the project's memories only, active and archived.
    expect(called("listMemoryRows").map((c) => c.params)).toEqual(
      expect.arrayContaining([{ project: "p1" }, { archived: true, project: "p1" }]),
    );
  });

  it("About me is the memories that belong to no project", async () => {
    serve(
      [...P1, ...ELSEWHERE],
      [row("z", { archived: true }), row("y", { archived: true, projectId: "p1" })],
    );
    renderBrowser({ project: ABOUT_ME });
    const list = await screen.findByRole("listbox", { name: "All records" });
    expect(await within(list).findByRole("option", { name: /Nobody's memory/ })).toBeTruthy();
    expect(within(list).getAllByRole("option")).toHaveLength(1);
    expect(called("listMemoryRows").map((c) => c.params)).toEqual(
      expect.arrayContaining([{ project: null }, { archived: true, project: null }]),
    );
    expect(await screen.findByRole("option", { name: /Archived\s*1/ })).toBeTruthy();
  });

  it("ids narrow it to those memories, archived ones included", async () => {
    serve(
      [...P1, ...ELSEWHERE],
      [row("z", { title: "Old plan", archived: true, projectId: "p1" })],
    );
    const user = userEvent.setup();
    renderBrowser({ project: "p1", ids: ["b", "z"] });
    const views = await screen.findByRole("listbox", { name: "Views" });
    expect(await within(views).findByRole("option", { name: /All records\s*1/ })).toBeTruthy();
    expect(within(views).getByRole("option", { name: /Archived\s*1/ })).toBeTruthy();
    const list = screen.getByRole("listbox", { name: "All records" });
    expect(within(list).getByRole("option", { name: /Chapter two outline/ })).toBeTruthy();
    expect(within(list).queryByText("Allergic to peanuts")).toBeNull();
    await user.click(within(views).getByRole("option", { name: /Archived/ }));
    const archived = await screen.findByRole("listbox", { name: "Archived" });
    expect(within(archived).getByRole("option", { name: /Old plan/ })).toBeTruthy();
  });

  it("a section of archived memories only opens on them", async () => {
    serve(P1, [row("z", { title: "Old plan", archived: true, projectId: "p1" })]);
    renderBrowser({ project: "p1", ids: ["z"] });
    const archived = await screen.findByRole("listbox", { name: "Archived" });
    expect(await within(archived).findByRole("option", { name: /Old plan/ })).toBeTruthy();
    const reader = screen.getByRole("article", { name: "Memory" });
    expect(await within(reader).findByRole("button", { name: "Restore" })).toBeTruthy();
  });

  it("a new array of the same ids changes nothing; other ids change the list", async () => {
    serve(P1);
    const view = renderBrowser({ project: "p1", ids: ["a", "b"] });
    const list = await screen.findByRole("listbox", { name: "All records" });
    await within(list).findByRole("option", { name: /Chapter two outline/ });
    const user = userEvent.setup();
    await user.click(within(list).getByRole("option", { name: /Allergic to peanuts/ }));
    view.scope("p1", ["a", "b"]);
    // The chosen row stays chosen: nothing was reset by the caller's new array.
    expect(within(list).getAllByRole("option")).toHaveLength(2);
    expect(
      within(list)
        .getByRole("option", { name: /Allergic to peanuts/ })
        .getAttribute("aria-selected"),
    ).toBe("true");
    view.scope("p1", ["c"]);
    await waitFor(() => expect(within(list).getAllByRole("option")).toHaveLength(1));
    expect(within(list).getByRole("option", { name: /Phở at Bát Đàn/ })).toBeTruthy();
  });

  it("another project starts afresh: its own memories, an empty search", async () => {
    serve([...P1, ...ELSEWHERE]);
    const user = userEvent.setup();
    const view = renderBrowser({ project: "p1" });
    await user.type(await screen.findByRole("searchbox", { name: "Search records" }), "chapter");
    await screen.findByRole("listbox", { name: "Search results" });
    view.scope("p2");
    const list = await screen.findByRole("listbox", { name: "All records" });
    expect(await within(list).findByRole("option", { name: /Quán opening hours/ })).toBeTruthy();
    expect(
      (screen.getByRole("searchbox", { name: "Search records" }) as HTMLInputElement).value,
    ).toBe("");
  });

  it("fills the flex container it is put in, and keeps its own keys inside it", () => {
    serve(P1);
    renderBrowser({ project: "p1" });
    const pane = screen.getByRole("region", { name: "Records" });
    expect(pane.parentElement?.style.display).toBe("flex");
    const css = readFileSync(resolve("src/renderer/src/sheets/MemoryBrowser.module.css"), "utf8");
    expect(css).toMatch(/\.records \{[^}]*flex: 1 1 auto[^}]*min-height: 0/s);
  });

  it("doesn't take the keyboard focus when it appears", async () => {
    serve(P1);
    renderBrowser({ project: "p1" });
    await screen.findByRole("option", { name: /Chapter two outline/ });
    expect(document.activeElement).toBe(document.body);
  });

  it("shows no memory-wide places: a project's pane has no Projects group even with many projects", async () => {
    serve(P1);
    renderBrowser({ project: "p1" });
    const views = await screen.findByRole("listbox", { name: "Views" });
    await within(views).findByRole("option", { name: /All records/ });
    expect(within(views).queryByText("Projects")).toBeNull();
  });

  it("shows the linked memories' titles with their project and opens them in the reading panel", async () => {
    serve([...P1, ...ELSEWHERE]);
    const base = host.handlers.getMemory;
    host.handlers.getMemory = (p) => ({
      ...(base?.(p) as object),
      links: [
        { type: "memory", id: "q", kind: "related", direction: "out", title: "Quán opening hours" },
        {
          type: "session",
          id: "s",
          kind: "derived_from",
          direction: "out",
          title: "Trip planning",
        },
      ],
    });
    renderBrowser({ project: "p1" });
    const reader = within(await screen.findByRole("article", { name: "Memory" }));
    // The linked memory belongs to another project than the one browsed: its name still comes.
    const target = await reader.findByRole("button", {
      name: "Quán opening hours, Quán, Related",
    });
    expect(target.querySelector("[data-project-icon]")).toBeTruthy();
    expect(reader.getByRole("button", { name: "Trip planning, Derived from" })).toBeTruthy();
    await userEvent.setup().click(target);
    expect(shown().selectedMemoryId).toBe("q");
  });

  it("Edit opens the chosen memory in the reading panel's editor", async () => {
    serve(P1);
    const user = userEvent.setup();
    renderBrowser({ project: "p1" });
    const list = await screen.findByRole("listbox", { name: "All records" });
    await user.click(await within(list).findByRole("option", { name: /Phở at Bát Đàn/ }));
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    expect(shown().selectedMemoryId).toBe("c");
    // Edit opens the editor, not the reading view (UI-24).
    expect(shown().editing).toBe("existing");
  });

  it("the reader writes a month's name with its capital, and says when it can't open a memory (UI-33, UI-34)", async () => {
    serve(P1);
    const old = new Date(Date.now() - 60 * 86_400_000).toISOString();
    const base = host.handlers.getMemory;
    host.handlers.getMemory = (p) => {
      if (p.id === "a") throw new Error("gone");
      const detail = base?.(p) as { memory: Record<string, unknown> };
      return { ...detail, memory: { ...detail.memory, createdAt: old, updatedAt: old } };
    };
    const user = userEvent.setup();
    renderBrowser({ project: "p1" });
    const reader = screen.getByRole("article", { name: "Memory" });
    const saved = (await within(reader).findByText("Saved by")).nextElementSibling;
    expect(saved?.textContent).toMatch(/, [A-Z][a-z]+ \d+$/);
    await user.click(await screen.findByRole("option", { name: /Allergic to peanuts/ }));
    expect(await within(reader).findByText(/Couldn't open this memory/)).toBeTruthy();
  });

  it("names a view that is no longer in the list instead of leaving the heading blank (UI-35)", async () => {
    serve([row("a", { kind: "fact", projectId: "p1" })]);
    const user = userEvent.setup();
    renderBrowser({ project: "p1" });
    const views = await screen.findByRole("listbox", { name: "Views" });
    await user.click(await within(views).findByRole("option", { name: /Fact/ }));
    expect(await screen.findByRole("heading", { name: "Fact" })).toBeTruthy();
    // The kind empties (the memory is archived elsewhere): the heading keeps a name.
    serve([], []);
    await act(() => client.invalidateQueries());
    expect(await screen.findByRole("heading", { name: "Fact" })).toBeTruthy();
  });

  it("search filters the project's records by their words", async () => {
    serve([...P1, ...ELSEWHERE]);
    const user = userEvent.setup();
    renderBrowser({ project: "p1" });
    await user.type(await screen.findByRole("searchbox", { name: "Search records" }), "chapter");
    const results = await screen.findByRole("listbox", { name: "Search results" });
    expect(within(results).getByText("Chapter two outline")).toBeTruthy();
    expect(within(results).queryByText("Allergic to peanuts")).toBeNull();
  });

  it("search asks the host for meaning too, inside the project, and ranks by it", async () => {
    serve(P1);
    // The body holds the word, not the title or the snippet: only the host's search finds it.
    host.handlers.search = () => [
      { type: "memory", id: "c", title: "Phở at Bát Đàn", score: 2 },
      { type: "memory", id: "a", title: "Allergic to peanuts", score: 1 },
    ];
    const user = userEvent.setup();
    renderBrowser({ project: "p1" });
    await user.type(await screen.findByRole("searchbox", { name: "Search records" }), "noodles");
    await waitFor(() => expect(called("search").length).toBeGreaterThan(0));
    expect(called("search").at(-1)?.params).toMatchObject({
      query: "noodles",
      limit: 50,
      project: "p1",
    });
    const results = await screen.findByRole("listbox", { name: "Search results" });
    await waitFor(() => expect(within(results).getAllByRole("option")).toHaveLength(2));
    // One list, best match first: not grouped by kind.
    expect(
      within(results)
        .getAllByRole("option")
        .map((o) => o.textContent?.slice(0, 5)),
    ).toEqual(["Phở a", "Aller"]);
  });

  it("About me's search isn't narrowed to a project", async () => {
    serve([row("n", { title: "Nobody's memory" })]);
    const user = userEvent.setup();
    renderBrowser({ project: ABOUT_ME });
    await user.type(await screen.findByRole("searchbox", { name: "Search records" }), "nobody");
    await waitFor(() => expect(called("search").length).toBeGreaterThan(0));
    expect(called("search").at(-1)?.params).not.toHaveProperty("project");
  });

  it("searches memories only, and in Archived finds archived ones by their words (UI-13)", async () => {
    serve(
      [row("a", { title: "Kiwi jam", pinned: true })],
      [row("z", { title: "Kiwi farm", archived: true })],
    );
    // The host ranks an active memory first; Archived must not lose its own to it.
    host.handlers.search = () => [{ type: "memory", id: "a", title: "Kiwi jam", score: 1 }];
    const user = userEvent.setup();
    renderBrowser();
    const views = await screen.findByRole("listbox", { name: "Views" });
    await user.click(await within(views).findByRole("option", { name: /Archived/ }));
    await screen.findByRole("option", { name: /Kiwi farm/ });
    await user.type(screen.getByRole("searchbox", { name: "Search records" }), "kiwi");
    const results = await screen.findByRole("listbox", { name: "Search results" });
    expect(within(results).getByRole("option", { name: /Kiwi farm/ })).toBeTruthy();
    expect(called("search")).toHaveLength(0);

    await user.click(within(views).getByRole("option", { name: /All records/ }));
    const field = screen.getByRole("searchbox", { name: "Search records" });
    await user.clear(field);
    await user.type(field, "kiwi");
    await waitFor(() => expect(called("search").length).toBeGreaterThan(0));
    expect(called("search").at(-1)?.params).toMatchObject({ query: "kiwi", limit: 50 });
    expect(called("search").at(-1)?.params.kinds).toBeDefined();
  });

  it("Esc clears the search field first; the window keeps what it had", async () => {
    serve([row("a", { title: "Latte", pinned: true })]);
    const user = userEvent.setup();
    renderBrowser({}, {}, true);
    await screen.findByRole("option", { name: /Latte/ });
    const field = screen.getByRole("searchbox", { name: "Search records" }) as HTMLInputElement;
    await user.type(field, "co");
    await user.keyboard("{Escape}");
    expect(field.value).toBe("");
    expect(shown().sheet).toBeNull();
  });

  it("with the reading panel open the sheet makes room for it, and gives it back", async () => {
    serve([row("a", { title: "Latte", pinned: true })]);
    const room = () => document.documentElement.style.getPropertyValue("--panel-room");
    renderBrowser({}, { selectedMemoryId: "a" }, true);
    await screen.findByRole("option", { name: /Latte/ });
    // The panel's width (fitted to leave a whole sheet beside it): it is flush, with no margin.
    expect(room()).toBe("420px");
    act(() => {
      fireEvent.keyDown(window, { key: "Escape" });
    });
    expect(room()).toBe("");
    const css = readFileSync(resolve("src/renderer/src/shell/Stage.module.css"), "utf8");
    expect(css).toMatch(/\.area \{[^}]*var\(--panel-room/s);
  });

  it("ArrowRight never moves the keys to a reader that isn't shown (UI-15)", async () => {
    serve(["a", "b", "c"].map((id) => row(id, { title: `T ${id}`, pinned: true })));
    const user = userEvent.setup();
    // The panel is open: the List has places and memories, no reader.
    renderBrowser({}, { selectedMemoryId: "a" });
    const list = await screen.findByRole("listbox", { name: "All records" });
    await within(list).findByRole("option", { name: /T a/ });
    list.focus();
    await user.keyboard("{ArrowRight}{ArrowDown}");
    expect(within(list).getByRole("option", { name: /T b/ }).getAttribute("aria-selected")).toBe(
      "true",
    );
  });

  it("the panel takes the focus as it opens and gives it back when it closes (UI-27)", async () => {
    serve([row("a", { title: "Latte", pinned: true })]);
    const user = userEvent.setup();
    renderBrowser({}, {}, true);
    await screen.findByRole("option", { name: /Latte/ });
    const list = screen.getByRole("listbox", { name: "All records" });
    list.focus();
    await user.keyboard("{Enter}");
    const panel = await screen.findByRole("complementary", { name: "Memory" });
    expect(panel.contains(document.activeElement)).toBe(true);
    await user.keyboard("{Escape}");
    expect(shown().selectedMemoryId).toBeNull();
    expect(document.activeElement).toBe(list);
  });

  it("a click chooses a memory; a double click opens it in the reading panel", async () => {
    serve([row("a", { title: "Latte", pinned: true }), row("b", { title: "Mocha", pinned: true })]);
    const user = userEvent.setup();
    renderBrowser({}, {}, true);
    const mocha = await screen.findByRole("option", { name: /Mocha/ });
    await user.click(mocha);
    expect(mocha.getAttribute("aria-selected")).toBe("true");
    expect(shown().selectedMemoryId).toBeNull();
    await user.dblClick(mocha);
    expect(shown().selectedMemoryId).toBe("b");
    expect((await screen.findAllByText("The body")).length).toBeGreaterThan(0);
  });

  describe("the listboxes name their active option (C-I1)", () => {
    const active = (box: HTMLElement) => {
      const id = box.getAttribute("aria-activedescendant");
      return id ? document.getElementById(id) : null;
    };

    it("the arrows move aria-activedescendant with the selection, in both listboxes", async () => {
      serve([
        row("a", { title: "Latte", pinned: true }),
        row("b", { title: "Mocha", pinned: true }),
        row("c", { title: "Flat white", pinned: true }),
      ]);
      const user = userEvent.setup();
      renderBrowser({}, {}, true);
      const list = await screen.findByRole("listbox", { name: "All records" });
      await within(list).findByRole("option", { name: /Mocha/ });
      list.focus();
      await waitFor(() => expect(active(list)?.textContent).toMatch(/Latte/));
      await user.keyboard("{ArrowDown}");
      expect(active(list)?.textContent).toMatch(/Mocha/);
      expect(active(list)?.getAttribute("aria-selected")).toBe("true");

      const places = screen.getByRole("listbox", { name: "Views" });
      places.focus();
      expect(active(places)?.textContent).toMatch(/All records/);
      await user.keyboard("{ArrowDown}");
      expect(active(places)?.getAttribute("aria-selected")).toBe("true");
      expect(active(places)?.textContent).not.toMatch(/All records/);
    });

    it("a click on an option focuses its listbox, so click then arrows keeps one row marked", async () => {
      serve([
        row("a", { title: "Latte", pinned: true }),
        row("b", { title: "Mocha", pinned: true }),
        row("c", { title: "Flat white", pinned: true }),
      ]);
      const user = userEvent.setup();
      renderBrowser({}, {}, true);
      const list = await screen.findByRole("listbox", { name: "All records" });
      const latte = await within(list).findByRole("option", { name: /Latte/ });
      await user.click(latte);
      expect(document.activeElement).toBe(list);
      await user.keyboard("{ArrowDown}{ArrowDown}");
      // DOM focus stays on the listbox; the selected row is the one it names.
      expect(document.activeElement).toBe(list);
      const selected = within(list)
        .getAllByRole("option")
        .filter((o) => o.getAttribute("aria-selected") === "true");
      expect(selected.map((o) => o.textContent)).toEqual([expect.stringMatching(/Flat white/)]);
      expect(active(list)).toBe(selected[0]);

      const places = screen.getByRole("listbox", { name: "Views" });
      await user.click(within(places).getByRole("option", { name: /All records/ }));
      expect(document.activeElement).toBe(places);
    });
  });

  describe("ticking several and acting on them", () => {
    const ctrlClick = async (user: ReturnType<typeof userEvent.setup>, name: RegExp) => {
      await user.keyboard("{Control>}");
      await user.click(await screen.findByRole("option", { name }));
      await user.keyboard("{/Control}");
    };

    it("Ctrl-click ticks, and Move to project is one bulk with one Undo", async () => {
      serve([
        row("a", { title: "Latte" }),
        row("b", { title: "Mocha" }),
        row("c", { title: "Tea" }),
      ]);
      const user = userEvent.setup();
      renderBrowser();
      await ctrlClick(user, /Latte/);
      await ctrlClick(user, /Mocha/);
      expect(screen.getByRole("option", { name: /Latte/ }).getAttribute("aria-checked")).toBe(
        "true",
      );
      const bar = screen.getByRole("region", { name: "Bulk actions" });
      expect(within(bar).getByText("2 selected")).toBeTruthy();
      await user.selectOptions(within(bar).getByLabelText("Move to project"), "p1");
      await waitFor(() => expect(called("updateMemory")).toHaveLength(2));
      expect(called("updateMemory").map((c) => c.params)).toEqual([
        { id: "a", project: "p1" },
        { id: "b", project: "p1" },
      ]);
      await waitFor(() =>
        expect(screen.getByRole("status", { name: "Undo" }).textContent).toContain(
          "Moved 2 memories",
        ),
      );
      expect(screen.queryByRole("region", { name: "Bulk actions" })).toBeNull();
    });

    it("a long bulk says how far it is and can't be started twice (UI-20)", async () => {
      serve(["a", "b", "c"].map((id) => row(id, { title: `T ${id}` })));
      let open: () => void = () => {};
      const gate = new Promise<void>((r) => {
        open = r;
      });
      host.handlers.archiveMemory = async (p) => {
        await gate;
        return row(p.id as string, { archived: true });
      };
      const user = userEvent.setup();
      renderBrowser();
      await screen.findByRole("option", { name: /T a/ });
      screen.getByRole("listbox", { name: "All records" }).focus();
      await user.keyboard("{Control>}a{/Control}");
      const bar = screen.getByRole("region", { name: "Bulk actions" });
      const archive = within(bar).getByRole("button", { name: "Archive" });
      fireEvent.click(archive);
      fireEvent.click(archive);
      expect(await screen.findByText("Archiving 0 of 3…")).toBeTruthy();
      act(() => open());
      await waitFor(() => expect(called("archiveMemory")).toHaveLength(3));
      await waitFor(() =>
        expect(screen.getByRole("status", { name: "Undo" }).textContent).toContain(
          "Archived 3 memories",
        ),
      );
      // The second click started nothing.
      expect(called("archiveMemory")).toHaveLength(3);
    });

    it("Shift-click ticks a range; Esc lets the ticks go before anything else", async () => {
      serve(["a", "b", "c", "d"].map((id) => row(id, { title: `T ${id}` })));
      const user = userEvent.setup();
      renderBrowser({}, {}, true);
      await ctrlClick(user, /T a/);
      await user.keyboard("{Shift>}");
      await user.click(screen.getByRole("option", { name: /T c/ }));
      await user.keyboard("{/Shift}");
      expect(screen.getByText("3 selected")).toBeTruthy();
      expect(screen.getByRole("option", { name: /T d/ }).getAttribute("aria-checked")).toBe(
        "false",
      );
      screen.getByRole("listbox", { name: "All records" }).focus();
      await user.keyboard("{Escape}");
      expect(screen.queryByRole("region", { name: "Bulk actions" })).toBeNull();
    });

    it("keys: Space ticks, Shift-arrows extend, Ctrl+A ticks every row shown", async () => {
      serve(["a", "b", "c"].map((id) => row(id, { title: `T ${id}` })));
      const user = userEvent.setup();
      renderBrowser();
      await screen.findByRole("option", { name: /T a/ });
      screen.getByRole("listbox", { name: "All records" }).focus();
      await user.keyboard(" ");
      expect(screen.getByText("1 selected")).toBeTruthy();
      await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
      expect(screen.getByText("2 selected")).toBeTruthy();
      await user.keyboard("{Control>}a{/Control}");
      expect(screen.getByText("3 selected")).toBeTruthy();
    });

    it("Move to project moves a session summary through its session, never as the summary alone (UI-51)", async () => {
      serve([
        row("a", { title: "Latte" }),
        row("s", { title: "Planning the café", kind: "session_summary", sessionId: "s1" }),
      ]);
      const user = userEvent.setup();
      host.handlers.getSession = () => ({
        session: { id: "s1", title: "Planning the café", projectId: null },
        summary: { id: "s", projectId: null },
        memories: [],
      });
      renderBrowser();
      await ctrlClick(user, /Latte/);
      await ctrlClick(user, /Planning the café/);
      const bar = screen.getByRole("region", { name: "Bulk actions" });
      await user.selectOptions(within(bar).getByLabelText("Move to project"), "p1");
      await waitFor(() => expect(called("updateSession")).toHaveLength(1));
      expect(called("updateSession")[0]?.params).toEqual({ id: "s1", project: "p1" });
      expect(called("updateMemory").map((c) => c.params)).toEqual([{ id: "a", project: "p1" }]);
      // The undo puts the session back the same way.
      const toast = await screen.findByRole("status", { name: "Undo" });
      await user.click(within(toast).getByRole("button", { name: "Undo" }));
      await waitFor(() => expect(called("updateSession")).toHaveLength(2));
      expect(called("updateSession")[1]?.params).toEqual({ id: "s1", project: null });
      expect(called("updateMemory").every((c) => c.params.id === "a")).toBe(true);
    });

    it("a session summary's move says what else moved, and its undo puts each memory back where it was (UI-51)", async () => {
      // Session s1 sits in no project; x came from it but lives in Quán, y and the summary follow
      // the session, and `m` is selected as well as the summary and lives in Quán too.
      const where: Record<string, string | null> = { s: null, x: "p2", y: null, m: "p2" };
      const memory = (id: string) => ({ id, projectId: where[id] ?? null });
      serve([
        row("m", { title: "Mocha", sessionId: "s1", projectId: "p2" }),
        row("s", {
          title: "Planning the café",
          kind: "session_summary",
          sessionId: "s1",
          projectId: "p2",
        }),
      ]);
      host.handlers.getSession = () => ({
        session: { id: "s1", title: "Planning the café", projectId: where.s },
        summary: memory("s"),
        memories: [memory("x"), memory("y"), memory("m")],
      });
      host.handlers.updateMemory = (p) => {
        where[p.id as string] = p.project as string | null;
        return row(p.id as string);
      };
      host.handlers.updateSession = (p) => {
        for (const id of ["s", "x", "y", "m"]) where[id] = p.project as string | null;
        return { session: { id: p.id, title: "Planning the café", projectId: p.project } };
      };
      const user = userEvent.setup();
      renderBrowser({ project: "p2" });
      await ctrlClick(user, /Mocha/);
      await ctrlClick(user, /Planning the café/);
      const bar = screen.getByRole("region", { name: "Bulk actions" });
      await user.selectOptions(within(bar).getByLabelText("Move to project"), "p1");
      // x and y moved too, though they were not selected: the toast says so.
      const toast = await screen.findByRole("status", { name: "Undo" });
      expect(
        within(toast).getByText(/Moved 2 memories to “Thesis”, and 2 more from the same session/),
      ).toBeTruthy();
      expect(where).toEqual({ s: "p1", x: "p1", y: "p1", m: "p1" });
      await user.click(within(toast).getByRole("button", { name: "Undo" }));
      await waitFor(() => expect(where).toEqual({ s: null, x: "p2", y: null, m: "p2" }));
    });

    it("an undone move of a summary leaves a memory that was already in the target where it was", async () => {
      const where: Record<string, string | null> = { s: null, z: "p1" };
      const memory = (id: string) => ({ id, projectId: where[id] ?? null });
      serve([row("s", { title: "Planning the café", kind: "session_summary", sessionId: "s1" })]);
      host.handlers.getSession = () => ({
        session: { id: "s1", title: "Planning the café", projectId: where.s },
        summary: memory("s"),
        memories: [memory("z")],
      });
      host.handlers.updateMemory = (p) => {
        where[p.id as string] = p.project as string | null;
        return row(p.id as string);
      };
      host.handlers.updateSession = (p) => {
        for (const id of ["s", "z"]) where[id] = p.project as string | null;
        return { session: { id: p.id, title: "Planning the café", projectId: p.project } };
      };
      const user = userEvent.setup();
      renderBrowser();
      await ctrlClick(user, /Planning the café/);
      const bar = screen.getByRole("region", { name: "Bulk actions" });
      await user.selectOptions(within(bar).getByLabelText("Move to project"), "p1");
      // z was in Thesis already, so only the summary moved: nothing more is claimed.
      const toast = await screen.findByRole("status", { name: "Undo" });
      expect(within(toast).queryByText(/more from the same session/)).toBeNull();
      await user.click(within(toast).getByRole("button", { name: "Undo" }));
      await waitFor(() => expect(where).toEqual({ s: null, z: "p1" }));
    });

    it("Merge is offered for exactly two, and asks which one stays", async () => {
      serve([
        row("a", { title: "Latte", updatedAt: new Date(T0).toISOString() }),
        row("b", { title: "Mocha", updatedAt: new Date(T0 + 5_000).toISOString() }),
      ]);
      const user = userEvent.setup();
      renderBrowser();
      await ctrlClick(user, /Latte/);
      expect(screen.queryByRole("button", { name: "Merge" })).toBeNull();
      await ctrlClick(user, /Mocha/);
      await user.click(screen.getByRole("button", { name: "Merge" }));
      const dialog = screen.getByRole("alertdialog");
      expect(
        within(dialog)
          .getByRole("button", { name: /Keep “Mocha”/ })
          .getAttribute("aria-pressed"),
      ).toBe("true");
      // A long title wraps in the button and is always whole in its tooltip (UI-22).
      expect(
        within(dialog)
          .getByRole("button", { name: /Keep “Latte”/ })
          .getAttribute("title"),
      ).toBe("Keep “Latte”");
      await user.click(within(dialog).getByRole("button", { name: /Keep “Latte”/ }));
      await user.click(within(dialog).getByRole("button", { name: "Merge" }));
      await waitFor(() => expect(called("mergeMemories")).toHaveLength(1));
      expect(called("mergeMemories")[0]?.params).toEqual({ keep: "a", other: "b" });
    });

    it("Archived offers Restore and Delete forever, in the bar and the reader; Delete asks first", async () => {
      serve([], [row("x", { title: "Old idea", archived: true })]);
      const user = userEvent.setup();
      renderBrowser();
      await user.click(
        within(await screen.findByRole("listbox", { name: "Views" })).getByRole("option", {
          name: /Archived/,
        }),
      );
      const reader = screen.getByRole("article", { name: "Memory" });
      expect(await within(reader).findByRole("button", { name: "Restore" })).toBeTruthy();
      expect(within(reader).queryByRole("button", { name: "Edit" })).toBeNull();
      screen.getByRole("listbox", { name: "Archived" }).focus();
      await user.keyboard("{Delete}");
      const dialog = screen.getByRole("alertdialog");
      expect(within(dialog).getByText(/Delete “Old idea” forever\?/)).toBeTruthy();
      expect(called("deleteMemoryForever")).toHaveLength(0);
      await user.click(within(dialog).getByRole("button", { name: "Delete forever" }));
      await waitFor(() => expect(called("deleteMemoryForever")).toHaveLength(1));
      expect(called("deleteMemoryForever")[0]?.params).toEqual({ id: "x" });
    });

    it("Restore brings an archived memory back from the reader and from the bulk bar", async () => {
      serve(
        [],
        [
          row("x", { title: "Old idea", archived: true }),
          row("y", { title: "Older", archived: true }),
        ],
      );
      const user = userEvent.setup();
      renderBrowser();
      const views = await screen.findByRole("listbox", { name: "Views" });
      await user.click(await within(views).findByRole("option", { name: /Archived\s*2/ }));
      const reader = screen.getByRole("article", { name: "Memory" });
      await user.click(await within(reader).findByRole("button", { name: "Restore" }));
      await waitFor(() => expect(called("restoreMemory")).toHaveLength(1));
      expect(called("restoreMemory")[0]?.params).toEqual({ id: "x" });

      const list = screen.getByRole("listbox", { name: "Archived" });
      list.focus();
      await user.keyboard("{Control>}a{/Control}");
      const bar = screen.getByRole("region", { name: "Bulk actions" });
      await user.click(within(bar).getByRole("button", { name: "Restore" }));
      await waitFor(() => expect(called("restoreMemory").length).toBeGreaterThanOrEqual(3));
      expect(called("restoreMemory").map((c) => c.params.id)).toEqual(
        expect.arrayContaining(["x", "y"]),
      );
    });
  });

  it("sorts by title, and narrows to who saved it and to pinned ones", async () => {
    serve([
      row("a", { title: "Banh mi", source: "claude-code" }),
      row("b", { title: "Apple", source: "user", pinned: true }),
      row("c", { title: "Cà phê", source: "user" }),
    ]);
    const user = userEvent.setup();
    renderBrowser();
    const list = await screen.findByRole("listbox", { name: "All records" });
    await within(list).findByRole("option", { name: /Apple/ });
    await user.click(screen.getByRole("button", { name: "Sort by" }));
    await user.click(screen.getByRole("menuitemradio", { name: "Title" }));
    // The memory rows only, not the options of the Sort and Saved by fields above them.
    const titles = () =>
      [...list.querySelectorAll<HTMLElement>("[data-id]")].map((o) => o.textContent ?? "");
    expect(titles().map((t) => t.slice(0, 5))).toEqual(["Apple", "Banh ", "Cà ph"]);
    const filters = screen.getByRole("button", { name: "Memory filters" });
    await user.click(filters);
    await user.click(screen.getByRole("menuitem", { name: "Saved by" }));
    await user.click(screen.getByRole("menuitemradio", { name: "You" }));
    expect(titles()).toHaveLength(2);
    await user.click(filters);
    await user.click(screen.getByRole("menuitemcheckbox", { name: "Pinned only" }));
    expect(titles()).toHaveLength(1);
  });
});

describe("a failed approach", () => {
  const WHY = "The native module would not load on Windows";

  it("is tagged in the list without a search, and the reader says why", async () => {
    serve([row("f", { title: "Tried the native binding", failedWhy: WHY })]);
    const base = host.handlers.getMemory;
    host.handlers.getMemory = (p) => {
      const detail = base?.(p) as { memory: Record<string, unknown> };
      return { ...detail, memory: { ...detail.memory, failedWhy: WHY } };
    };
    const user = userEvent.setup();
    renderBrowser();
    const option = await screen.findByRole("option", { name: /Tried the native binding/ });
    expect(option.textContent).toContain("Failed approach");
    await user.click(option);
    const reader = screen.getByRole("article", { name: "Memory" });
    expect(await within(reader).findByText(WHY)).toBeTruthy();
    expect(within(reader).getByText("Why it failed")).toBeTruthy();
  });

  it("an ordinary memory has no tag", async () => {
    serve([row("n", { title: "Plain note" })]);
    renderBrowser();
    const option = await screen.findByRole("option", { name: /Plain note/ });
    expect(option.textContent).not.toContain("Failed approach");
  });
});
