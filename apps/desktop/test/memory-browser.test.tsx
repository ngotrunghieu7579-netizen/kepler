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
import { MemoryBrowser } from "../src/renderer/src/sheets/MemoryBrowser";
import { Shell } from "../src/renderer/src/shell/Shell";
import { Toast } from "../src/renderer/src/shell/Toast";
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
const called = (method: string) => host.calls.filter((c) => c.method === method);
const shown = (): AppState => JSON.parse(screen.getByTestId("state").textContent ?? "{}");

let client: QueryClient;

function renderBrowser(over: Partial<AppState> = {}, withShell = false) {
  return render(
    <QueryClientProvider client={client}>
      <AppStateProvider initial={{ ...initialState(true, false), ...over }}>
        {withShell ? (
          <Shell />
        ) : (
          <>
            <MemoryBrowser />
            <Toast />
          </>
        )}
        <Probe />
      </AppStateProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  host.calls = [];
  client = createQueryClient();
});
afterEach(cleanup);

const ROWS = [
  row("a", { title: "Allergic to peanuts", kind: "fact", pinned: true }),
  row("b", { title: "Chapter two outline", kind: "decision", projectId: "p1" }),
  row("c", { title: "Phở at Bát Đàn", kind: "note", projectId: "p2" }),
];

