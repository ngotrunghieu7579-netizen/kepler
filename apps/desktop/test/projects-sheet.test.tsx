import type { HostMethod, Memory, MemoryListRow, ProjectSummary } from "@kepler/backend/protocol";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
import { ProjectsSheet } from "../src/renderer/src/sheets/ProjectsSheet";
import { Shell } from "../src/renderer/src/shell/Shell";
import { Toast } from "../src/renderer/src/shell/Toast";
import { AppStateProvider } from "../src/renderer/src/state/AppStateProvider";
import { type AppState, initialState, useAppState } from "../src/renderer/src/state/app-state";

const NOW = Date.now();
const iso = (daysAgo: number) => new Date(NOW - daysAgo * 86_400_000).toISOString();

function project(id: string, over: Partial<ProjectSummary> = {}): ProjectSummary {
  return {
    id,
    slug: id,
    name: id,
    description: "",
    color: "slate-blue",
    surface: null,
    briefWith: [],
    archived: false,
    createdBy: "user",
    createdAt: iso(30),
    updatedAt: iso(30),
    paths: [],
    memoryCount: 0,
    ...over,
  };
}

function memoryRow(id: string, projectId: string | null, daysAgo = 1): MemoryListRow {
  return {
    id,
    title: `Memory ${id}`,
    snippet: "",
    kind: "note",
    projectId,
    source: "user",
    sessionId: null,
    pinned: false,
    archived: false,
    createdAt: iso(daysAgo),
    updatedAt: iso(daysAgo),
  };
}

const THESIS = project("thesis", {
  name: "Thesis",
  description: "Chapters, sources and the argument.",
  memoryCount: 20,
  paths: [String.raw`C:\Work\thesis`],
});
const QUAN = project("quan", { name: "Quán", color: "sage", memoryCount: 1 });
const OLD = project("old", { name: "Old idea", color: "iris", archived: true });

const pinnedMemory = (id: string): Memory => ({
  id,
  title: `Pinned ${id}`,
  body: "Body",
  kind: "fact",
  scope: "project",
  projectId: "thesis",
  source: "user",
  sessionId: null,
  pinned: true,
  archived: false,
  createdAt: iso(2),
  updatedAt: iso(2),
});

/** What the host answers; a test overrides single handlers after. */
function serve(
  projects: ProjectSummary[] = [THESIS, QUAN, OLD],
  overview: Partial<{ project: ProjectSummary }> = {},
) {
  const byId = new Map(projects.map((p) => [p.id, p]));
  host.handlers = {
    knowledge: (p) => {
      const memories = p.project ? ["c", "e"] : ["a", "b"];
      const empty = { items: [], total: 0, nextOffset: null };
      return {
        current: 2,
        active: 2,
        unfiled: 2,
        sections: [],
        related: [],
        subject: null,
        briefs: empty,
        suggestedSections: [],
        linkSuggestions: empty,
        disputes: empty,
        scan: { partial: false, evolutions: 0, replacements: 0 },
        suggestions: [],
        previous: empty,
        records: empty,
        lastChanged: null,
        timeline: { items: [], total: 0 },
        history: empty,
        connections: empty,
        impacts: empty,
        review: empty,
        facets: [
          {
            type: "implementation",
            total: 2,
            nextOffset: null,
            statements: memories.map((id) => ({
              text: "Evidence " + id,
              sources: [{ id, title: "Memory " + id, version: 1 }],
              support: 1,
            })),
          },
        ],
      };
    },
    listProjects: (p) => projects.filter((x) => p.include_archived || !x.archived),
    // Both honour `project`, as the host does.
    listMemoryRows: (p) =>
      [
        memoryRow("a", null, 3),
        memoryRow("b", null, 5),
        {
          ...memoryRow("c", "thesis", 2),
          kind: "decision" as const,
          source: "claude-code" as const,
        },
        memoryRow("e", "thesis", 4),
        memoryRow("d", "quan", 40),
      ].filter((m) => !p.project || m.projectId === p.project),
    listSessionRows: (p) =>
      [
        {
          id: "s1",
          projectId: "thesis",
          title: "Outline the chapters",
          startedAt: iso(1),
          endedAt: iso(1),
        },
        {
          id: "s2",
          projectId: "thesis",
          title: "Fix the bibliography",
          startedAt: iso(9),
          endedAt: iso(9),
        },
        { id: "s3", projectId: null, title: "Unfiled", startedAt: iso(0), endedAt: null },
      ]
        .map((s) => ({ client: "claude-code", summaryState: "summarized", archived: false, ...s }))
        .filter((s) => !p.project || s.projectId === p.project),
    getProject: (p) => {
      const found = byId.get(p.project as string) ?? THESIS;
      return {
        project: overview.project ?? found,
        paths: found.paths,
        pinned: [pinnedMemory("m1"), pinnedMemory("m2")],
        documents: [],
      };
    },
    createProject: (p) =>
      project("created", { name: p.name as string, color: (p.color as never) ?? "mauve" }),
    updateProject: (p) => ({ ...THESIS, ...p }),
    archiveProject: () => ({ ...THESIS, archived: true }),
    restoreProject: () => ({ ...OLD, archived: false }),
    linkPath: (p) => ({ project: "Thesis", path: p.path, movedFrom: null, filedSessions: 0 }),
    unlinkPath: () => undefined,
    updateMemory: (p) => ({ ...pinnedMemory(p.id as string), pinned: false }),
    countAll: () => ({ memories: 4, sessions: 3, projects: 2 }),
  };
}

