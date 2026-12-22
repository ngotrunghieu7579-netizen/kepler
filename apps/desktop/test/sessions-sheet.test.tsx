import type { HostMethod, Memory, SessionDetailView, SessionView } from "@kepler/backend/protocol";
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

import { getConnectStore, resetConnectStore } from "../src/renderer/src/data/connect";
import { createQueryClient, invalidateFor } from "../src/renderer/src/data/queries";
import { clearAllDrafts, saveDraft } from "../src/renderer/src/panel/drafts";
import { SessionsSheet } from "../src/renderer/src/sheets/SessionsSheet";
import { Shell } from "../src/renderer/src/shell/Shell";
import { AppStateProvider } from "../src/renderer/src/state/AppStateProvider";
import { type AppState, initialState, useAppState } from "../src/renderer/src/state/app-state";

/** Wednesday 2 December 2026, 15:00 local. Only Date is frozen, so timers and promises run. */
const NOW = new Date(2026, 11, 2, 15, 0);

function session(id: string, over: Partial<SessionView> = {}): SessionView {
  return {
    id,
    client: "claude-code",
    projectId: null,
    cwd: null,
    title: `Session ${id}`,
    startedAt: new Date(2026, 11, 2, 9, 0).toISOString(),
    endedAt: new Date(2026, 11, 2, 9, 25).toISOString(),
    summaryMemoryId: null,
    archived: false,
    summarized: false,
    summaryState: "not_summarized",
    ...over,
  };
}

function memory(id: string, over: Partial<Memory> = {}): Memory {
  return {
    id,
    title: `Memory ${id}`,
    body: `Body of ${id}`,
    kind: "decision",
    scope: "project",
    projectId: null,
    source: "summarizer",
    sessionId: null,
    pinned: false,
    archived: false,
    createdAt: new Date(2026, 11, 2, 9, 30).toISOString(),
    updatedAt: new Date(2026, 11, 2, 9, 30).toISOString(),
    ...over,
  } as Memory;
}

const PROJECTS = [
  { id: "p1", name: "Thesis", color: "slate-blue", archived: false },
  { id: "p2", name: "Quán", color: "sage", archived: false },
];

type Detail = Partial<SessionDetailView> & { session: SessionView };

/** What the host answers: the timeline rows, and one detail per session id. `pages` is how the transcript is cut. */
function serve(rows: SessionView[], details: Record<string, Detail> = {}, pages: string[] = []) {
  host.handlers = {
    listSessionRows: (p) =>
      rows.filter((r) => (p.include_archived === true ? r.archived : !r.archived)),
    listProjects: () => PROJECTS,
    jobStatus: () => ({
      waiting: 0,
      running: 0,
      failed: 0,
      waitingForClaude: 0,
      paused: false,
      claudeCode: "connected",
      claudeDesktop: "connected",
    }),
    countAll: () => ({ memories: 0, sessions: rows.length, projects: 2 }),
    getSession: (p) => {
      const detail = details[p.id as string];
      if (!detail) throw new Error("no such session");
      const page = Math.min(pages.length, Number(p.page ?? 1));
      return {
        summary: null,
        memories: [],
        transcript:
          pages.length > 0
            ? { available: true, page, pages: pages.length, text: pages[page - 1] }
            : { available: false, note: "No transcript captured for this session." },
        ...detail,
      };
    },
    updateSession: (p) => ({ session: session(p.id as string), summary: null, memories: [] }),
    archiveSession: (p) => session(p.id as string, { archived: true }),
    restoreSession: (p) => session(p.id as string),
    archiveMemory: (p) => memory(p.id as string, { archived: true }),
    restoreMemory: (p) => memory(p.id as string),
    retrySummary: () => null,
    summarizeAgain: () => null,
  };
}

const called = (method: HostMethod) => host.calls.filter((c) => c.method === method);

function Probe() {
  const [state] = useAppState();
  return <output data-testid="state">{JSON.stringify(state)}</output>;
}
const shown = (): AppState => JSON.parse(screen.getByTestId("state").textContent ?? "{}");

let client: QueryClient;

function renderSheet(over: Partial<AppState> = {}, withShell = false) {
  return render(
    <QueryClientProvider client={client}>
      <AppStateProvider initial={{ ...initialState(false, false), sheet: "sessions", ...over }}>
        {withShell ? <Shell /> : <SessionsSheet />}
        <Probe />
      </AppStateProvider>
    </QueryClientProvider>,
  );
}

/** The rows of the list: sessions and folds, not the groups' headings. */
const rowsOf = () =>
  within(screen.getByRole("tree"))
    .getAllByRole("treeitem")
    .filter((i) => i.getAttribute("aria-level") !== "1");
/** The groups' headings ("Today", "Yesterday"…). */
const groupsOf = () =>
  within(screen.getByRole("tree"))
    .getAllByRole("treeitem")
    .filter((i) => i.getAttribute("aria-level") === "1");

const openFolder = vi.fn<(path: string) => Promise<void>>(async () => {});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  host.calls = [];
  client = createQueryClient();
  openFolder.mockClear();
  window.kepler = {
    getGraphicsQuality: async () => "auto",
    setGraphicsQuality: async () => {},
    getFirstRunDone: async () => true,
    setFirstRunDone: async () => {},
    appInfo: async () => ({ version: "0.0.0", dataDir: "", logsDir: "" }),
    pickClaudeExe: async () => null,
    pickFolder: async () => null,
    openFolder,
    openDocument: async () => {},
  };
});
afterEach(() => {
  cleanup();
  resetConnectStore();
  clearAllDrafts();
  vi.useRealTimers();
});

