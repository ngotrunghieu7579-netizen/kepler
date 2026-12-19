import type { ProjectSummary } from "@kepler/backend/protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const call = vi.hoisted(() => vi.fn());
vi.mock("../src/renderer/src/host", () => ({ rpc: { call, onChanges: () => () => {} } }));

import { ProjectIcon } from "../src/renderer/src/components/ProjectIcon";
import { HomePage } from "../src/renderer/src/sheets/HomePage";
import { AppStateProvider } from "../src/renderer/src/state/AppStateProvider";
import {
  type AppState,
  initialState,
  NEW_PROJECT,
  useAppState,
} from "../src/renderer/src/state/app-state";

function Probe() {
  const [state] = useAppState();
  return <output data-testid="state">{JSON.stringify(state)}</output>;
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

const draft = {
  id: "h1",
  project_id: "p1",
  status: "draft",
  title: "Ship the sidebar",
  updated_at: "2026-12-19T10:00:00.000Z",
  done: 0,
  total: 2,
};

function host(alerts: number) {
  call.mockImplementation(async (method: string, params: { action?: string }) => {
    switch (method) {
      case "countAll":
        return { memories: 8, sessions: 0, projects: 2 };
      case "listProjects":
        return [project("p1", "Atlas"), project("p2", "Garden")];
      case "listSessionRows":
        return [];
      case "reviewCounts":
        return { total: alerts, alerts, enabled: true };
      case "handoff":
        if (params.action !== "list") return null;
        return {
          items: [draft],
          total: 1,
          next_offset: null,
          counts: [
            { project_id: "p1", status: "open", count: 3 },
            { project_id: "p1", status: "in_progress", count: 2 },
            { project_id: "p2", status: "completed", count: 9 },
            { project_id: "p1", status: "draft", count: 1 },
          ],
        };
      default:
        return null;
    }
  });
}

function renderHome() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <AppStateProvider initial={initialState(false, true)}>
        <HomePage />
        <Probe />
      </AppStateProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  call.mockReset();
});
afterEach(cleanup);

describe("All projects", () => {
  it("lists what needs the user: conflicts and draft handoffs", async () => {
    host(2);
    const user = userEvent.setup();
    renderHome();
    const needs = await screen.findByRole("region", { name: "Needs you" });
    expect(within(needs).getByText("2 memory conflicts to review")).toBeTruthy();
    await user.click(
      within(needs).getByRole("button", { name: /Draft handoff — Ship the sidebar/ }),
    );
    expect(shown().sheet).toBe("handoffs");
  });

  it("finds an older draft after a full page of completed work and counts only active projects", async () => {
    call.mockImplementation(async (method: string, { input }: { input?: { offset?: number } }) => {
      if (method === "handoff")
        return input?.offset
          ? { items: [draft], next_offset: null }
          : {
              items: Array.from({ length: 100 }, () => ({ ...draft, status: "completed" })),
              next_offset: 100,
            };
      if (method === "listProjects") return [project("p1", "Atlas"), project("p2", "Garden")];
      if (method === "listSessionRows")
        return [
          {
            id: "s",
            startedAt: new Date(Date.now() - 2000).toISOString(),
            projectId: "p1",
            client: "codex",
            title: "Build",
          },
        ];
      return null;
    });
    renderHome();
    expect(await screen.findByText(/^1 active project$/)).toBeTruthy();
    expect(await screen.findByRole("button", { name: /Draft handoff — Ship/ })).toBeTruthy();
  });

  it("filters by real open work, restores keyboard focus and clears an empty search", async () => {
    host(0);
    const user = userEvent.setup();
    renderHome();
    await screen.findByText("Garden");
    const trigger = screen.getByRole("button", { name: "Filter projects" });
    await user.click(trigger);
    await user.click(screen.getByRole("menuitem", { name: "Activity" }));
    await user.click(screen.getByRole("menuitemradio", { name: "Open handoffs" }));
    expect(document.activeElement).toBe(trigger);
    expect(screen.queryByText("Garden")).toBeNull();
    expect(
      within(screen.getByRole("region", { name: "Projects" })).getByText("Atlas"),
    ).toBeTruthy();
    await user.type(screen.getByRole("searchbox", { name: "Find a project" }), "Garden");
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByText("Garden")).toBeTruthy();
    expect(
      within(screen.getByRole("region", { name: "Projects" })).getByText("Atlas"),
    ).toBeTruthy();
  });

  it("hides Needs you when nothing waits", async () => {
    host(0);
    call.mockImplementation(async (method: string) =>
      method === "listProjects" ? [project("p1", "Atlas")] : null,
    );
    renderHome();
    await screen.findByText("Atlas");
    expect(screen.queryByRole("region", { name: "Needs you" })).toBeNull();
  });

  it("counts open handoffs from the server's counts, not the page it returned", async () => {
    host(0);
    renderHome();
    expect(await screen.findByText(/5 open handoffs/)).toBeTruthy();
    const card = screen.getByRole("button", { name: /^Atlas/ });
    expect(card.textContent).toContain("5 open handoffs");
    expect(screen.getByRole("button", { name: /^Garden/ }).textContent).not.toContain("open");
  });

  it("New project opens the Projects sheet on its form, and a row opens its project", async () => {
    host(0);
    const user = userEvent.setup();
    renderHome();
    await user.click(screen.getByRole("button", { name: "New project" }));
    expect(shown()).toMatchObject({ sheet: "projects", sheetTarget: NEW_PROJECT });
    await user.click(await screen.findByRole("button", { name: /^Atlas/ }));
    expect(shown()).toMatchObject({ sheet: "projects", sheetTarget: "p1" });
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
