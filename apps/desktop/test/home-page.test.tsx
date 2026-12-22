import type { HomeFeed, ProjectSummary } from "@kepler/backend/protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const call = vi.hoisted(() => vi.fn());
vi.mock("../src/renderer/src/host", () => ({ rpc: { call, onChanges: () => () => {} } }));

import { ProjectIcon } from "../src/renderer/src/components/ProjectIcon";
import { useUndo } from "../src/renderer/src/data/undo";
import { RpcError } from "../src/renderer/src/rpc";
import { HomePage } from "../src/renderer/src/sheets/home/HomePage";
import {
  activeProjects,
  chartStart,
  columns,
  greeting,
  type Note,
  pickDays,
} from "../src/renderer/src/sheets/home/home-data";
import { Toast } from "../src/renderer/src/shell/Toast";
import { AppStateProvider } from "../src/renderer/src/state/AppStateProvider";
import { type AppState, initialState, useAppState } from "../src/renderer/src/state/app-state";

/** A Tuesday, 15:00 where the test runs. */
const NOW = new Date(2026, 11, 22, 15, 0).getTime();
const at = (ago: number, hour = 9) => new Date(2026, 11, 22 - ago, hour, 30).toISOString();

function Probe() {
  const [state] = useAppState();
  const { undoLast } = useUndo();
  return (
    <>
      <output data-testid="state">{JSON.stringify(state)}</output>
      <button type="button" onClick={() => void undoLast()}>
        Ctrl Z
      </button>
      <Toast />
    </>
  );
}
const shown = (): AppState => JSON.parse(screen.getByTestId("state").textContent ?? "{}");

const project = (id: string, name: string, surface: string | null = null): ProjectSummary => ({
  id,
  slug: id,
  name,
  description: `About ${name}`,
  color: "sage",
  surface,
  briefWith: [],
  archived: false,
  createdBy: "user",
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  paths: [],
  memoryCount: 4,
});
const note = (id: string, ago: number, projectId: string | null = "p1", hour = 9): Note => ({
  id,
  title: `Note ${id}`,
  snippet: `Snippet ${id}`,
  kind: "fact",
  projectId,
  source: "codex",
  sessionId: null,
  pinned: false,
  archived: false,
  createdAt: at(ago, hour),
  updatedAt: at(ago, hour),
});
const full = (n: Note) => ({ ...n, body: `Body of ${n.id}`, scope: "project" });
const feedOf = (recent: Note[]): HomeFeed => ({
  recent,
  saved: recent.map(({ projectId, createdAt }) => ({ projectId, createdAt })),
});

const HANDOFF = "0b0f4c9e-9f7c-4a55-8c1f-3f3d6a1f2b11";
const handoff = {
  id: HANDOFF,
  project_id: "p1",
  status: "open",
  title: "Finish the installer",
  updated_at: at(0),
  done: 1,
  total: 3,
};
const question = (id = "q1") => ({
  row: { id, a: "a", b: "b", state: "possible", verdict: "conflict", point: "Where jobs run" },
  project: "Atlas",
  first: {
    memory: { ...full(note("a", 5)), title: "SQLite", body: "The local file." },
    project: "Atlas",
  },
  second: {
    memory: { ...full(note("b", 2)), title: "PostgreSQL", body: "A server." },
    project: "Atlas",
  },
});

type Answers = Record<string, (params: never) => unknown>;
let answers: Answers = {};
function host(over: Answers = {}) {
  answers = {
    homeFeed: () => feedOf([]),
    listProjects: () => [project("p1", "Atlas"), project("p2", "Garden")],
    listSessionRows: () => [],
    homeQuestion: () => null,
    getMemory: (({ id }: { id: string }) => ({ memory: full(note(id, 0)), links: [] })) as never,
    handoff: (({ action }: { action: string }) =>
      action === "list"
        ? { items: [], total: 0, next_offset: null, counts: [] }
        : { ...handoff, tasks: [{ text: "Sign it", done: false }] }) as never,
    ...over,
  };
  call.mockImplementation(async (method: string, params: never) => {
    const answer = answers[method];
    if (!answer) throw new Error(`unexpected call ${method}`);
    return answer(params);
  });
}
const calls = (method: string) =>
  call.mock.calls.filter(([m]) => m === method).map(([, params]) => params);

