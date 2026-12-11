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

/** The sessions in the timeline (not the options of the filters' selects). */
const rowsOf = () => within(screen.getByRole("listbox")).getAllByRole("option");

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
  clearAllDrafts();
  vi.useRealTimers();
});

describe("the timeline", () => {
  it("groups sessions by day, newest first, each with its title, gist or state, and time", async () => {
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
    ]);
    renderSheet();
    const rows = within(await screen.findByRole("listbox")).getAllByRole("option");
    expect(rows).toHaveLength(2);
    expect(screen.getByText("Today")).toBeTruthy();
    expect(screen.getByText("Yesterday")).toBeTruthy();
    const first = within(rows[0] as HTMLElement);
    expect(first.getByText("Plan the thesis")).toBeTruthy();
    expect(first.getByText("Outlined the four chapters.")).toBeTruthy();
    const second = within(rows[1] as HTMLElement);
    expect(second.getByText("25 min")).toBeTruthy();
    // A summarized session says what it was about; the others say where their summary stands.
    expect(first.queryByText("Summarized")).toBeNull();
    expect(second.getByText("Not summarized yet")).toBeTruthy();
    // The first one is chosen, and the preview says its project and client.
    expect(rows[0]?.getAttribute("aria-selected")).toBe("true");
    const preview = screen.getByRole("complementary", { name: "Plan the thesis" });
    expect(within(preview).getByText("Thesis")).toBeTruthy();
    expect(within(preview).getByText("Claude Desktop")).toBeTruthy();
  });

  it("the preview of a project's session doesn't say About me while the projects load (UI-36)", async () => {
    serve([session("a", { title: "Plan the thesis", projectId: "p1" } as Partial<SessionView>)]);
    host.handlers.listProjects = () => new Promise(() => {});
    renderSheet();
    const preview = await screen.findByRole("complementary", { name: "Plan the thesis" });
    expect(within(preview).queryByText("About me")).toBeNull();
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
    await screen.findByRole("listbox");
    expect(rowsOf().length).toBeLessThan(60);
    // The windowing is honest about the whole list for screen readers.
    expect(screen.getByRole("listbox").getAttribute("aria-label")).toBe("Sessions");
    expect(screen.getByText("500 sessions")).toBeTruthy();
  });

  it("a click chooses a session for the preview; a double-click or Open session opens it", async () => {
    serve([session("a"), session("b", { startedAt: new Date(2026, 11, 2, 8, 0).toISOString() })]);
    const user = userEvent.setup();
    renderSheet();
    const list = await screen.findByRole("listbox");
    const b = within(list).getByText("Session b").closest("[role=option]") as Element;
    await user.click(b);
    expect(shown().sheetTarget).toBeFalsy();
    expect(screen.getByRole("complementary", { name: "Session b" })).toBeTruthy();
    await user.dblClick(b);
    expect(shown()).toMatchObject({ sheet: "sessions", sheetTarget: "b" });
  });

  it("opens with Open session in the preview", async () => {
    serve([session("a")]);
    const user = userEvent.setup();
    renderSheet();
    await user.click(await screen.findByRole("button", { name: "Open session" }));
    expect(shown().sheetTarget).toBe("a");
  });

  it("moves the cursor with the arrows, skipping the day headings, and opens with Enter", async () => {
    serve([session("a"), session("b", { startedAt: new Date(2026, 11, 1, 8, 0).toISOString() })]);
    const user = userEvent.setup();
    renderSheet();
    await screen.findByRole("listbox");
    screen.getByRole("listbox").focus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("complementary", { name: "Session b" })).toBeTruthy();
    await user.keyboard("{Enter}");
    expect(shown().sheetTarget).toBe("b");
  });

  it("the list is one Tab stop, and a click then the arrows move the cursor (UI-16)", async () => {
    serve([session("a"), session("b", { startedAt: new Date(2026, 11, 1, 8, 0).toISOString() })]);
    const user = userEvent.setup();
    renderSheet();
    const list = await screen.findByRole("listbox");
    const scroller = list.querySelector("[data-scroller]") as HTMLElement;
    expect(scroller.getAttribute("tabindex")).toBe("-1");
    // A click lands on the scroller (the rows aren't focusable): the list takes the focus.
    await user.click(within(list).getByText("Session a"));
    expect(document.activeElement).toBe(list);
    await user.keyboard("{ArrowDown}");
    expect(screen.getByRole("complementary", { name: "Session b" })).toBeTruthy();
  });

  it("Esc in Find a session clears the field first, then closes the sheet (UI-38)", async () => {
    serve([session("a")]);
    const user = userEvent.setup();
    renderSheet({}, true);
    const field = (await screen.findByLabelText("Find a session")) as HTMLInputElement;
    await user.type(field, "zz");
    await user.keyboard("{Escape}");
    expect(field.value).toBe("");
    expect(shown().sheet).toBe("sessions");
    await user.keyboard("{Escape}");
    // Without WebGL the List is what is left under the sheet.
    expect(shown().sheet).toBe("list");
  });

  it("Esc on a session page steps back to the timeline, then closes the sheet (UI-39)", async () => {
    const s = session("a");
    serve([s], { a: { session: s } });
    const user = userEvent.setup();
    renderSheet({ sheetTarget: "a" }, true);
    await screen.findByRole("button", { name: "All sessions" });
    await user.keyboard("{Escape}");
    expect(shown()).toMatchObject({ sheet: "sessions" });
    expect(shown().sheetTarget).toBeUndefined();
    await screen.findByRole("listbox");
    await user.keyboard("{Escape}");
    // Without WebGL the List is what is left under the sheet.
    expect(shown().sheet).toBe("list");
  });

  it("filters by client, by project and by words in the title or gist", async () => {
    serve([
      session("a", { title: "Code one", projectId: "p1" }),
      session("b", { title: "Chat one", client: "claude-desktop" }),
      session("c", {
        title: "Other",
        summarized: true,
        summaryState: "summarized",
        gist: "Picked a garlic variety.",
      } as Partial<SessionView>),
    ]);
    const user = userEvent.setup();
    renderSheet();
    const list = await screen.findByRole("listbox");
    await user.click(screen.getByRole("button", { name: /^Claude Desktop/ }));
    expect(rowsOf()).toHaveLength(1);
    expect(within(list).getByText("Chat one")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /^All/ }));
    await user.selectOptions(screen.getByLabelText("Project"), "p1");
    expect(rowsOf()).toHaveLength(1);
    expect(within(screen.getByRole("listbox")).getByText("Code one")).toBeTruthy();
    await user.selectOptions(screen.getByLabelText("Project"), "");
    await user.type(screen.getByLabelText("Find a session"), "garlic");
    expect(rowsOf()).toHaveLength(1);
    expect(within(screen.getByRole("listbox")).getByText("Other")).toBeTruthy();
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
    await screen.findByRole("listbox");
    expect(rowsOf()).toHaveLength(2);
    expect(within(screen.getByRole("listbox")).getByText("3 short sessions")).toBeTruthy();
    screen.getByRole("listbox").focus();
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
    // The fold is the only row, so it is chosen and previewed.
    await user.click(await screen.findByRole("button", { name: "Archive all 3" }));
    await waitFor(() => expect(called("archiveSession")).toHaveLength(3));
    const toast = await screen.findByRole("status", { name: "Undo" });
    expect(within(toast).getByText("Archived 3 sessions")).toBeTruthy();
    await user.click(within(toast).getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(called("restoreSession")).toHaveLength(3));
  });

  it("archives the chosen session from the preview", async () => {
    serve([session("a", { title: "Throwaway" })]);
    const user = userEvent.setup();
    renderSheet();
    await user.click(await screen.findByRole("button", { name: "Archive" }));
    expect(called("archiveSession")[0]?.params).toEqual({ id: "a" });
  });

  it("shows archived sessions, each with Restore", async () => {
    serve([session("a"), session("z", { title: "Old one", archived: true })]);
    const user = userEvent.setup();
    renderSheet();
    await screen.findByRole("listbox");
    await user.click(screen.getByRole("button", { name: "Archived" }));
    expect(await within(await screen.findByRole("listbox")).findByText("Old one")).toBeTruthy();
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
    // The archived list is not cached: its query stays pending until the test lets it go.
    let release: (rows: SessionView[]) => void = () => {};
    const pending = new Promise<SessionView[]>((resolve) => {
      release = resolve;
    });
    const active = host.handlers.listSessionRows as (p: Record<string, unknown>) => unknown;
    host.handlers.listSessionRows = (p) => (p.include_archived === true ? pending : active(p));

    const user = userEvent.setup();
    const { container } = renderSheet();
    await screen.findByRole("listbox");
    const scroller = container.querySelector<HTMLElement>("[data-scroller]") as HTMLElement;
    fireEvent.scroll(scroller, { target: { scrollTop: 56 * 30 } });

    await user.click(screen.getByRole("button", { name: "Archived" }));
    expect(await screen.findByText("Loading sessions…")).toBeTruthy();
    expect(screen.queryByRole("listbox")).toBeNull();

    await act(async () => release(make("old", true)));
    const list = await screen.findByRole("listbox");
    const fresh = container.querySelector<HTMLElement>("[data-scroller]") as HTMLElement;
    expect(fresh.scrollTop).toBe(0);
    expect(within(list).getByText("Session old0")).toBeTruthy();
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
    await screen.findByRole("listbox");
    const scroller = container.querySelector<HTMLElement>("[data-scroller]") as HTMLElement;
    fireEvent.scroll(scroller, { target: { scrollTop: 56 * 30 } });
    await user.dblClick(rowsOf()[8] as HTMLElement);
    expect(shown().sheetTarget).toBeDefined();
    await screen.findByRole("button", { name: "All sessions" });
    await user.click(screen.getByRole("button", { name: "All sessions" }));
    await screen.findByRole("listbox");
    const again = container.querySelector<HTMLElement>("[data-scroller]") as HTMLElement;
    expect(again.scrollTop).toBe(56 * 30);
    expect(document.activeElement).toBe(screen.getByRole("listbox"));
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
    const notice = screen.getByText(/sign in to Claude Code/i);
    expect(notice.textContent).toMatch(/tries again by itself/);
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
    await user.click(
      within(screen.getByRole("navigation", { name: "Main" })).getByText("Sessions"),
    );
    const ask = await screen.findByRole("alertdialog");
    expect(shown()).toMatchObject({ editing: "new", confirmDiscard: true });
    await user.click(within(ask).getByRole("button", { name: "Discard" }));
    expect(shown()).toMatchObject({ sheet: "sessions", editing: "none", confirmDiscard: false });
    expect(shown().sheetTarget).toBeFalsy();
    expect(await screen.findByRole("listbox")).toBeTruthy();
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
    expect(await screen.findByRole("listbox")).toBeTruthy();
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
    await user.dblClick(within(await screen.findByRole("listbox")).getByText("Session a"));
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