const called = (method: HostMethod) => host.calls.filter((c) => c.method === method);

function Probe() {
  const [state] = useAppState();
  return <output data-testid="state">{JSON.stringify(state)}</output>;
}
const shown = (): AppState => JSON.parse(screen.getByTestId("state").textContent ?? "{}");

let client: QueryClient;
const kepler = {
  pickClaudeExe: async () => null,
  pickFolder: vi.fn<() => Promise<string | null>>(),
  openFolder: vi.fn<(path: string) => Promise<void>>(),
};

function renderSheet(over: Partial<AppState> = {}, withShell = false) {
  return render(
    <QueryClientProvider client={client}>
      <AppStateProvider initial={{ ...initialState(true, false), sheet: "projects", ...over }}>
        {withShell ? <Shell /> : <ProjectsSheet />}
        <Toast />
        <Probe />
      </AppStateProvider>
    </QueryClientProvider>,
  );
}

/** Opens the Thesis page from its row, at a tab when one is named. */
async function openThesis(
  user: ReturnType<typeof userEvent.setup>,
  tab?: "Overview" | "Memories" | "Sessions" | "Settings",
) {
  await user.click(await screen.findByRole("button", { name: "Thesis" }));
  await user.click(screen.getByRole("button", { name: "Open project" }));
  await screen.findByRole("heading", { name: "Thesis", level: 2 });
  if (tab === "Settings")
    await user.click(screen.getByRole("button", { name: "Project settings" }));
  else if (tab)
    await user.click(screen.getByRole("tab", { name: tab === "Memories" ? "Knowledge" : tab }));
}

beforeEach(() => {
  host.calls = [];
  client = createQueryClient();
  kepler.pickFolder.mockReset();
  kepler.openFolder.mockReset();
  Object.assign(window, { kepler });
  serve();
});
afterEach(cleanup);