function renderHome() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <AppStateProvider initial={initialState(false, true)}>
        <HomePage />
        <Probe />
      </AppStateProvider>
    </QueryClientProvider>,
  );
  return client;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  localStorage.clear();
  call.mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("what Home works out", () => {
  const saved = (notes: Note[]) => feedOf(notes).saved;
  it("shows about six notes over three days, and counts what each day has left", () => {
    const notes = [
      ...[1, 2, 3, 4, 5].map((n) => note(`t${n}`, 0)),
      note("y1", 1),
      ...[1, 2, 3].map((n) => note(`s${n}`, 3)),
      note("old", 9),
    ];
    const days = pickDays(notes, saved(notes), NOW, new Map(), new Set());
    // Yesterday has one note only, so today gets its place.
    expect(days.map((d) => [d.ago, d.notes.length, d.more])).toEqual([
      [0, 4, 1],
      [1, 1, 0],
      [3, 1, 2],
    ]);
    const kept = pickDays(notes, saved(notes), NOW, new Map(), new Set(["old", "t5"]));
    expect(kept.at(-1)?.notes.map((n) => n.id)).toEqual(["old"]);
    expect(kept[0]?.notes).toHaveLength(5);
  });

  it("charts thirty local days, today last, projects in one order", () => {
    const notes = [note("a", 0, "p1"), note("b", 0, "p2"), note("c", 29, "p1"), note("d", 30)];
    const days = columns(saved(notes), NOW);
    expect(days).toHaveLength(30);
    expect(days[0]?.total).toBe(1);
    expect(days.at(-1)?.parts.map((p) => p.projectId)).toEqual(["p1", "p2"]);
    expect(new Date(chartStart(NOW)).getHours()).toBe(0);
  });

  it("greets by the hour", () => {
    const hour = (h: number) => greeting(new Date(2026, 11, 22, h).getTime());
    expect([4, 5, 12, 18].map(hour)).toEqual([
      "Good evening",
      "Good morning",
      "Good afternoon",
      "Good evening",
    ]);
  });

  it("takes a project's line from the session a person started, not from a subagent", () => {
    const session = (id: string, ago: number, extra = {}) =>
      ({ id, projectId: "p1", client: "codex", startedAt: at(ago), title: id, ...extra }) as never;
    const [first] = activeProjects(
      [project("p1", "Atlas"), project("p2", "Garden")],
      [session("child", 0, { parentSessionId: "main", delegated: true }), session("main", 1)],
      [],
    );
    expect(first?.latest?.id).toBe("main");
    expect(activeProjects([project("p2", "Garden")], [], [])).toEqual([]);
  });
});

