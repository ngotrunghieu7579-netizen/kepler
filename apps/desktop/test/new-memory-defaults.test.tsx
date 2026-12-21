import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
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
import { ABOUT_ME } from "../src/renderer/src/sheets/BulkBar";
import { defaultProject, NewMemoryPage } from "../src/renderer/src/sheets/NewMemoryPage";
import { AppStateProvider } from "../src/renderer/src/state/AppStateProvider";
import {
  type AppState,
  initialState,
  NEW_PROJECT,
  useAppState,
} from "../src/renderer/src/state/app-state";

const PROJECTS = [
  { id: "p1", name: "Thesis", color: "slate-blue", archived: false },
  { id: "p2", name: "Quán", color: "sage", archived: false },
];

const base = initialState(true, true);
const on = (over: Partial<AppState>) => ({ ...base, ...over });

describe("defaultProject: where a new memory goes unless chosen", () => {
  it("is the project whose page it was started from", () => {
    expect(defaultProject(on({ sheet: "projects", sheetTarget: "p2" }), PROJECTS)).toBe("p2");
    // Whatever tab of the project is open (Knowledge, Handoffs…): the target is the project.
    expect(
      defaultProject(
        on({ sheet: "projects", sheetTarget: "p1", projectTab: "knowledge" }),
        PROJECTS,
      ),
    ).toBe("p1");
  });

  it("is About me on the personal page, even with a planet focused", () => {
    const focus = { kind: "planet", projectId: "p1" } as const;
    expect(
      defaultProject(on({ sheet: "projects", sheetTarget: ABOUT_ME, focus }), PROJECTS),
    ).toBeNull();
  });

  it("is the project whose sessions are open", () => {
    expect(defaultProject(on({ sheet: "sessions", sessionParent: "p1" }), PROJECTS)).toBe("p1");
    expect(defaultProject(on({ sheet: "sessions", sessionParent: ABOUT_ME }), PROJECTS)).toBeNull();
    // All sessions belong to no project: the focus decides, as before.
    expect(defaultProject(on({ sheet: "sessions", sheetTarget: "s1" }), PROJECTS)).toBeNull();
  });

  it("trusts the project while the list is still loading, and drops one that is not in it", () => {
    expect(defaultProject(on({ sheet: "projects", sheetTarget: "p2" }), undefined)).toBe("p2");
    expect(defaultProject(on({ sheet: "projects", sheetTarget: "gone" }), PROJECTS)).toBeNull();
  });

  it("is not the New project form's target; the focused planet is the fallback", () => {
    const focus = { kind: "planet", projectId: "p1" } as const;
    expect(
      defaultProject(on({ sheet: "projects", sheetTarget: NEW_PROJECT, focus }), PROJECTS),
    ).toBe("p1");
    expect(defaultProject(on({ focus }), PROJECTS)).toBe("p1");
    expect(defaultProject(on({}), PROJECTS)).toBeNull();
  });
});

/** What the project page's buttons do: dispatch a plain newMemory, nothing else. */
function Start() {
  const [state, dispatch] = useAppState();
  return (
    <>
      <button type="button" onClick={() => dispatch({ type: "newMemory" })}>
        New memory
      </button>
      {state.editing === "new" && <NewMemoryPage />}
    </>
  );
}

describe("a new memory started from inside a project", () => {
  beforeEach(() => {
    localStorage.clear();
    host.handlers = { listProjects: () => PROJECTS };
  });
  afterEach(cleanup);

  const open = (over: Partial<AppState>) =>
    render(
      <QueryClientProvider client={createQueryClient()}>
        <AppStateProvider initial={on(over)}>
          <Start />
        </AppStateProvider>
      </QueryClientProvider>,
    );

  const chosenProject = async () =>
    (await screen.findAllByRole("button", { pressed: true })).map((b) => b.textContent);

  it("is saved in that project", async () => {
    const user = userEvent.setup();
    open({ sheet: "projects", sheetTarget: "p2", projectTab: "knowledge" });
    await user.click(screen.getByRole("button", { name: "New memory" }));
    await screen.findByRole("button", { name: /Quán/ });
    expect(await chosenProject()).toContain("Quán");
    expect(await chosenProject()).not.toContain("Thesis");
  });

  it("is saved in About me from the personal page", async () => {
    const user = userEvent.setup();
    open({
      sheet: "projects",
      sheetTarget: ABOUT_ME,
      focus: { kind: "planet", projectId: "p1" },
    });
    await user.click(screen.getByRole("button", { name: "New memory" }));
    await screen.findByRole("button", { name: /Quán/ });
    const pressed = await chosenProject();
    expect(pressed.some((t) => t?.includes("About me"))).toBe(true);
    expect(pressed).not.toContain("Thesis");
  });
});
