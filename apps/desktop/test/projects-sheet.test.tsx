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
      project("new", { name: p.name as string, color: (p.color as never) ?? "mauve" }),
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

/** Opens the Thesis page from the rows, at a tab when one is named. */
async function openThesis(
  user: ReturnType<typeof userEvent.setup>,
  tab?: "Overview" | "Memories" | "Sessions" | "Settings",
) {
  await user.click(await screen.findByRole("button", { name: "Thesis" }));
  await screen.findByRole("heading", { name: "Thesis", level: 2 });
  if (tab) await user.click(screen.getByRole("tab", { name: tab }));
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

describe("the Projects sheet rows", () => {
  it("show name, ramp swatch, counts and last activity; About me comes first", async () => {
    renderSheet();
    await screen.findByText("Active yesterday");
    expect(screen.getByRole("button", { name: "New project" })).toBeTruthy();
    const tiles = within(screen.getByRole("list", { name: "Projects" })).getAllByRole("listitem");
    expect(within(tiles[0] as HTMLElement).getByRole("button", { name: "About me" })).toBeTruthy();
    // About me counts the memories that belong to no project.
    expect(tiles[0]?.textContent).toContain("2 memories");

    const thesis = tiles.find((t) =>
      within(t).queryByRole("button", { name: "Thesis" }),
    ) as HTMLElement;
    expect(thesis.textContent).toContain("20 memories");
    expect(thesis.textContent).toContain("2 sessions");
    expect(thesis.textContent).toContain("Active yesterday");
    expect(thesis.textContent).toContain("Chapters, sources and the argument.");
    expect(thesis.querySelector('[data-ramp="slate-blue"]')).toBeTruthy();

    const quan = tiles.find((t) =>
      within(t).queryByRole("button", { name: "Quán" }),
    ) as HTMLElement;
    expect(quan.querySelector('[data-ramp="sage"]')).toBeTruthy();
    expect(quan.textContent).toContain("1 memory");
    expect(quan.textContent).toContain("0 sessions");
    // Biggest first.
    expect(tiles.indexOf(thesis)).toBeLessThan(tiles.indexOf(quan));
  });

  it("About me opens its page: the memories and sessions in no project, and no Settings", async () => {
    const user = userEvent.setup();
    renderSheet();
    await user.click(await screen.findByRole("button", { name: "About me" }));
    expect(shown().sheet).toBe("projects");
    expect(await screen.findByRole("heading", { name: "About me", level: 2 })).toBeTruthy();
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual([
      "Overview",
      "Memories",
      "Sessions",
    ]);
    // No documents for About me.
    expect(screen.queryByText("Documents", { selector: "dt" })).toBeNull();
    await user.click(screen.getByRole("tab", { name: "Memories" }));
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
    // Slate blue and sage are taken: the form shows the next one.
    await waitFor(() =>
      expect((screen.getByRole("radio", { name: "Mauve" }) as HTMLInputElement).checked).toBe(true),
    );
    await user.click(screen.getByRole("button", { name: "Create project" }));
    await waitFor(() => expect(called("createProject")).toHaveLength(1));
    // No colour is sent: the host takes the first unused ramp.
    expect(called("createProject")[0]?.params).toEqual({ name: "Garden" });
    // The new project's page opens.
    expect(await screen.findByRole("button", { name: "Edit name" })).toBeTruthy();
    expect(called("getProject").map((c) => c.params.project)).toContain("new");
  });

  it("sends the ramp when one is picked, and says why a name is refused", async () => {
    host.handlers.createProject = () => {
      throw new Error('A project named "Thesis" already exists.');
    };
    const user = userEvent.setup();
    renderSheet();
    await user.click(await screen.findByRole("button", { name: "New project" }));
    await user.type(screen.getByLabelText("Name"), "Thesis");
    await user.click(screen.getByRole("radio", { name: "Moss" }));
    await user.click(screen.getByRole("button", { name: "Create project" }));
    expect((await screen.findByRole("alert")).textContent).toContain("already exists");
    expect(called("createProject")[0]?.params).toEqual({ name: "Thesis", color: "moss" });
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
  it("Show in space closes the sheet and focuses the planet", async () => {
    const user = userEvent.setup();
    renderSheet();
    await openThesis(user);
    await user.click(screen.getByRole("button", { name: "Show in space" }));
    expect(shown()).toMatchObject({ sheet: null, focus: { kind: "planet", projectId: "thesis" } });
  });

  it("has no Show in space where the space can't be drawn", async () => {
    const user = userEvent.setup();
    renderSheet({ webgl: false });
    await openThesis(user);
    expect(screen.queryByRole("button", { name: "Show in space" })).toBeNull();
  });

  it("the ramp picker shows the ten ramps and saves the choice", async () => {
    const user = userEvent.setup();
    renderSheet();
    await openThesis(user, "Settings");
    const picker = screen.getByRole("radiogroup", { name: "Ramp" });
    expect(within(picker).getAllByRole("radio")).toHaveLength(10);
    expect(
      (within(picker).getByRole("radio", { name: "Slate blue" }) as HTMLInputElement).checked,
    ).toBe(true);
    await user.click(within(picker).getByRole("radio", { name: "Mauve" }));
    await waitFor(() => expect(called("updateProject")).toHaveLength(1));
    expect(called("updateProject")[0]?.params).toEqual({ project: "thesis", color: "mauve" });
  });

  it("surface shows Automatic and is saved as null", async () => {
    serve([{ ...THESIS, surface: "granite" }, QUAN, OLD]);
    const user = userEvent.setup();
    renderSheet();
    await openThesis(user, "Settings");
    const surface = screen.getByLabelText("Surface") as HTMLSelectElement;
    // A surface set elsewhere is shown, not lost.
    expect(surface.value).toBe("granite");
    expect(within(surface).getByRole("option", { name: "Automatic" })).toBeTruthy();
    await user.selectOptions(surface, "Automatic");
    await waitFor(() => expect(called("updateProject")).toHaveLength(1));
    expect(called("updateProject")[0]?.params).toEqual({ project: "thesis", surface: null });
  });

  it("surface offers only Automatic until milestone 4 adds the set", async () => {
    const user = userEvent.setup();
    renderSheet();
    await openThesis(user, "Settings");
    const surface = screen.getByLabelText("Surface");
    expect(
      within(surface)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Automatic"]);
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
    await user.click(screen.getByRole("radio", { name: /Sage/ }));
    const toast = await screen.findByRole("status", { name: "Undo" });
    expect(within(toast).getByText("Changed “Thesis”")).toBeTruthy();
    await user.click(within(toast).getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(called("updateProject").at(-1)?.params).toEqual({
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

  it("Sessions lists the project's sessions by day, newest first, and none from other projects", async () => {
    const user = userEvent.setup();
    renderSheet();
    await openThesis(user, "Sessions");
    const titles = (
      await screen.findAllByText(/Outline the chapters|Fix the bibliography|Unfiled/)
    ).map((el) => el.textContent);
    expect(titles).toEqual(["Outline the chapters", "Fix the bibliography"]);
    expect(called("listSessionRows").at(-1)?.params).toEqual({ project: "thesis" });
    // A session opens in place, and Open session goes to its page.
    const row = screen.getByRole("button", { name: /Outline the chapters/ });
    expect(row.getAttribute("aria-expanded")).toBe("false");
    await user.click(row);
    expect(row.getAttribute("aria-expanded")).toBe("true");
    // Closed cards stay in the page (inert) so they can animate shut; jsdom ignores inert.
    const card = within(row.closest("li") as HTMLElement);
    await user.click(card.getByRole("button", { name: "Open session" }));
    expect(shown()).toMatchObject({ sheet: "sessions", sheetTarget: "s1" });
  });

  it("Overview counts the project's memories and sessions; a kind opens Memories at that kind", async () => {
    const user = userEvent.setup();
    renderSheet();
    await openThesis(user);
    expect(screen.getByRole("tab", { name: "Overview" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    const totals = await screen.findByText("Memories", { selector: "dt" });
    expect(totals.nextElementSibling?.textContent).toBe("2");
    expect(screen.getByText("Sessions", { selector: "dt" }).nextElementSibling?.textContent).toBe(
      "2",
    );
    expect(
      screen.getByRole("group", { name: /2 memories added in the last 90 days/ }),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /^Decisions, 1/ }));
    expect(screen.getByRole("tab", { name: "Memories" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(screen.getByRole("button", { name: /Decisions/, pressed: true })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Memory c/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Memory e/ })).toBeNull();
  });

  it("a bar of the chart opens the memories added that day, and the chip clears it", async () => {
    const user = userEvent.setup();
    renderSheet();
    await openThesis(user);
    await user.click(await screen.findByRole("button", { name: "7 days" }));
    const day = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" }).format(
      new Date(NOW - 2 * 86_400_000),
    );
    await user.click(screen.getByRole("button", { name: `${day}: 1 memory. Show them` }));
    expect(screen.getByRole("tab", { name: "Memories" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    // Memory c was added two days ago; memory e four days ago is left out.
    expect(screen.getByRole("button", { name: /Memory c/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Memory e/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: `Added ${day}. Clear` }));
    expect(screen.getByRole("button", { name: /Memory e/ })).toBeTruthy();
  });

  it("an empty bar opens nothing", async () => {
    const user = userEvent.setup();
    renderSheet();
    await openThesis(user);
    await user.click(await screen.findByRole("button", { name: "7 days" }));
    const day = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" }).format(
      new Date(NOW - 5 * 86_400_000),
    );
    await user.click(screen.getByRole("button", { name: `${day}: 0 memories` }));
    expect(screen.getByRole("tab", { name: "Overview" }).getAttribute("aria-selected")).toBe(
      "true",
    );
  });

  it("Memories searches and opens a memory in the reading panel", async () => {
    const user = userEvent.setup();
    renderSheet();
    await openThesis(user, "Memories");
    expect(await screen.findByRole("button", { name: /Memory e/ })).toBeTruthy();
    await user.type(screen.getByRole("searchbox"), "memory c");
    expect(screen.queryByRole("button", { name: /Memory e/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: /Memory c/ }));
    expect(shown()).toMatchObject({ selectedMemoryId: "c" });
  });

  it("the tabs move with the arrow keys", async () => {
    const user = userEvent.setup();
    renderSheet();
    await openThesis(user);
    screen.getByRole("tab", { name: "Overview" }).focus();
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement?.textContent).toBe("Memories");
    await user.keyboard("{End}");
    expect(screen.getByRole("tab", { name: "Settings" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement?.textContent).toBe("Overview");
  });
});

describe("archiving", () => {
  it("Archive project hides it and offers Undo; Show archived lists it with Restore", async () => {
    const user = userEvent.setup();
    renderSheet();
    await openThesis(user, "Settings");
    await user.click(screen.getByRole("button", { name: "Archive project" }));
    await waitFor(() => expect(called("archiveProject")).toHaveLength(1));
    expect(called("archiveProject")[0]?.params).toEqual({ project: "thesis" });
    // Back on the tiles, with the undo toast.
    expect(await screen.findByRole("button", { name: "New project" })).toBeTruthy();
    expect(await screen.findByText("Archived “Thesis”")).toBeTruthy();

    // Archived projects stay out of the tiles until asked for.
    expect(screen.queryByRole("region", { name: "Archived projects" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Show archived" }));
    const archived = screen.getByRole("region", { name: "Archived projects" });
    expect(within(archived).getByText("Old idea")).toBeTruthy();
    await user.click(within(archived).getByRole("button", { name: "Restore Old idea" }));
    await waitFor(() => expect(called("restoreProject")).toHaveLength(1));
    expect(called("restoreProject")[0]?.params).toEqual({ project: "old" });
  });

  it("Show archived says so when there are none", async () => {
    serve([THESIS, QUAN]);
    const user = userEvent.setup();
    renderSheet();
    await user.click(await screen.findByRole("button", { name: "Show archived" }));
    expect(screen.getByText("No archived projects.")).toBeTruthy();
  });
});