describe("the Projects overview", () => {
  it("About me stays separate from the project rows and their counts", async () => {
    renderSheet();
    const grid = within(await screen.findByRole("list", { name: "Projects" }));
    expect(screen.getByRole("button", { name: "New project" })).toBeTruthy();

    // About me is the central cloud, on its own below the list, with the memories that belong to no project.
    const you = screen.getByRole("region", { name: "You" });
    const sun = within(you).getByRole("button", { name: "About me" });
    // The memories and sessions load after the projects.
    await waitFor(() => expect(sun.textContent).toContain("2 memories"));
    expect(grid.queryByRole("button", { name: "About me" })).toBeNull();
    expect(sun.querySelector('[data-project-icon="user"]')).toBeTruthy();

    // The caption counts the projects.
    expect(
      within(screen.getByRole("region", { name: /^Projects/ })).getByRole("heading", { level: 2 })
        .textContent,
    ).toContain("2");

    const thesis = grid.getByRole("button", { name: "Thesis" });
    // The figures are words, with the last activity beside them.
    expect(thesis.textContent).toContain("20 memories");
    expect(thesis.textContent).toContain("2 sessions");
    await waitFor(() => expect(thesis.textContent).toContain("Active yesterday"));
    // The description is one line on the row; a project without one shows nothing there.
    expect(thesis.textContent).toContain("Chapters, sources and the argument.");
    expect(thesis.querySelector("[data-project-icon]")).toBeTruthy();
    // The row's name is the project's; its figures describe it.
    expect(thesis.getAttribute("aria-describedby")).toBeTruthy();
    expect(
      document.getElementById(thesis.getAttribute("aria-describedby") ?? "")?.textContent,
    ).toContain("20 memories");

    const quan = grid.getByRole("button", { name: "Quán" });
    expect(quan.querySelector("[data-project-icon]")).toBeTruthy();
    expect(quan.textContent).toContain("1 memory");
    expect(quan.textContent).toContain("0 sessions");
    // Recent first by default: Thesis was active yesterday, Quán 40 days ago.
    const names = grid.getAllByRole("button").map((b) => b.textContent);
    expect(names[0]).toContain("Thesis");
    expect(names[1]).toContain("Quán");
  });

  it("draws thirty days of memories added, today at the right", async () => {
    renderSheet();
    const thesis = await screen.findByRole("button", { name: "Thesis" });
    expect(thesis.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(thesis);
    const details = document.getElementById(
      thesis.getAttribute("aria-controls") ?? "",
    ) as HTMLElement;
    expect(thesis.getAttribute("aria-expanded")).toBe("true");
    await waitFor(() => expect(within(details).getByText("2 memories added")).toBeTruthy());
    expect(within(details).getByText("Decisions")).toBeTruthy();
    expect(within(details).getByText("Notes")).toBeTruthy();
    expect(called("getProject")).toHaveLength(0);
    // Thesis has two memories in the last 30 days (2 and 4 days ago).
    await waitFor(() => expect(details.querySelectorAll("[data-on]")).toHaveLength(2));
    const bars = details.querySelectorAll("[data-on]");
    const all = [...(bars[0]?.parentElement?.children ?? [])];
    expect(all).toHaveLength(30);
    expect(all.indexOf(bars[1] as Element)).toBe(30 - 1 - 2);
    expect(all.indexOf(bars[0] as Element)).toBe(30 - 1 - 4);
  });

  it("expands and collapses by keyboard without losing focus or exposing a hidden action", async () => {
    const user = userEvent.setup();
    renderSheet();
    const row = await screen.findByRole("button", { name: "Quán" });
    row.focus();
    await user.keyboard("{Enter}");
    expect(screen.getByText("0 memories added")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open project" })).toBeTruthy();
    await user.keyboard(" ");
    expect(document.activeElement).toBe(row);
    expect(row.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("button", { name: "Open project" })).toBeNull();
  });

  it("sorts by name and by memories; a filter narrows the rows and says when none match", async () => {
    const user = userEvent.setup();
    renderSheet();
    const grid = within(await screen.findByRole("list", { name: "Projects" }));
    await user.click(screen.getByRole("button", { name: "Sort projects" }));
    await user.click(screen.getByRole("menuitemradio", { name: "Name" }));
    const order = () => grid.getAllByRole("button").map((b) => b.textContent ?? "");
    expect(order()[0]).toMatch(/^Quán/);
    expect(order()[1]).toMatch(/^Thesis/);
    await user.click(screen.getByRole("button", { name: "Sort projects" }));
    await user.click(screen.getByRole("menuitemradio", { name: "Most memories" }));
    expect(order()[0]).toMatch(/^Thesis/);

    const field = screen.getByRole("searchbox", { name: "Filter projects" });
    await user.type(field, "qu");
    expect(grid.getAllByRole("button")).toHaveLength(1);
    // Filtering the first star out must not recolor the remaining one.
    expect(
      grid.getByRole("button", { name: "Quán" }).querySelector("[data-project-icon]"),
    ).toBeTruthy();
    // About me is not a project: a filter that isn't part of its name hides it.
    expect(screen.queryByRole("region", { name: "You" })).toBeNull();
    await user.clear(field);
    await user.type(field, "zzz");
    expect(screen.getByText("No project matches")).toBeTruthy();
    // Esc empties the filter and leaves the sheet where it is.
    await user.keyboard("{Escape}");
    expect((field as HTMLInputElement).value).toBe("");
    expect(shown().sheet).toBe("projects");
    expect(screen.getByRole("region", { name: "You" })).toBeTruthy();
  });

  it("Active and Archived are tabs that the arrow keys move", async () => {
    const user = userEvent.setup();
    renderSheet();
    await screen.findByRole("list", { name: "Projects" });
    const active = screen.getByRole("tab", { name: "Active" });
    expect(active.getAttribute("aria-selected")).toBe("true");
    active.focus();
    await user.keyboard("{ArrowRight}");
    const archived = screen.getByRole("tab", { name: "Archived" });
    expect(document.activeElement).toBe(archived);
    expect(archived.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tabpanel").getAttribute("aria-labelledby")).toBe(archived.id);
    await user.keyboard("{Home}");
    expect(screen.getByRole("tab", { name: "Active" }).getAttribute("aria-selected")).toBe("true");
  });

  it("with no projects it says so, and About me stays", async () => {
    serve([]);
    renderSheet();
    expect(await screen.findByText(/No projects yet/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "About me" })).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Projects" })).toBeNull();
  });

  it("About me opens its page: the memories and sessions in no project, and no Settings", async () => {
    const user = userEvent.setup();
    renderSheet();
    await user.click(await screen.findByRole("button", { name: "About me" }));
    expect(shown().sheet).toBe("projects");
    expect(await screen.findByRole("heading", { name: "You & General", level: 2 })).toBeTruthy();
    expect(screen.getAllByRole("tab").map((t) => t.getAttribute("aria-label"))).toEqual([
      "Sessions",
      "Knowledge",
      "Handoffs",
    ]);
    // No documents for About me.
    expect(screen.queryByText("Documents", { selector: "dt" })).toBeNull();
    await user.click(screen.getByRole("tab", { name: "Knowledge" }));
    expect(await screen.findByRole("button", { name: /Memory a/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Memory b/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Memory c/ })).toBeNull();
    await user.click(screen.getByRole("tab", { name: "Sessions" }));
    expect(await screen.findByText("Unfiled")).toBeTruthy();
    expect(screen.queryByText("Outline the chapters")).toBeNull();
    // Back goes to the rows.
    await user.click(screen.getByRole("button", { name: "All projects" }));
    expect(await screen.findByRole("list", { name: "Projects" })).toBeTruthy();
  });

  it("opens at the project the palette named", async () => {
    renderSheet({ sheetTarget: "thesis" });
    expect(await screen.findByRole("heading", { name: "Thesis", level: 2 })).toBeTruthy();
  });

  it("renders through the shell's Projects slot", async () => {
    renderSheet({}, true);
    expect(await screen.findByRole("button", { name: "New project" })).toBeTruthy();
  });
});

describe("New project", () => {
  it("with a name creates it with the first unused ramp", async () => {
    const user = userEvent.setup();
    renderSheet();
    await user.click(await screen.findByRole("button", { name: "New project" }));
    await user.type(screen.getByLabelText("Name"), "  Garden  ");
    await user.click(screen.getByRole("button", { name: "Choose project icon and colour" }));
    expect(screen.getByRole("button", { name: "Orange" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Create project" }));
    await waitFor(() =>
      expect(called("createProject")[0]?.params).toMatchObject({
        name: "Garden",
        color: "mauve",
        surface: "folder",
      }),
    );
    // The new project's page opens.
    expect(await screen.findByRole("button", { name: "Edit name" })).toBeTruthy();
    expect(called("getProject").map((c) => c.params.project)).toContain("created");
  });

  it("sends the ramp when one is picked, and says why a name is refused", async () => {
    host.handlers.createProject = () => {
      throw new Error('A project named "Thesis" already exists.');
    };
    const user = userEvent.setup();
    renderSheet();
    await user.click(await screen.findByRole("button", { name: "New project" }));
    await user.type(screen.getByLabelText("Name"), "Thesis");
    await user.click(screen.getByRole("button", { name: "Choose project icon and colour" }));
    await user.click(screen.getByRole("button", { name: "Yellow" }));
    await user.click(screen.getByRole("button", { name: "book" }));
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Create project" }));
    expect((await screen.findByRole("alert")).textContent).toContain("already exists");
    expect(called("createProject")[0]?.params).toEqual({
      name: "Thesis",
      color: "moss",
      surface: "book",
    });
  });

  it("keeps Create off until there is a name, and Esc closes the form only", async () => {
    const user = userEvent.setup();
    renderSheet();
    await user.click(await screen.findByRole("button", { name: "New project" }));
    expect(
      (screen.getByRole("button", { name: "Create project" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("form", { name: "New project" })).toBeNull();
  });
});

describe("a project's page", () => {
  it("replaces the scene controls with the project icon picker", async () => {
    const user = userEvent.setup();
    renderSheet();
    await openThesis(user, "Settings");
    expect(screen.queryByText(/Show in space|Orbit colour|^Surface$/)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Change icon and colour" }));
    expect(
      within(screen.getByRole("group", { name: "Colour" })).getAllByRole("button"),
    ).toHaveLength(9);
    expect(
      within(screen.getByRole("group", { name: "Colour" }))
        .getAllByRole("button")
        .map((b) => b.getAttribute("aria-label")),
    ).toEqual(["Red", "Orange", "Yellow", "Green", "Teal", "Blue", "Purple", "Pink", "No colour"]);

    await user.click(screen.getByRole("button", { name: "book" }));
    await waitFor(() =>
      expect(called("updateProject")[0]?.params).toMatchObject({
        project: "thesis",
        surface: "book",
      }),
    );
  });
  it("briefing scope adds and removes other projects", async () => {
    const user = userEvent.setup();
    renderSheet();
    await openThesis(user, "Settings");
    const scope = screen.getByRole("group", { name: "Briefing scope" });
    // The project itself is not offered, and archived ones are not.
    expect(within(scope).getAllByRole("checkbox")).toHaveLength(1);
    await user.click(within(scope).getByRole("checkbox", { name: "Quán" }));
    await waitFor(() => expect(called("updateProject")).toHaveLength(1));
    expect(called("updateProject")[0]?.params).toEqual({ project: "thesis", brief_with: ["quan"] });
  });

  it("two quick ticks are both saved, one after the other (UI-29)", async () => {
    const extra = project("cafe", { name: "Cafe", color: "sage" });
    serve([THESIS, QUAN, extra, OLD]);
    const user = userEvent.setup();
    renderSheet();
    await openThesis(user, "Settings");
    const scope = screen.getByRole("group", { name: "Briefing scope" });
    await user.click(within(scope).getByRole("checkbox", { name: "Quán" }));
    await user.click(within(scope).getByRole("checkbox", { name: "Cafe" }));
    expect(
      (within(scope).getByRole("checkbox", { name: "Quán" }) as HTMLInputElement).checked,
    ).toBe(true);
    await waitFor(() => expect(called("updateProject")).toHaveLength(2));
    expect(called("updateProject")[1]?.params).toEqual({
      project: "thesis",
      brief_with: ["quan", "cafe"],
    });
  });

  it("a briefing scope save that fails unticks the box again and says why (C-M1)", async () => {
    host.handlers.updateProject = () => {
      throw new Error("The back end didn't answer in time.");
    };
    const user = userEvent.setup();
    renderSheet();
    await openThesis(user, "Settings");
    const scope = screen.getByRole("group", { name: "Briefing scope" });
    const box = within(scope).getByRole("checkbox", { name: "Quán" }) as HTMLInputElement;
    await user.click(box);
    expect(await screen.findByText(/Couldn't save it\./)).toBeTruthy();
    await waitFor(() => expect(box.checked).toBe(false));
  });

  it("a look change has an Undo that puts back only the ramp (UI-17)", async () => {
    let stored = { ...THESIS };
    serve();
    host.handlers.getProject = () => ({ project: stored, paths: [], pinned: [], documents: [] });
    host.handlers.updateProject = (p) => {
      const { project: _id, brief_with, ...rest } = p as Record<string, unknown>;
      stored = { ...stored, ...rest, ...(brief_with ? { briefWith: brief_with as string[] } : {}) };
      return stored;
    };
    const user = userEvent.setup();
    renderSheet();
    await openThesis(user, "Settings");
    await user.click(screen.getByRole("button", { name: "Change icon and colour" }));
    await user.click(screen.getByRole("button", { name: "Green" }));
    await user.keyboard("{Escape}");
    const toast = await screen.findByRole("status", { name: "Undo" });
    expect(within(toast).getByText("Changed “Thesis”")).toBeTruthy();
    await user.click(within(toast).getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(called("updateProject").at(-1)?.params).toMatchObject({
        project: "thesis",
        color: "slate-blue",
      }),
    );
  });

  it("Enter then leaving the name field saves once (UI-45)", async () => {
    const user = userEvent.setup();
    renderSheet();
    await openThesis(user);
    await user.click(screen.getByRole("button", { name: "Edit name" }));
    const field = screen.getByLabelText("Name");
    await user.clear(field);
    await user.type(field, "Dissertation");
    fireEvent.keyDown(field, { key: "Enter" });
    fireEvent.blur(field);
    await waitFor(() => expect(called("updateProject")).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(called("updateProject")).toHaveLength(1);
  });

  it("briefing scope removes a project that is ticked", async () => {
    serve([{ ...THESIS, briefWith: ["quan"] }, QUAN, OLD]);
    const user = userEvent.setup();
    renderSheet();
    await openThesis(user, "Settings");
    const box = screen.getByRole("checkbox", { name: "Quán" }) as HTMLInputElement;
    expect(box.checked).toBe(true);
    await user.click(box);
    await waitFor(() => expect(called("updateProject")).toHaveLength(1));
    expect(called("updateProject")[0]?.params).toEqual({ project: "thesis", brief_with: [] });
  });

  it("Link a folder… calls linkPath with the picked path; Unlink removes it", async () => {
    const picked = String.raw`C:\Work\notes`;
    kepler.pickFolder.mockResolvedValue(picked);
    host.handlers.linkPath = (p) => ({
      project: "Thesis",
      path: p.path,
      movedFrom: "Quán",
      filedSessions: 2,
    });
    const user = userEvent.setup();
    renderSheet();
    await openThesis(user, "Settings");
    expect(screen.getByText(String.raw`C:\Work\thesis`)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Link a folder…" }));
    await waitFor(() => expect(called("linkPath")).toHaveLength(1));
    expect(called("linkPath")[0]?.params).toEqual({ project: "thesis", path: picked });
    // The page says what happened; the Undo toast names the folder too (UI-17).
    const status = await screen.findByText(/^Linked C:.*It was linked to Quán\./);
    expect(status.textContent).toContain("It was linked to Quán.");
    expect(status.textContent).toContain("2 sessions in it are now filed here.");

    await user.click(screen.getByRole("button", { name: "Unlink" }));
    await waitFor(() => expect(called("unlinkPath")).toHaveLength(1));
    expect(called("unlinkPath")[0]?.params).toEqual({
      project: "thesis",
      path: String.raw`C:\Work\thesis`,
    });
  });

  it("a cancelled folder picker links nothing, and Open in Explorer asks the shell", async () => {
    kepler.pickFolder.mockResolvedValue(null);
    kepler.openFolder.mockResolvedValue(undefined);
    const user = userEvent.setup();
    renderSheet();
    await openThesis(user, "Settings");
    await user.click(screen.getByRole("button", { name: "Link a folder…" }));
    await user.click(screen.getByRole("button", { name: "Open in Explorer" }));
    expect(kepler.openFolder).toHaveBeenCalledWith(String.raw`C:\Work\thesis`);
    expect(called("linkPath")).toHaveLength(0);
  });

  it("says why a folder can't be opened", async () => {
    kepler.openFolder.mockRejectedValue(new Error("That folder isn't there any more."));
    const user = userEvent.setup();
    renderSheet();
    await openThesis(user, "Settings");
    await user.click(screen.getByRole("button", { name: "Open in Explorer" }));
    expect((await screen.findByRole("alert")).textContent).toContain("isn't there any more");
  });

  it("clicking the name edits it; Enter saves; Esc leaves it alone", async () => {
    const user = userEvent.setup();
    // Through the shell, so the window's own Esc listener (useShortcuts) is there to be kept out.
    renderSheet({}, true);
    await openThesis(user);
    await user.click(screen.getByRole("button", { name: "Edit name" }));
    await user.keyboard("{Escape}");
    expect(called("updateProject")).toHaveLength(0);
    // Esc ended the edit, not the sheet.
    expect(shown().sheet).toBe("projects");
    expect(screen.queryByLabelText("Name")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Edit name" }));
    const field = screen.getByLabelText("Name");
    await user.clear(field);
    await user.type(field, "Dissertation{Enter}");
    await waitFor(() => expect(called("updateProject")).toHaveLength(1));
    expect(called("updateProject")[0]?.params).toEqual({ project: "thesis", name: "Dissertation" });
    expect(await screen.findByRole("heading", { name: "Dissertation", level: 2 })).toBeTruthy();
    // With nothing being edited, Esc is the window's again: back to the projects (UI-39), then
    // it closes the sheet.
    await user.keyboard("{Escape}");
    expect(shown().sheet).toBe("projects");
    expect(screen.queryByRole("heading", { name: "Dissertation", level: 2 })).toBeNull();
    await user.keyboard("{Escape}");
    expect(shown().sheet).toBeNull();
  });

  it("saves the description when the field is left", async () => {
    const user = userEvent.setup();
    renderSheet();
    await openThesis(user);
    await user.click(screen.getByRole("button", { name: "Edit description" }));
    const field = screen.getByLabelText("Description");
    await user.clear(field);
    await user.type(field, "New words");
    await user.tab();
    await waitFor(() => expect(called("updateProject")).toHaveLength(1));
    expect(called("updateProject")[0]?.params).toEqual({
      project: "thesis",
      description: "New words",
    });
  });

  it("lists pinned memories, opens one, and unpins", async () => {
    const user = userEvent.setup();
    renderSheet();
    await openThesis(user, "Settings");
    await user.click(screen.getByRole("button", { name: "Pinned m1" }));
    expect(shown().selectedMemoryId).toBe("m1");
    await user.click(screen.getByRole("button", { name: "Unpin “Pinned m2”" }));
    await waitFor(() => expect(called("updateMemory")).toHaveLength(1));
    expect(called("updateMemory")[0]?.params).toMatchObject({ id: "m2", pinned: false });
  });

  it("says so when an unpin fails (UI-42)", async () => {
    const user = userEvent.setup();
    renderSheet();
    await openThesis(user, "Settings");
    host.handlers.updateMemory = () => {
      throw new Error("The back end is restarting.");
    };
    await user.click(await screen.findByRole("button", { name: "Unpin “Pinned m2”" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Couldn't unpin it.");
  });

  it("expands a project's subagents in place and opens their session", async () => {
    const user = userEvent.setup();
    const common = {
      client: "codex",
      projectId: "thesis",
      summaryState: "summarized",
      archived: false,
      endedAt: null,
    };
    host.handlers.listSessionRows = () => [
      {
        ...common,
        id: "worker",
        parentSessionId: "main",
        title: "Review citations",
        startedAt: iso(1),
      },
      { ...common, id: "main", title: "Outline chapters", startedAt: iso(9) },
    ];
    renderSheet();
    await openThesis(user, "Sessions");
    const toggle = await screen.findByRole("button", { name: "1 subagent" });
    expect(screen.queryByText("Review citations")).toBeNull();
    await user.click(toggle);
    const child = screen.getByRole("button", { name: /Review citations/ });
    await user.click(child);
    expect(child.getAttribute("aria-pressed")).toBe("true");
    await user.click(toggle);
    expect(screen.queryByText("Review citations")).toBeNull();
  });

  it("Sessions lists the project's sessions by day, newest first, and none from other projects", async () => {
    const user = userEvent.setup();
    renderSheet();
    await openThesis(user, "Sessions");
    const titles = (
      await screen.findAllByText(/Outline the chapters|Fix the bibliography|Unfiled/)
    ).map((el) => el.textContent);
    expect(titles).toEqual(["Outline the chapters", "Fix the bibliography"]);
    expect(called("listSessionRows").at(-1)?.params).toEqual({ project: "thesis" });
    await user.click(screen.getByRole("button", { name: /Outline the chapters/ }));
    expect(shown().sheet).toBe("projects");
    expect(
      screen.getByRole("button", { name: /Outline the chapters/ }).getAttribute("aria-pressed"),
    ).toBe("true");
    await user.keyboard("{ArrowDown}");
    expect(
      screen.getByRole("button", { name: /Fix the bibliography/ }).getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("presents seven destinations and links the consolidated overview to its sources", async () => {
    const user = userEvent.setup();
    renderSheet();
    await openThesis(user);
    expect(screen.getAllByRole("tab").map((t) => t.getAttribute("aria-label"))).toEqual([
      "Overview",
      "Sessions",
      "Knowledge",
      "Handoffs",
      "Code",
      "Skills",
      "Docs",
    ]);
    expect(await screen.findByRole("heading", { name: /Project knowledge/ })).toBeTruthy();
    expect(await screen.findByText("Evidence c")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /All knowledge/ }));
    expect(screen.getByRole("tab", { name: "Knowledge", selected: true })).toBeTruthy();
    await user.click(await screen.findByRole("button", { name: "Source 1: Memory c" }));
    await user.click(screen.getByRole("button", { name: "Open memory", hidden: true }));
    expect(shown().selectedMemoryId).toBe("c");
  });
  it("lets people open the session feed without the former chart filters", async () => {
    const user = userEvent.setup();
    renderSheet();
    await openThesis(user);
    await user.click(await screen.findByRole("button", { name: /All sessions/ }));
    expect(screen.getByRole("tab", { name: "Sessions", selected: true })).toBeTruthy();
    expect(await screen.findByText("Outline the chapters")).toBeTruthy();
  });
  it("searches original records inside Knowledge and opens them in the reading panel", async () => {
    const user = userEvent.setup();
    renderSheet();
    await openThesis(user, "Memories");
    await user.click(await screen.findByRole("button", { name: "More" }));
    await user.click(screen.getByRole("menuitem", { name: "All memories" }));
    expect(await screen.findByRole("option", { name: /Memory e/ })).toBeTruthy();
    await user.type(screen.getByRole("searchbox", { name: "Search records" }), "memory c");
    expect(screen.queryByRole("option", { name: /Memory e/ })).toBeNull();
    await user.dblClick(screen.getByRole("option", { name: /Memory c/ }));
    expect(shown().selectedMemoryId).toBe("c");
    await user.click(screen.getByRole("tab", { name: "Code" }));
    await user.click(screen.getByRole("tab", { name: "Knowledge" }));
    expect(await screen.findByRole("searchbox", { name: "Search records" })).toBeTruthy();
  });

  it("traces recorded commits and skills back to the right project session", async () => {
    const user = userEvent.setup();
    host.handlers.listSessionRows = () => [
      {
        id: "session-1",
        title: "Read the spec",
        projectId: "thesis",
        client: "codex",
        startedAt: iso(1),
        endedAt: iso(1),
        archived: false,
        summaryState: "summarized",
        code: [
          {
            kind: "commit",
            ref: "beef1234",
            repo: "local",
            title: "Document shortcuts",
            url: null,
            at: iso(1),
          },
        ],
        skills: [{ name: "navigation-review", skillId: null }],
      },
    ];
    renderSheet();
    await openThesis(user);
    await user.click(screen.getByRole("tab", { name: "Code" }));
    expect(await screen.findByRole("heading", { name: "Document shortcuts" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Open session" }));
    expect(screen.getByRole("tab", { name: "Sessions", selected: true })).toBeTruthy();
    await user.click(screen.getByRole("tab", { name: "Skills" }));
    expect(await screen.findByRole("heading", { name: "navigation-review" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /Read the spec/ }));
    expect(screen.getByRole("tab", { name: "Sessions", selected: true })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Read the spec/ }).getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  it("the tabs move with the arrow keys", async () => {
    const user = userEvent.setup();
    renderSheet();
    await openThesis(user);
    screen.getByRole("tab", { name: "Overview" }).focus();
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Sessions");
    await user.keyboard("{End}");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Docs");
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Overview");
  });
});

describe("archiving", () => {
  it("Archive project hides it and offers Undo; the Archived tab lists it with Restore", async () => {
    const user = userEvent.setup();
    renderSheet();
    await openThesis(user, "Settings");
    await user.click(screen.getByRole("button", { name: "Archive project" }));
    await waitFor(() => expect(called("archiveProject")).toHaveLength(1));
    expect(called("archiveProject")[0]?.params).toEqual({ project: "thesis" });
    // Back on the rows, with the undo toast.
    expect(await screen.findByRole("button", { name: "New project" })).toBeTruthy();
    expect(await screen.findByText("Archived “Thesis”")).toBeTruthy();

    // Archived projects stay out of the rows until asked for.
    expect(screen.queryByRole("region", { name: "Archived projects" })).toBeNull();
    await user.click(screen.getByRole("tab", { name: "Archived" }));
    const archived = screen.getByRole("region", { name: "Archived projects" });
    expect(within(archived).getByText("Old idea")).toBeTruthy();
    await user.click(within(archived).getByRole("button", { name: "Restore Old idea" }));
    await waitFor(() => expect(called("restoreProject")).toHaveLength(1));
    expect(called("restoreProject")[0]?.params).toEqual({ project: "old" });
  });

  it("the Archived tab says so when there are none", async () => {
    serve([THESIS, QUAN]);
    const user = userEvent.setup();
    renderSheet();
    await user.click(await screen.findByRole("tab", { name: "Archived" }));
    expect(screen.getByText("No archived projects.")).toBeTruthy();
  });
});