describe("the memory browser (List sheet)", () => {
  it("opens on In every briefing, with places and kinds counted", async () => {
    serve(ROWS, [row("z", { archived: true })]);
    renderBrowser();
    const places = await screen.findByRole("listbox", { name: "Places" });
    const option = (name: RegExp) => within(places).getByRole("option", { name });
    expect(await within(places).findByRole("option", { name: /Thesis\s*1/ })).toBeTruthy();
    expect(option(/In every briefing\s*1/).getAttribute("aria-selected")).toBe("true");
    expect(option(/All memories\s*3/)).toBeTruthy();
    expect(option(/About me\s*1/)).toBeTruthy();
    expect(option(/Decision\s*1/)).toBeTruthy();
    expect(await within(places).findByRole("option", { name: /Archived\s*1/ })).toBeTruthy();
    // The first memory of the place is chosen and read on the right (the fake host titles it by id).
    const memory = screen.getByRole("article", { name: "Memory" });
    expect(await within(memory).findByRole("heading", { name: "Memory a" })).toBeTruthy();
  });

  it("a project lists its memories; Edit opens the chosen one in the reading panel", async () => {
    serve(ROWS);
    const user = userEvent.setup();
    renderBrowser({ sheetTarget: "p2" });
    const list = await screen.findByRole("listbox", { name: "Quán" });
    expect(await within(list).findByRole("option", { name: /Phở at Bát Đàn/ })).toBeTruthy();
    expect(within(list).queryByText("Chapter two outline")).toBeNull();
    await user.click(await screen.findByRole("button", { name: "Edit" }));
    expect(shown().selectedMemoryId).toBe("c");
  });

  it("search filters every memory by its words", async () => {
    serve(ROWS);
    const user = userEvent.setup();
    renderBrowser();
    await user.type(await screen.findByRole("searchbox", { name: "Search memories" }), "chapter");
    const results = await screen.findByRole("listbox", { name: "Search results" });
    expect(within(results).getByText("Chapter two outline")).toBeTruthy();
    expect(within(results).queryByText("Allergic to peanuts")).toBeNull();
  });

  it("Esc clears the search field first and only then closes the sheet", async () => {
    serve([row("a", { title: "Latte", pinned: true })]);
    const user = userEvent.setup();
    renderBrowser({ sheet: "list" }, true);
    await screen.findByRole("option", { name: /Latte/ });
    const field = screen.getByRole("searchbox", { name: "Search memories" }) as HTMLInputElement;
    await user.type(field, "co");
    await user.keyboard("{Escape}");
    expect(field.value).toBe("");
    expect(shown().sheet).toBe("list");
    await user.keyboard("{Escape}");
    expect(shown().sheet).toBeNull();
  });

  it("with the reading panel open the sheet makes room for it, and gives it back", async () => {
    serve([row("a", { title: "Latte", pinned: true })]);
    const room = () => document.documentElement.style.getPropertyValue("--panel-room");
    renderBrowser({ sheet: "list", selectedMemoryId: "a" }, true);
    await screen.findByRole("option", { name: /Latte/ });
    // The panel's width (never more than the window less its margins), its margin and a gap.
    expect(room()).toBe("calc(min(420px, 100vw - 32px) + 28px)");
    act(() => {
      fireEvent.keyDown(window, { key: "Escape" });
    });
    expect(room()).toBe("");
    const css = readFileSync(resolve("src/renderer/src/shell/Stage.module.css"), "utf8");
    expect(css).toMatch(/\.area\[data-open\] \{[^}]*var\(--panel-room/s);
  });

  it("a click chooses a memory; a double click opens it in the reading panel", async () => {
    serve([row("a", { title: "Latte", pinned: true }), row("b", { title: "Mocha", pinned: true })]);
    const user = userEvent.setup();
    renderBrowser({ sheet: "list" }, true);
    const mocha = await screen.findByRole("option", { name: /Mocha/ });
    await user.click(mocha);
    expect(mocha.getAttribute("aria-selected")).toBe("true");
    expect(shown().selectedMemoryId).toBeNull();
    await user.dblClick(mocha);
    expect(shown().selectedMemoryId).toBe("b");
    expect((await screen.findAllByText("The body")).length).toBeGreaterThan(0);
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
        row("b", { title: "Mocha", projectId: "p2" }),
        row("c", { title: "Tea" }),
      ]);
      const user = userEvent.setup();
      renderBrowser({ sheet: "list", sheetTarget: "all" });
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

    it("Shift-click ticks a range; Esc lets the ticks go before anything else", async () => {
      serve(["a", "b", "c", "d"].map((id) => row(id, { title: `T ${id}` })));
      const user = userEvent.setup();
      renderBrowser({ sheet: "list", sheetTarget: "all" }, true);
      await ctrlClick(user, /T a/);
      await user.keyboard("{Shift>}");
      await user.click(screen.getByRole("option", { name: /T c/ }));
      await user.keyboard("{/Shift}");
      expect(screen.getByText("3 selected")).toBeTruthy();
      expect(screen.getByRole("option", { name: /T d/ }).getAttribute("aria-checked")).toBe(
        "false",
      );
      screen.getByRole("listbox", { name: "All memories" }).focus();
      await user.keyboard("{Escape}");
      expect(screen.queryByRole("region", { name: "Bulk actions" })).toBeNull();
      expect(shown().sheet).toBe("list");
    });

    it("keys: Space ticks, Shift-arrows extend, Ctrl+A ticks every row shown", async () => {
      serve(["a", "b", "c"].map((id) => row(id, { title: `T ${id}` })));
      const user = userEvent.setup();
      renderBrowser({ sheet: "list", sheetTarget: "all" });
      await screen.findByRole("option", { name: /T a/ });
      screen.getByRole("listbox", { name: "All memories" }).focus();
      await user.keyboard(" ");
      expect(screen.getByText("1 selected")).toBeTruthy();
      await user.keyboard("{Shift>}{ArrowDown}{/Shift}");
      expect(screen.getByText("2 selected")).toBeTruthy();
      await user.keyboard("{Control>}a{/Control}");
      expect(screen.getByText("3 selected")).toBeTruthy();
    });

    it("Merge is offered for exactly two, and asks which one stays", async () => {
      serve([
        row("a", { title: "Latte", updatedAt: new Date(T0).toISOString() }),
        row("b", { title: "Mocha", updatedAt: new Date(T0 + 5_000).toISOString() }),
      ]);
      const user = userEvent.setup();
      renderBrowser({ sheet: "list", sheetTarget: "all" });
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
      await user.click(within(dialog).getByRole("button", { name: /Keep “Latte”/ }));
      await user.click(within(dialog).getByRole("button", { name: "Merge" }));
      await waitFor(() => expect(called("mergeMemories")).toHaveLength(1));
      expect(called("mergeMemories")[0]?.params).toEqual({ keep: "a", other: "b" });
    });

    it("Archived offers Restore and Delete forever, in the bar and the reader; Delete asks first", async () => {
      serve([], [row("x", { title: "Old idea", archived: true })]);
      const user = userEvent.setup();
      renderBrowser({ sheet: "list", sheetTarget: "archived" });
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
  });

  it("sorts by title, and narrows to who saved it and to pinned ones", async () => {
    serve([
      row("a", { title: "Banh mi", source: "claude-code" }),
      row("b", { title: "Apple", source: "user", pinned: true }),
      row("c", { title: "Cà phê", source: "user" }),
    ]);
    const user = userEvent.setup();
    renderBrowser({ sheet: "list", sheetTarget: "all" });
    const list = await screen.findByRole("listbox", { name: "All memories" });
    await within(list).findByRole("option", { name: /Apple/ });
    await user.selectOptions(screen.getByLabelText("Sort by"), "title");
    // The memory rows only, not the options of the Sort and Saved by fields above them.
    const titles = () =>
      [...list.querySelectorAll<HTMLElement>("[data-id]")].map((o) => o.textContent ?? "");
    expect(titles().map((t) => t.slice(0, 5))).toEqual(["Apple", "Banh ", "Cà ph"]);
    await user.selectOptions(screen.getByLabelText("Saved by"), "user");
    expect(titles()).toHaveLength(2);
    await user.click(screen.getByRole("button", { name: "Pinned only" }));
    expect(titles()).toHaveLength(1);
  });
});