describe("the sessions list", () => {
  it("groups sessions by period, newest first, each with its agent, title, gist or state, and time", async () => {
    serve([
      session("a", {
        title: "Plan the thesis",
        projectId: "p1",
        client: "claude-desktop",
        startedAt: new Date(2026, 11, 2, 14, 30).toISOString(),
        endedAt: new Date(2026, 11, 2, 14, 30).toISOString(),
        summarized: true,
        summaryState: "summarized",
        gist: "Outlined the four chapters.",
      } as Partial<SessionView>),
      session("b", {
        title: "Fix the build",
        startedAt: new Date(2026, 11, 1, 9, 0).toISOString(),
        endedAt: new Date(2026, 11, 1, 9, 25).toISOString(),
      }),
      // Monday 30 November: earlier this (calendar) week.
      session("c", { title: "Monday work", startedAt: new Date(2026, 10, 30, 9, 0).toISOString() }),
      // Sunday 29 November: last week, though only three days ago.
      session("d", { title: "Sunday work", startedAt: new Date(2026, 10, 29, 9, 0).toISOString() }),
      session("e", { title: "October work", startedAt: new Date(2026, 9, 14, 9, 0).toISOString() }),
    ]);
    renderSheet();
    await screen.findByRole("tree");
    expect(groupsOf().map((g) => g.textContent)).toEqual([
      "Today1",
      "Yesterday1",
      "Earlier this week1",
      "Last week1",
      "October1",
    ]);
    const rows = rowsOf();
    expect(rows).toHaveLength(5);
    const first = within(rows[0] as HTMLElement);
    expect(first.getByText("Plan the thesis")).toBeTruthy();
    expect(first.getByText("Outlined the four chapters.")).toBeTruthy();
    // A summarized session says what it was about; the others say where their summary stands.
    expect(first.queryByText("Summarized")).toBeNull();
    expect(within(rows[1] as HTMLElement).getByText("Not summarized yet")).toBeTruthy();
    // With every project shown, each row says its project.
    expect(first.getByText("Thesis")).toBeTruthy();
    // The first one is chosen, and the pane says its project and agent.
    expect(rows[0]?.getAttribute("aria-selected")).toBe("true");
    const pane = screen.getByRole("region", { name: "Plan the thesis" });
    expect(within(pane).getByText("Thesis")).toBeTruthy();
    expect(within(pane).getByText("Claude")).toBeTruthy();
  });

  it("the pane of a project's session doesn't say About me while the projects load (UI-36)", async () => {
    serve([session("a", { title: "Plan the thesis", projectId: "p1" } as Partial<SessionView>)]);
    host.handlers.listProjects = () => new Promise(() => {});
    renderSheet();
    const pane = await screen.findByRole("region", { name: "Plan the thesis" });
    expect(within(pane).queryByText("About me")).toBeNull();
  });

  it("500 sessions keep the DOM small", async () => {
    const many = Array.from({ length: 500 }, (_, i) =>
      session(`s${i}`, {
        title: `Session number ${i}`,
        startedAt: new Date(2026, 11, 2, 9, 0, 0, 0 - i * 3_600_000).toISOString(),
      }),
    );
    serve(many);
    renderSheet();
    await screen.findByRole("tree");
    expect(rowsOf().length).toBeLessThan(60);
    expect(screen.getByRole("tree").getAttribute("aria-label")).toBe("Sessions");
    expect(screen.getByRole("radio", { name: /^All(?! projects)/ }).textContent).toMatch(/500/);
  });

  it("a click chooses a session for the pane; a double-click or Open session opens it", async () => {
    serve([session("a"), session("b", { startedAt: new Date(2026, 11, 2, 8, 0).toISOString() })]);
    const user = userEvent.setup();
    renderSheet();
    const tree = await screen.findByRole("tree");
    const b = within(tree).getByText("Session b").closest("[role=treeitem]") as Element;
    await user.click(b);
    expect(shown().sheetTarget).toBeFalsy();
    expect(screen.getByRole("region", { name: "Session b" })).toBeTruthy();
    // The click leaves the focus on the list, so the arrows go on working (review finding 3).
    expect(document.activeElement).toBe(tree);
    await user.dblClick(b);
    expect(shown()).toMatchObject({ sheet: "sessions", sheetTarget: "b" });
  });

  it("opens with Open session in the pane", async () => {
    serve([session("a")]);
    const user = userEvent.setup();
    renderSheet();
    await user.click(await screen.findByRole("button", { name: "Open session" }));
    expect(shown().sheetTarget).toBe("a");
  });

  it("the arrows move through headings and rows; Enter folds a group and opens a session", async () => {
    serve([session("a"), session("b", { startedAt: new Date(2026, 11, 1, 8, 0).toISOString() })]);
    const user = userEvent.setup();
    renderSheet();
    const tree = await screen.findByRole("tree");
    tree.focus();
    // a (Today) is chosen; down goes to Yesterday's heading, then to b.
    await user.keyboard("{ArrowDown}");
    const heading = groupsOf()[1] as HTMLElement;
    expect(heading.getAttribute("aria-selected")).toBe("true");
    // On a heading the pane keeps the session chosen last.
    expect(screen.getByRole("region", { name: "Session a" })).toBeTruthy();
    await user.keyboard("{Enter}");
    expect(heading.getAttribute("aria-expanded")).toBe("false");
    expect(rowsOf()).toHaveLength(1);
    await user.keyboard("{ArrowRight}");
    expect(rowsOf()).toHaveLength(2);
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("region", { name: "Session b" })).toBeTruthy();
    // Left goes up to the row's heading.
    await user.keyboard("{ArrowLeft}");
    expect(groupsOf()[1]?.getAttribute("aria-selected")).toBe("true");
    await user.keyboard("{ArrowDown}{Enter}");
    expect(shown().sheetTarget).toBe("b");
  });

  it("the list is one Tab stop, and a click then the arrows move the cursor (UI-16)", async () => {
    serve([session("a"), session("b", { startedAt: new Date(2026, 11, 2, 8, 0).toISOString() })]);
    const user = userEvent.setup();
    renderSheet();
    const tree = await screen.findByRole("tree");
    const scroller = tree.querySelector("[data-scroller]") as HTMLElement;
    expect(scroller.getAttribute("tabindex")).toBe("-1");
    await user.click(within(tree).getByText("Session a"));
    expect(document.activeElement).toBe(tree);
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("region", { name: "Session b" })).toBeTruthy();
  });

  it("shows the project and the summary of a session with a recorded model", async () => {
    serve([
      {
        ...session("a", { summarized: true, summaryState: "summarized" }),
        ...{ model: "claude-opus-5-5", gist: "Shipped the installer" },
      },
    ]);
    renderSheet();
    await screen.findByRole("tree");
    expect(rowsOf()[0]?.textContent).toContain("About me");
    expect(rowsOf()[0]?.textContent).toContain("Shipped the installer");
    expect(rowsOf()[0]?.textContent).not.toContain("Claude Opus 5.5");
  });

  it("keeps a delegated Claude model under Astra when filtering to Codex", async () => {
    const parent = { ...session("main", { client: "codex" }), model: "gpt-6.3-astra" };
    const child = {
      ...session("worker"),
      model: "claude-opus-5-5",
      parentSessionId: parent.id,
      delegated: true,
    };
    serve([child, parent, session("unrelated")]);
    const user = userEvent.setup();
    renderSheet();
    await user.click(await screen.findByRole("radio", { name: /^Codex/ }));
    expect(rowsOf()).toHaveLength(1);
    // The row says how the session ended, not which model ran it, until a search asks for one.
    expect(rowsOf()[0]?.textContent).not.toContain("GPT-6.3 Astra");
    await user.type(screen.getByLabelText("Search sessions"), "Astra");
    expect(rowsOf()[0]?.textContent).toContain("GPT-6.3 Astra");
    await user.click(screen.getByRole("button", { name: "1 subagent" }));
    expect(rowsOf()[1]?.textContent).toContain("Claude Opus 5.5");
    expect(rowsOf()[1]?.getAttribute("aria-level")).toBe("3");
  });

  it("opens the parent, navigates its children and keeps child-only matches accessible", async () => {
    const child = { ...session("worker"), parentSessionId: "main" };
    serve([child, session("main")]);
    const user = userEvent.setup();
    renderSheet();
    const toggle = await screen.findByRole("button", { name: "1 subagent" });
    expect(rowsOf()).toHaveLength(1);
    await user.click(toggle);
    expect(rowsOf()[1]?.getAttribute("aria-level")).toBe("3");
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("region", { name: "Session worker" })).toBeTruthy();
    await user.keyboard("{ArrowLeft}{ArrowLeft}");
    expect(rowsOf()).toHaveLength(1);
    await user.type(screen.getByLabelText("Search sessions"), "worker");
    expect(rowsOf()[0]?.textContent).toContain("worker");
  });

  it("Esc in the search clears the field first, then closes the sheet (UI-38)", async () => {
    serve([session("a")]);
    const user = userEvent.setup();
    renderSheet({}, true);
    const field = (await screen.findByLabelText("Search sessions")) as HTMLInputElement;
    await user.type(field, "zz");
    await user.keyboard("{Escape}");
    expect(field.value).toBe("");
    expect(shown().sheet).toBe("sessions");
    await user.keyboard("{Escape}");
    // Closing the sheet leaves All projects.
    expect(shown().sheet).toBeNull();
  });

  it("/ goes to the search as soon as the sheet opens, before anything is clicked", async () => {
    serve([session("a")]);
    const user = userEvent.setup();
    renderSheet({}, true);
    await screen.findByRole("tree");
    // The sheet frame has the focus on opening, not the list.
    expect(screen.getByRole("tree").contains(document.activeElement)).toBe(false);
    await user.keyboard("/");
    expect(document.activeElement).toBe(screen.getByLabelText("Search sessions"));
  });

  it("Esc from the list clears the find, then the search, and only then closes the sheet", async () => {
    const s = session("a", { title: "Session a about lamps", cwd: "C:\\work" });
    serve([s], { a: { session: s } }, ["User: lamps and more lamps\nClaude: Lamps it is."]);
    const user = userEvent.setup();
    renderSheet({}, true);
    const search = (await screen.findByLabelText("Search sessions")) as HTMLInputElement;
    await user.type(search, "lamps");
    await user.click(await screen.findByRole("tab", { name: "Transcript" }));
    const find = (await screen.findByLabelText("Find in transcript")) as HTMLInputElement;
    await user.type(find, "lamp");
    screen.getByRole("tree").focus();
    await user.keyboard("{Escape}");
    expect(find.value).toBe("");
    expect(search.value).toBe("lamps");
    await user.keyboard("{Escape}");
    expect(search.value).toBe("");
    expect(shown().sheet).toBe("sessions");
    await user.keyboard("{Escape}");
    expect(shown().sheet).toBeNull();
  });

  it("+N lists the connected agents with no sessions yet, and Esc closes it before the sheet", async () => {
    serve([session("a", { client: "claude-desktop" })]);
    const none = { present: false, state: "not_connected", verified: null, matches: null } as const;
    const on = { present: true, state: "connected", verified: true, matches: true } as const;
    host.handlers.connectionStatus = () => ({
      claudeCode: { ...none, claudePath: null, viaShim: false, gitBash: null },
      claudeDesktop: { ...on, needsFirstStart: false, running: false },
      codex: on,
      agents: { cursor: on },
      run: null,
    });
    getConnectStore().start();
    const user = userEvent.setup();
    renderSheet({}, true);
    const more = await screen.findByRole("button", { name: "2 more agents, no sessions yet" });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    await user.click(more);
    expect(more.getAttribute("aria-expanded")).toBe("true");
    const panel = document.getElementById(more.getAttribute("aria-controls") ?? "");
    expect(panel?.textContent).toContain("Codex");
    expect(panel?.textContent).toContain("Cursor");
    await user.keyboard("{Escape}");
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(shown().sheet).toBe("sessions");
  });

  it("Esc on a session page steps back to the list, then closes the sheet (UI-39)", async () => {
    const s = session("a");
    serve([s], { a: { session: s } });
    const user = userEvent.setup();
    renderSheet({ sheetTarget: "a" }, true);
    await screen.findByRole("button", { name: "All sessions" });
    await user.keyboard("{Escape}");
    expect(shown()).toMatchObject({ sheet: "sessions" });
    expect(shown().sheetTarget).toBeUndefined();
    await screen.findByRole("tree");
    await user.keyboard("{Escape}");
    expect(shown().sheet).toBeNull();
  });

  it("keeps Space colours when recent sessions move a project to the top", async () => {
    serve([session("a", { projectId: "p2" })]);
    renderSheet();
    await userEvent.setup().click(await screen.findByRole("button", { name: "Session projects" }));
    const recent = await screen.findByRole("radio", { name: "Quán, 1 session" });
    expect(recent.querySelector('[data-project-icon][data-color="sage"]')).toBeTruthy();
    expect(
      screen.getByRole("radio", { name: /^About me/ }).querySelector('[data-project-icon="user"]'),
    ).toBeTruthy();
  });

  it("filters by any agent, by project in the rail and by words in the title or gist", async () => {
    serve([
      session("a", { title: "Code one", projectId: "p1" }),
      session("b", { title: "Chat one", client: "claude-desktop" }),
      session("c", {
        title: "Other",
        summarized: true,
        summaryState: "summarized",
        gist: "Picked a garlic variety.",
      } as Partial<SessionView>),
      session("d", { title: "Zed chat", client: "zed" }),
      session("e", { title: "Cursor chat", client: "cursor" }),
    ]);
    const user = userEvent.setup();
    renderSheet();
    await screen.findByRole("tree");
    // Every agent with a session gets its chip, the config agents too.
    const chips = within(screen.getByRole("radiogroup", { name: "Agent" })).getAllByRole("radio");
    expect(chips.map((c) => c.textContent?.replace(/\d+$/, ""))).toEqual([
      "All",
      "Claude",
      "Cursor",
      "Zed",
    ]);
    await user.click(screen.getByRole("radio", { name: /^Zed/ }));
    expect(rowsOf()).toHaveLength(1);
    expect(within(screen.getByRole("tree")).getByText("Zed chat")).toBeTruthy();
    // The arrows move the chosen agent, as in a radio group.
    await user.keyboard("{ArrowLeft}");
    expect(within(screen.getByRole("tree")).getByText("Cursor chat")).toBeTruthy();
    await user.click(screen.getByRole("radio", { name: /^All(?! projects)/ }));
    await user.click(screen.getByRole("button", { name: "Session projects" }));
    // The rail counts follow the other filters.
    expect(screen.getByRole("radio", { name: "Thesis, 1 session" })).toBeTruthy();
    await user.click(screen.getByRole("radio", { name: "Thesis, 1 session" }));
    expect(rowsOf()).toHaveLength(1);
    expect(within(screen.getByRole("tree")).getByText("Code one")).toBeTruthy();
    await user.click(screen.getByRole("radio", { name: /^All projects/ }));
    await user.type(screen.getByLabelText("Search sessions"), "garlic");
    expect(rowsOf()).toHaveLength(1);
    expect(within(screen.getByRole("tree")).getByText("Other")).toBeTruthy();
    expect(screen.getByText("1 found")).toBeTruthy();
  });

  it("shows Claude Code and Claude Desktop sessions under one Claude chip", async () => {
    serve([
      session("a", { title: "Code one" }),
      session("b", { title: "Chat one", client: "claude-desktop" }),
      session("c", { title: "Codex one", client: "codex" }),
    ]);
    const user = userEvent.setup();
    renderSheet();
    await screen.findByRole("tree");
    const group = screen.getByRole("radiogroup", { name: "Agent" });
    const chips = within(group).getAllByRole("radio");
    expect(chips.map((c) => c.textContent?.replace(/\d+$/, ""))).toEqual([
      "All",
      "Claude",
      "Codex",
    ]);
    const claude = within(group).getAllByRole("radio", { name: /^Claude/ });
    expect(claude).toHaveLength(1);
    expect(claude[0]?.textContent).toMatch(/Claude\s*2$/);
    await user.click(claude[0] as HTMLElement);
    expect(rowsOf()).toHaveLength(2);
    const tree = within(screen.getByRole("tree"));
    expect(tree.getByText("Code one")).toBeTruthy();
    expect(tree.getByText("Chat one")).toBeTruthy();
    expect(tree.queryByText("Codex one")).toBeNull();
    // The Codex chip is its own agent, unaffected.
    const codex = within(group).getByRole("radio", { name: /^Codex/ });
    expect(codex.textContent).toMatch(/Codex\s*1$/);
    await user.click(codex);
    expect(rowsOf()).toHaveLength(1);
    expect(within(screen.getByRole("tree")).getByText("Codex one")).toBeTruthy();
  });

  it("a search with no match says so, and the pane has nothing to read (review finding 19)", async () => {
    serve([session("a")]);
    const user = userEvent.setup();
    renderSheet();
    await screen.findByRole("tree");
    await user.type(screen.getByLabelText("Search sessions"), "zzz");
    expect(screen.getByText("Nothing matches “zzz”")).toBeTruthy();
    expect(screen.getByText("None")).toBeTruthy();
    expect(screen.getByText("Nothing to read here.")).toBeTruthy();
  });

  it("keeps the chosen session while a search hides it, and brings it back after (review finding 4)", async () => {
    serve([
      session("a", { title: "Alpha" }),
      session("b", { title: "Beta", startedAt: new Date(2026, 11, 2, 8, 0).toISOString() }),
    ]);
    const user = userEvent.setup();
    renderSheet();
    const tree = await screen.findByRole("tree");
    await user.click(within(tree).getByText("Beta"));
    const field = screen.getByLabelText("Search sessions");
    await user.type(field, "alp");
    expect(screen.getByRole("region", { name: "Alpha" })).toBeTruthy();
    await user.clear(field);
    expect(screen.getByRole("region", { name: "Beta" })).toBeTruthy();
  });

  it("starts each session fresh: find and what was open don't carry over, the tab does (review finding 4)", async () => {
    const a = session("a", { title: "Alpha", cwd: "C:\\work" });
    const b = session("b", {
      title: "Beta",
      cwd: "C:\\work",
      startedAt: new Date(2026, 11, 2, 8, 0).toISOString(),
    });
    serve([a, b], { a: { session: a }, b: { session: b } }, ["User: hello there\nClaude: hi"]);
    const user = userEvent.setup();
    renderSheet();
    await screen.findByRole("tree");
    await user.click(screen.getByRole("tab", { name: "Transcript" }));
    const find = (await screen.findByLabelText("Find in transcript")) as HTMLInputElement;
    await user.type(find, "hello");
    expect(find.value).toBe("hello");
    await user.click(within(screen.getByRole("tree")).getByText("Beta"));
    expect(screen.getByRole("tab", { name: "Transcript" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    const again = (await screen.findByLabelText("Find in transcript")) as HTMLInputElement;
    expect(again.value).toBe("");
  });

  it("finds in the transcript, tool steps included, and steps through the matches", async () => {
    const a = session("a", { title: "Alpha", cwd: "C:\\work" });
    serve([a], { a: { session: a } }, [
      "User: read the config\nClaude: reading the config now\n→ Read(src/config.ts)\n← 12 lines\n→ Grep(config)\n← error: no matches\n",
    ]);
    const user = userEvent.setup();
    renderSheet();
    await screen.findByRole("tree");
    await user.click(screen.getByRole("tab", { name: "Transcript" }));
    // The run of steps is one line: what it did, and that one failed.
    const run = await screen.findByRole("button", { name: /Read 1 file and searched once/ });
    expect(within(run).getByText("1 failed")).toBeTruthy();
    expect(run.getAttribute("aria-expanded")).toBe("false");
    await user.type(screen.getByLabelText("Find in transcript"), "config");
    // Two in the messages, the file name and the search's pattern in the steps.
    await waitFor(() => expect(screen.getByText("1 of 4")).toBeTruthy());
    await user.keyboard("{Enter}{Enter}");
    expect(screen.getByText("3 of 4")).toBeTruthy();
    // The third match is in the closed steps: they open.
    await waitFor(() => expect(run.getAttribute("aria-expanded")).toBe("true"));
    await user.keyboard("{Shift>}{Enter}{/Shift}");
    expect(screen.getByText("2 of 4")).toBeTruthy();
    // Esc clears the find first; the sheet stays.
    await user.keyboard("{Escape}");
    expect((screen.getByLabelText("Find in transcript") as HTMLInputElement).value).toBe("");
  });

  it("names the agent in the transcript, not Claude, and lists your prompts", async () => {
    const a = session("a", { title: "Alpha", client: "codex", cwd: "C:\\work" });
    serve([a], { a: { session: a } }, ["User: first ask\nClaude: done\nUser: second ask"]);
    const user = userEvent.setup();
    renderSheet();
    await screen.findByRole("tree");
    await user.click(screen.getByRole("tab", { name: "Transcript" }));
    expect((await screen.findAllByText("first ask")).length).toBeGreaterThan(0);
    // The facts and the one reply say Codex.
    expect(
      within(screen.getByRole("region", { name: "Alpha" })).getAllByText("Codex"),
    ).toHaveLength(2);
    const outline = screen.getByRole("navigation", { name: "Your prompts" });
    expect(
      within(outline)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["first ask", "second ask"]);
  });

  it("offers the resume command only for a session captured from the agent's own files", async () => {
    serve([
      session("a", { title: "Captured", cwd: "C:\\work" }),
      session("b", {
        title: "Saved by tool",
        startedAt: new Date(2026, 11, 2, 8, 0).toISOString(),
      }),
    ]);
    const user = userEvent.setup();
    renderSheet();
    const button = await screen.findByRole("button", { name: "Copy resume command" });
    expect(button.getAttribute("title")).toBe("claude --resume a");
    await user.click(within(screen.getByRole("tree")).getByText("Saved by tool"));
    expect(screen.queryByRole("button", { name: "Copy resume command" })).toBeNull();
  });

  it("“/” goes to the search and “t” switches to the transcript, from the list", async () => {
    serve([session("a", { cwd: "C:\\work" })], { a: { session: session("a") } }, ["User: hi"]);
    const user = userEvent.setup();
    renderSheet();
    const tree = await screen.findByRole("tree");
    tree.focus();
    await user.keyboard("t");
    expect(screen.getByRole("tab", { name: "Transcript" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    // Still on the list: the arrows keep working.
    expect(document.activeElement).toBe(tree);
    await user.keyboard("t");
    expect(screen.getByRole("tab", { name: "Summary" }).getAttribute("aria-selected")).toBe("true");
    await user.keyboard("/");
    expect(document.activeElement).toBe(screen.getByLabelText("Search sessions"));
    // Typed into the search, the keys are letters.
    await user.keyboard("t/");
    expect((screen.getByLabelText("Search sessions") as HTMLInputElement).value).toBe("t/");
  });

  it("the tabs move with the arrow keys", async () => {
    serve([session("a", { cwd: "C:\\work" })]);
    const user = userEvent.setup();
    renderSheet();
    const summary = await screen.findByRole("tab", { name: "Summary" });
    summary.focus();
    await user.keyboard("{ArrowRight}");
    const transcript = screen.getByRole("tab", { name: "Transcript" });
    expect(transcript.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(transcript);
    await user.keyboard("{End}");
    expect(screen.getByRole("tab", { name: /Memories/ }).getAttribute("aria-selected")).toBe(
      "true",
    );
  });

  it("folds a run of short, unsummarized sessions with one title, and opens the fold", async () => {
    const short = (id: string, minute: number) =>
      session(id, {
        title: "Claude Code in Temp",
        startedAt: new Date(2026, 11, 2, 10, minute).toISOString(),
        endedAt: new Date(2026, 11, 2, 10, minute + 1).toISOString(),
      });
    serve([short("t1", 30), short("t2", 20), short("t3", 10), session("long")]);
    const user = userEvent.setup();
    renderSheet();
    await screen.findByRole("tree");
    expect(rowsOf()).toHaveLength(2);
    expect(within(screen.getByRole("tree")).getByText("3 short sessions")).toBeTruthy();
    screen.getByRole("tree").focus();
    await user.keyboard("{Enter}");
    expect(rowsOf()).toHaveLength(5);
    await user.keyboard("{ArrowLeft}");
    expect(rowsOf()).toHaveLength(2);
  });

  it("Archive all is one bulk with one Undo for the whole group (UI-19)", async () => {
    const short = (id: string, minute: number) =>
      session(id, {
        title: "Claude Code in Temp",
        startedAt: new Date(2026, 11, 2, 10, minute).toISOString(),
        endedAt: new Date(2026, 11, 2, 10, minute + 1).toISOString(),
      });
    serve([short("t1", 30), short("t2", 20), short("t3", 10)]);
    const user = userEvent.setup();
    renderSheet({}, true);
    await user.click(await screen.findByRole("button", { name: "Archive all 3" }));
    await waitFor(() => expect(called("archiveSession")).toHaveLength(3));
    const toast = await screen.findByRole("status", { name: "Undo" });
    expect(within(toast).getByText("Archived 3 sessions")).toBeTruthy();
    await user.click(within(toast).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(called("restoreSession")).toHaveLength(3));
  });

  it("archives the chosen session from the pane, then chooses the next with the focus on the list", async () => {
    serve([
      session("a", { title: "Throwaway" }),
      session("b", { title: "Keeper", startedAt: new Date(2026, 11, 2, 8, 0).toISOString() }),
    ]);
    const user = userEvent.setup();
    renderSheet();
    await user.click(await screen.findByRole("button", { name: "Archive" }));
    expect(called("archiveSession")[0]?.params).toEqual({ id: "a" });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("tree")));
    expect(screen.getByRole("region", { name: "Keeper" })).toBeTruthy();
  });

  it("shows archived sessions, each with Restore", async () => {
    serve([session("a"), session("z", { title: "Old one", archived: true })]);
    const user = userEvent.setup();
    renderSheet();
    await screen.findByRole("tree");
    await user.click(screen.getByRole("button", { name: "Archived" }));
    expect(await within(await screen.findByRole("tree")).findByText("Old one")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Restore “Old one”" }));
    expect(called("restoreSession")[0]?.params).toEqual({ id: "z" });
  });

  it("starts a new list at the top when a loading state replaced the scrolled one", async () => {
    const hour = 3_600_000;
    const make = (prefix: string, archived: boolean) =>
      Array.from({ length: 60 }, (_, i) =>
        session(`${prefix}${i}`, {
          archived,
          startedAt: new Date(2026, 11, 2, 9, 0, 0, 0 - i * hour).toISOString(),
        }),
      );
    serve(make("live", false));
    let release: (rows: SessionView[]) => void = () => {};
    const pending = new Promise<SessionView[]>((resolve) => {
      release = resolve;
    });
    const active = host.handlers.listSessionRows as (p: Record<string, unknown>) => unknown;
    host.handlers.listSessionRows = (p) => (p.include_archived === true ? pending : active(p));

    const user = userEvent.setup();
    const { container } = renderSheet();
    await screen.findByRole("tree");
    const scroller = container.querySelector<HTMLElement>("[data-scroller]") as HTMLElement;
    fireEvent.scroll(scroller, { target: { scrollTop: 62 * 30 } });

    await user.click(screen.getByRole("button", { name: "Archived" }));
    expect(await screen.findByText("Loading sessions…")).toBeTruthy();
    expect(screen.queryByRole("tree")).toBeNull();

    await act(async () => release(make("old", true)));
    const tree = await screen.findByRole("tree");
    const fresh = container.querySelector<HTMLElement>("[data-scroller]") as HTMLElement;
    expect(fresh.scrollTop).toBe(0);
    expect(within(tree).getByText("Session old0")).toBeTruthy();
  });

  it("comes back from a session page to where it was scrolled, with the focus on the list", async () => {
    const many = Array.from({ length: 60 }, (_, i) =>
      session(`s${i}`, {
        startedAt: new Date(2026, 11, 2, 9, 0, 0, 0 - i * 3_600_000).toISOString(),
      }),
    );
    serve(many, Object.fromEntries(many.map((m) => [m.id, { session: m }])));
    const user = userEvent.setup();
    const { container } = renderSheet();
    await screen.findByRole("tree");
    const scroller = container.querySelector<HTMLElement>("[data-scroller]") as HTMLElement;
    fireEvent.scroll(scroller, { target: { scrollTop: 62 * 30 } });
    await user.dblClick(rowsOf()[8] as HTMLElement);
    expect(shown().sheetTarget).toBeDefined();
    await user.click(await screen.findByRole("button", { name: "All sessions" }));
    await screen.findByRole("tree");
    const again = container.querySelector<HTMLElement>("[data-scroller]") as HTMLElement;
    expect(again.scrollTop).toBe(62 * 30);
    expect(document.activeElement).toBe(screen.getByRole("tree"));
  });

  it("says so when there is nothing", async () => {
    serve([]);
    renderSheet();
    expect(await screen.findByText("No sessions yet")).toBeTruthy();
  });
});

describe("the session page", () => {
  it("opening an unsummarized session shows “Summarizing…” and fills in on the change event", async () => {
    const rows = [session("a", { title: "Fix the build", summaryState: "queued" })];
    serve(rows, { a: { session: rows[0] as SessionView } }, ["User: hi"]);
    renderSheet({ sheetTarget: "a" });
    expect(await screen.findByText("Summarizing…")).toBeTruthy();
    expect(screen.queryByText(/The build was fixed/)).toBeNull();

    // The summarizer writes the summary: the host reports a session row change.
    const done = session("a", {
      title: "Fix the build",
      summarized: true,
      summaryMemoryId: "m1",
      summaryState: "summarized",
    });
    serve(
      [done],
      {
        a: {
          session: done,
          summary: memory("m1", { kind: "session_summary", body: "The build was fixed." }),
        },
      },
      ["User: hi"],
    );
    await act(async () => {
      await invalidateFor(client, [{ tbl: "session", rowId: "a", op: "update" }]);
    });
    expect(await screen.findByText("The build was fixed.")).toBeTruthy();
    expect(screen.queryByText("Summarizing…")).toBeNull();
  });

  it("keeps the old summary on screen while it is summarized again", async () => {
    const s = session("a", { summarized: true, summaryMemoryId: "m1", summaryState: "running" });
    serve([s], {
      a: { session: s, summary: memory("m1", { kind: "session_summary", body: "First summary." }) },
    });
    renderSheet({ sheetTarget: "a" });
    expect(await screen.findByText("First summary.")).toBeTruthy();
    expect(screen.getByText("Summarizing…")).toBeTruthy();
  });

  it("Retry on a failed session calls retrySummary", async () => {
    const s = session("a", { summaryState: "failed" });
    serve([s], { a: { session: s } }, ["User: hi"]);
    const user = userEvent.setup();
    renderSheet({ sheetTarget: "a" });
    await user.click(await screen.findByRole("button", { name: "Retry" }));
    expect(called("retrySummary")[0]?.params).toEqual({ session_id: "a" });
  });

  it("“Waiting for Claude” links to Settings instead of offering Retry", async () => {
    const s = session("a", { summaryState: "waiting_for_claude" });
    serve([s], { a: { session: s } }, ["User: hi"]);
    const user = userEvent.setup();
    renderSheet({ sheetTarget: "a" });
    expect(await screen.findByText("Waiting for Claude")).toBeTruthy();
    // Kepler tries again by itself after its wait; to start now, the person retries from Settings.
    const notice = screen.getByText(/sign in, then choose Retry/i);
    expect(notice.textContent).toMatch(/Memento retries/);
    expect(notice.textContent).not.toMatch(/in a terminal/);
    expect(notice.textContent).toMatch(/then choose Retry in Settings/);
    expect(notice.textContent).not.toMatch(/starts when Claude is signed in/);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Open Settings" }));
    expect(shown()).toMatchObject({ sheet: "settings", sheetTarget: "summaries" });
  });

  it("Summarize again calls summarizeAgain, and is not offered without a transcript", async () => {
    const s = session("a", { summarized: true, summaryMemoryId: "m1", summaryState: "summarized" });
    serve(
      [s],
      {
        a: { session: s, summary: memory("m1", { kind: "session_summary", body: "Done." }) },
      },
      ["User: hi"],
    );
    const user = userEvent.setup();
    const first = renderSheet({ sheetTarget: "a" });
    await user.click(await screen.findByRole("button", { name: "Summarize again" }));
    expect(called("summarizeAgain")[0]?.params).toEqual({ session_id: "a" });
    first.unmount();

    const chat = session("c", {
      client: "claude-desktop",
      summarized: true,
      summaryMemoryId: "m2",
      summaryState: "summarized",
    });
    serve([chat], {
      c: { session: chat, summary: memory("m2", { kind: "session_summary", body: "A chat." }) },
    });
    renderSheet({ sheetTarget: "c" });
    expect(await screen.findByText("A chat.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Summarize again" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Open folder" })).toBeNull();
  });

  it("the project picker moves the session and its memories", async () => {
    const s = session("a", { summarized: true, summaryMemoryId: "m1", summaryState: "summarized" });
    serve([s], {
      a: { session: s, summary: memory("m1", { kind: "session_summary", body: "Done." }) },
    });
    const user = userEvent.setup();
    renderSheet({ sheetTarget: "a" });
    await screen.findByRole("option", { name: "Quán" });
    await user.selectOptions(screen.getByLabelText("Project"), "p2");
    expect(called("updateSession")[0]?.params).toEqual({ id: "a", project: "p2" });
    await user.selectOptions(screen.getByLabelText("Project"), "");
    expect(called("updateSession")[1]?.params).toEqual({ id: "a", project: null });
  });

  it("opens the summary in the reading panel to edit it", async () => {
    const s = session("a", { summarized: true, summaryMemoryId: "m1", summaryState: "summarized" });
    serve([s], {
      a: { session: s, summary: memory("m1", { kind: "session_summary", body: "Done." }) },
    });
    const user = userEvent.setup();
    renderSheet({ sheetTarget: "a" });
    await user.click(await screen.findByRole("button", { name: "Edit summary" }));
    expect(shown()).toMatchObject({ selectedMemoryId: "m1", editing: "existing" });
  });

  it("a new memory's page takes over the stage, and choosing another sheet from the dock asks first, then switches (UI-44)", async () => {
    const s = session("a", { summarized: true, summaryMemoryId: "m1", summaryState: "summarized" });
    serve([s], {
      a: { session: s, summary: memory("m1", { kind: "session_summary", body: "Done." }) },
    });
    const user = userEvent.setup();
    saveDraft("new", { title: "Half a thought", body: "text", kind: "note" });
    renderSheet({ sheetTarget: "a", editing: "new", draftDirty: true }, true);
    // The new memory's own page is on the stage; the session sheet and its button are not.
    expect(await screen.findByDisplayValue("Half a thought")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Edit summary" })).toBeNull();
    // Another sheet from the dock asks about the draft, and stays put until the answer.
    await user.click(within(screen.getByRole("navigation", { name: "Main" })).getByText("Skills"));
    const ask = await screen.findByRole("alertdialog");
    expect(shown()).toMatchObject({ editing: "new", confirmDiscard: true });
    await user.click(within(ask).getByRole("button", { name: "Discard" }));
    expect(shown()).toMatchObject({ sheet: "skills", editing: "none", confirmDiscard: false });
    expect(shown().sheetTarget).toBeFalsy();
    expect(await screen.findByRole("heading", { name: "Skills", level: 1 })).toBeTruthy();
  });

  it("lists the memories from the session; click opens one, Archive hides it", async () => {
    const s = session("a", { summarized: true, summaryMemoryId: "m1", summaryState: "summarized" });
    serve([s], {
      a: {
        session: s,
        summary: memory("m1", { kind: "session_summary", body: "Done." }),
        memories: [
          memory("m2", { title: "Use pnpm" }),
          memory("m3", { title: "Old idea", archived: true }),
        ],
      },
    });
    const user = userEvent.setup();
    renderSheet({ sheetTarget: "a" });
    await user.click(await screen.findByRole("button", { name: /^Use pnpm/ }));
    expect(shown().selectedMemoryId).toBe("m2");
    await user.click(screen.getByRole("button", { name: "Archive “Use pnpm”" }));
    expect(called("archiveMemory")[0]?.params).toMatchObject({ id: "m2" });
    await user.click(screen.getByRole("button", { name: "Restore “Old idea”" }));
    expect(called("restoreMemory")[0]?.params).toEqual({ id: "m3" });
  });

  it("archives the session and goes back to the timeline", async () => {
    const s = session("a", { summarized: true, summaryMemoryId: "m1", summaryState: "summarized" });
    serve([s], {
      a: { session: s, summary: memory("m1", { kind: "session_summary", body: "Done." }) },
    });
    const user = userEvent.setup();
    renderSheet({ sheetTarget: "a" });
    await user.click(await screen.findByRole("button", { name: "Archive session" }));
    expect(called("archiveSession")[0]?.params).toEqual({ id: "a" });
    await waitFor(() => expect(shown().sheetTarget).toBeUndefined());
  });

  it("goes back to the timeline from the Back button", async () => {
    const s = session("a");
    serve([s], { a: { session: s } });
    const user = userEvent.setup();
    renderSheet({ sheetTarget: "a" });
    await user.click(await screen.findByRole("button", { name: "All sessions" }));
    expect(shown()).toMatchObject({ sheet: "sessions" });
    expect(shown().sheetTarget).toBeUndefined();
    expect(await screen.findByRole("tree")).toBeTruthy();
  });

  it("opens the session's working folder", async () => {
    const s = session("a", {
      cwd: "C:\\Users\\me\\work",
      summarized: true,
      summaryState: "summarized",
    });
    serve([s], { a: { session: s } }, ["User: hi"]);
    const user = userEvent.setup();
    renderSheet({ sheetTarget: "a" });
    await user.click(await screen.findByRole("button", { name: "Open folder" }));
    expect(openFolder).toHaveBeenCalledWith("C:\\Users\\me\\work");
  });

  it("says why the folder could not be opened", async () => {
    const s = session("a", { cwd: "C:\\gone", summarized: true, summaryState: "summarized" });
    serve([s], { a: { session: s } }, ["User: hi"]);
    openFolder.mockRejectedValueOnce(new Error("That folder isn't there any more."));
    const user = userEvent.setup();
    renderSheet({ sheetTarget: "a" });
    await user.click(await screen.findByRole("button", { name: "Open folder" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/isn't there any more/);
  });

  it("puts the focus on Back when a page opens", async () => {
    const s = session("a");
    serve([s], { a: { session: s } });
    const user = userEvent.setup();
    renderSheet();
    await user.dblClick(within(await screen.findByRole("tree")).getByText("Session a"));
    const back = await screen.findByRole("button", { name: "All sessions" });
    expect(document.activeElement).toBe(back);
  });

  it("says when the session is gone", async () => {
    serve([]);
    renderSheet({ sheetTarget: "missing" });
    expect(await screen.findByText(/Couldn't open this session/)).toBeTruthy();
  });
});

describe("the transcript", () => {
  const PAGES = [
    "User: first question\nClaude: first answer\n→ Read(a.ts)\n← secret file contents\n",
    "User: second question\n",
    "User: third question",
  ];

  const setup = () => {
    const s = session("a", { summarized: true, summaryMemoryId: "m1", summaryState: "summarized" });
    serve(
      [s],
      { a: { session: s, summary: memory("m1", { kind: "session_summary", body: "Done." }) } },
      PAGES,
    );
    return s;
  };
  const pagesAsked = () =>
    new Set(
      called("getSession")
        .map((c) => c.params.page)
        .filter((p) => p !== undefined),
    ).size;

  /** Gives the page's scroller a height that grows with the pages loaded, as a real one would. */
  const lay = (scroller: HTMLElement) => {
    Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 500 });
    Object.defineProperty(scroller, "scrollHeight", {
      configurable: true,
      get: () => 800 + 2500 * pagesAsked(),
    });
  };

  it("loads page by page as you scroll, and folds tool output", async () => {
    setup();
    const user = userEvent.setup();
    const { container } = renderSheet({ sheetTarget: "a" });
    expect(await screen.findByText("first question")).toBeTruthy();
    const scroller = container.querySelector<HTMLElement>("[data-session-scroller]") as HTMLElement;
    lay(scroller);
    fireEvent.scroll(scroller);
    expect(screen.queryByText("second question")).toBeNull();

    // Tool output stays folded until it is asked for.
    expect(screen.queryByText(/secret file contents/)).toBeNull();
    await user.click(screen.getByRole("button", { name: /1 tool step|2 tool steps/ }));
    expect(screen.getByText(/secret file contents/)).toBeTruthy();

    // 500px from the end of what is loaded
    fireEvent.scroll(scroller, { target: { scrollTop: 2300 } });
    expect(await screen.findByText("second question")).toBeTruthy();
    expect(screen.queryByText("third question")).toBeNull();

    fireEvent.scroll(scroller, { target: { scrollTop: 5000 } });
    expect(await screen.findByText("third question")).toBeTruthy();
  });

  it("fits in the shell with the reading panel open beside it", async () => {
    setup();
    renderSheet({ sheetTarget: "a" }, true);
    expect(await screen.findByText("first question")).toBeTruthy();
  });
});