describe("Home", () => {
  it("welcomes a new user without a chart, projects or a question", async () => {
    host();
    renderHome();
    expect(screen.getByRole("heading", { level: 1, name: "Good afternoon" })).toBeTruthy();
    expect(await screen.findByText(/never have to explain it twice/)).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Where things stand" })).toBeNull();
    expect(await screen.findByText(/Nothing is waiting/)).toBeTruthy();
    expect(screen.queryByText(/two different answers/)).toBeNull();
  });

  it("opens on today: the note it names opens in the list", async () => {
    host({ homeFeed: () => feedOf([note("a", 0), note("b", 0, "p2"), note("c", 1)]) });
    const user = userEvent.setup();
    renderHome();
    const link = await screen.findByRole("button", { name: "Note b" });
    expect(link.closest("p")?.textContent).toBe(
      "Memento learned two things today. In Atlas: Note a. In Garden: Note b.",
    );
    expect(screen.getByRole("img", { name: "3 memories saved in the last 30 days" })).toBeTruthy();
    await user.click(link);
    expect(await screen.findByText("Body of b")).toBeTruthy();
    expect(document.activeElement?.getAttribute("aria-expanded")).toBe("true");
  });

  it("says when nothing is new", async () => {
    host({ homeFeed: () => feedOf([note("c", 1)]) });
    renderHome();
    expect(await screen.findByText(/Nothing new today/)).toBeTruthy();
    expect(screen.getByText(/Nothing new today/).textContent).toContain("Note c, yesterday.");
  });

  it("shows more of a day in place", async () => {
    host({ homeFeed: () => feedOf(Array.from({ length: 9 }, (_, i) => note(`n${i}`, 0))) });
    const user = userEvent.setup();
    renderHome();
    await user.click(await screen.findByRole("button", { name: "Show more from Today, 3 left" }));
    expect(screen.getAllByRole("button", { name: /^Correct/ })).toHaveLength(9);
    expect(screen.queryByRole("button", { name: /Show more/ })).toBeNull();
  });

  it("corrects a note in place, and Esc leaves the text first, then the note", async () => {
    const a = note("a", 0);
    host({
      homeFeed: () => feedOf([a]),
      updateMemory: (() => ({ ...full(a), body: "Better" })) as never,
    });
    const user = userEvent.setup();
    renderHome();
    await user.click(await screen.findByRole("button", { name: "Correct Note a" }));
    const field = await screen.findByRole("textbox", { name: "Text of Note a" });
    expect(document.activeElement).toBe(field);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByRole("button", { name: "Archive" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Correct" }));
    await user.clear(await screen.findByRole("textbox"));
    await user.type(screen.getByRole("textbox"), "Better");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
    expect(calls("updateMemory")[0]).toEqual({
      id: "a",
      body: "Better",
      expected_updated_at: a.updatedAt,
    });
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("button", { name: "Archive" })).toBeNull();
  });

  it("archives in place, keeps the row for Undo, and Ctrl+Z reaches it too", async () => {
    let rows = [note("a", 0), note("b", 0)];
    host({
      homeFeed: () => feedOf(rows),
      archiveMemory: () => full(note("a", 0)),
      restoreMemory: () => full(note("a", 0)),
    });
    const user = userEvent.setup();
    const client = renderHome();
    const archive = async () => {
      const head = (await screen.findAllByRole("button", { name: /^Note a/ })).at(-1);
      await user.click(head as HTMLElement);
      await user.click(screen.getByRole("button", { name: "Archive" }));
      await screen.findByText("Archived");
      rows = [note("b", 0)];
      await act(() => client.invalidateQueries({ queryKey: ["home"] }));
    };
    await archive();
    // The row's own Undo: no toast repeats it.
    expect(screen.getAllByRole("button", { name: "Undo" })).toHaveLength(1);
    rows = [note("a", 0), note("b", 0)];
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(screen.queryByText("Archived")).toBeNull());
    await archive();
    await user.click(screen.getByRole("button", { name: "Ctrl Z" }));
    await waitFor(() => expect(screen.queryByText("Archived")).toBeNull());
    expect(calls("restoreMemory")).toEqual([{ id: "a" }, { id: "a" }]);
  });

  it("says in plain words why a disputed note can't be archived", async () => {
    host({
      homeFeed: () => feedOf([note("a", 1)]),
      archiveMemory: () => {
        throw new RpcError("use memory_review", "invalid");
      },
    });
    const user = userEvent.setup();
    renderHome();
    await user.click(await screen.findByRole("button", { name: "Correct Note a" }));
    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Archive" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/Answer that question first/);
  });

  it("continues a handoff: the next step, the steps done, and its prompt", async () => {
    host({
      handoff: (({ action }: { action: string }) =>
        action === "list"
          ? {
              items: [{ ...handoff, attention: "blocked" }],
              counts: [
                { project_id: "p1", status: "open", count: 3 },
                { project_id: "p1", status: "in_progress", count: 2 },
                { project_id: "p1", status: "completed", count: 9 },
              ],
            }
          : {
              ...handoff,
              tasks: [
                { text: "Build it", done: true },
                { text: "Sign it", done: false },
              ],
            }) as never,
      listSessionRows: () => [
        {
          id: "s",
          projectId: "p1",
          client: "codex",
          startedAt: at(0),
          title: "T",
          gist: "Almost.",
        },
      ],
    });
    const user = userEvent.setup();
    renderHome();
    expect(await screen.findByText("Next: Sign it")).toBeTruthy();
    expect(screen.getByText("1 of 3 done · Blocked")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Copy prompt for Finish the installer" }),
    ).toBeTruthy();
    expect(calls("handoff")).toContainEqual({
      action: "list",
      input: { status: "open", limit: 2 },
    });
    // The count comes from the server's counts, not from the two shown.
    const card = screen.getByRole("button", { name: "Open Atlas" });
    expect(card.textContent).toContain("5 handoffs");
    expect(card.textContent).toContain("Almost.");
    expect(card.textContent).toContain("Active today");
    await user.click(screen.getByRole("button", { name: "Finish the installer" }));
    expect(shown()).toMatchObject({ sheet: "handoffs", sheetTarget: HANDOFF });
    await user.click(card);
    expect(shown()).toMatchObject({ sheet: "projects", sheetTarget: "p1" });
  });

  describe("the question", () => {
    it("keeps the chosen note, says what happened, and Undo asks again", async () => {
      const undo = { id: "q1", archived: "b", reviews: [{ id: "q1", state: "possible" }] };
      host({ homeQuestion: () => question(), answerQuestion: () => undo, undoAnswer: () => ({}) });
      const user = userEvent.setup();
      renderHome();
      expect(await screen.findByRole("heading", { name: "Where jobs run" })).toBeTruthy();
      expect(screen.getByText("Atlas has two different answers. Which is right?")).toBeTruthy();
      host({ homeQuestion: () => null, answerQuestion: () => undo, undoAnswer: () => ({}) });
      await user.click(screen.getByRole("button", { name: /^SQLite/ }));
      const done = await screen.findByRole("heading", { name: "Agents will use “SQLite”" });
      expect(document.activeElement).toBe(done);
      expect(screen.getByText("“PostgreSQL” is in the archive.")).toBeTruthy();
      expect(calls("answerQuestion")).toEqual([{ id: "q1", expected: "possible", keep: "a" }]);
      expect(screen.queryByRole("button", { name: "Next question" })).toBeNull();
      host({ homeQuestion: () => question(), undoAnswer: () => ({}) });
      await user.click(screen.getByRole("button", { name: "Undo" }));
      expect(await screen.findByRole("heading", { name: "Where jobs run" })).toBeTruthy();
      expect(calls("undoAnswer")).toEqual([undo]);
    });

    it("keeps both, and offers another question only when there is one", async () => {
      host({
        homeQuestion: () => question(),
        answerQuestion: () => {
          answers.homeQuestion = () => question("q2");
          return { id: "q1", archived: null, reviews: [] };
        },
      });
      const user = userEvent.setup();
      renderHome();
      await user.click(await screen.findByRole("button", { name: "Both are true" }));
      expect(await screen.findByRole("heading", { name: "Both notes are kept" })).toBeTruthy();
      expect(calls("answerQuestion")).toEqual([{ id: "q1", expected: "possible", keep: null }]);
      await user.click(await screen.findByRole("button", { name: "Next question" }));
      expect(screen.getByRole("heading", { name: "Where jobs run" })).toBeTruthy();
    });

    it("Not now is kept on this computer and changes no note", async () => {
      host({
        homeQuestion: (({ skip }: { skip: string[] }) =>
          skip.includes("q1") ? null : question()) as never,
      });
      const user = userEvent.setup();
      renderHome();
      await user.click(await screen.findByRole("button", { name: "Not now" }));
      expect(await screen.findByRole("heading", { name: "Left for later" })).toBeTruthy();
      expect(JSON.parse(localStorage.getItem("kepler.homeLater") ?? "[]")).toEqual(["q1"]);
      await user.click(screen.getByRole("button", { name: "Undo" }));
      expect(await screen.findByRole("heading", { name: "Where jobs run" })).toBeTruthy();
      expect(JSON.parse(localStorage.getItem("kepler.homeLater") ?? "[]")).toEqual([]);
      expect(calls("answerQuestion")).toEqual([]);
    });

    it("says why an answer failed and changes nothing", async () => {
      host({
        homeQuestion: () => question(),
        answerQuestion: () => {
          throw new RpcError("This review changed.", "changed_elsewhere");
        },
      });
      const user = userEvent.setup();
      renderHome();
      await user.click(await screen.findByRole("button", { name: /^PostgreSQL/ }));
      expect((await screen.findByRole("alert")).textContent).toBe("This review changed.");
      expect(screen.getByRole("heading", { name: "Where jobs run" })).toBeTruthy();
    });
  });
});

describe("project icons", () => {
  it("draws the folder for no icon and for a name it doesn't know", () => {
    const { container } = render(
      <>
        <ProjectIcon project={project("a", "A")} />
        <ProjectIcon project={project("b", "B", "jupiter-bands")} />
        <ProjectIcon project={project("c", "C", "code")} />
      </>,
    );
    const [none, unknown, code] = [...container.querySelectorAll("svg")].map((s) => s.innerHTML);
    expect(unknown).toBe(none);
    expect(code).not.toBe(none);
  });
});
