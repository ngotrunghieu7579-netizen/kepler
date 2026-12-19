import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const call = vi.hoisted(() => vi.fn());
vi.mock("../src/renderer/src/host", () => ({ rpc: { call, onChanges: () => () => {} } }));

import { resetConnectStore } from "../src/renderer/src/data/connect";
import { invalidateFor } from "../src/renderer/src/data/queries";
import { Rail } from "../src/renderer/src/shell/Rail";
import { Shell } from "../src/renderer/src/shell/Shell";
import { chipMessage, JobStatusChip, StatusChip } from "../src/renderer/src/shell/StatusChip";
import { useShortcuts } from "../src/renderer/src/shell/useShortcuts";
import { AppStateProvider } from "../src/renderer/src/state/AppStateProvider";
import { type AppState, initialState, useAppState } from "../src/renderer/src/state/app-state";

const idle = {
  waiting: 0,
  running: 0,
  failed: 0,
  waitingForClaude: 0,
  paused: false,
  claudeCode: "connected",
  claudeDesktop: "connected",
  codex: "not_connected",
} as const;

/** Shows the state as text so a test can read what a click did. */
function Probe() {
  const [state] = useAppState();
  return <output data-testid="state">{JSON.stringify(state)}</output>;
}

function Shortcuts() {
  useShortcuts();
  return null;
}

const current = (name: string) => screen.getByRole("button", { name }).getAttribute("aria-current");

const shown = (): AppState => JSON.parse(screen.getByTestId("state").textContent ?? "{}");

function renderIn(
  ui: ReactNode,
  initial = initialState(true, true),
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  return render(
    <QueryClientProvider client={client}>
      <AppStateProvider initial={initial}>
        {ui}
        <Probe />
      </AppStateProvider>
    </QueryClientProvider>,
  );
}

// A block body: a beforeEach that returns a function has it run as cleanup, and `call.mockReset()` returns the mock.
beforeEach(() => {
  call.mockReset();
});
afterEach(() => {
  cleanup();
  resetConnectStore();
});

describe("rail", () => {
  it("opens the sheets from its buttons and Space closes the sheet", async () => {
    const user = userEvent.setup();
    renderIn(<Rail />);
    expect(current("Space")).toBe("page");

    for (const [name, sheet] of [
      ["List", "list"],
      ["Sessions", "sessions"],
      ["Projects", "projects"],
      ["Settings", "settings"],
    ] as const) {
      await user.click(screen.getByRole("button", { name }));
      expect(shown().sheet).toBe(sheet);
      expect(current(name)).toBe("page");
      expect(current("Space")).toBeNull();
    }

    await user.click(screen.getByRole("button", { name: "Space" }));
    // Settings now restores the sheet underneath it.
    expect(shown().sheet).toBe("projects");
    await user.click(screen.getByRole("button", { name: "Space" }));
    expect(shown().sheet).toBeNull();
    expect(current("Space")).toBe("page");
  });

  it("Space goes back to the whole system when the space is already showing", async () => {
    const user = userEvent.setup();
    renderIn(<Rail />);
    const before = shown().nav.seq;
    await user.click(screen.getByRole("button", { name: "Space" }));
    expect(shown().nav).toMatchObject({ seq: before + 1, to: { kind: "system" }, home: true });
  });

  it("starts a new memory", async () => {
    const user = userEvent.setup();
    renderIn(<Rail />);
    await user.click(screen.getByRole("button", { name: "New memory" }));
    expect(shown().editing).toBe("new");
  });

  it("marks New memory, and no place, while a new memory is being written", async () => {
    const user = userEvent.setup();
    renderIn(<Rail />, { ...initialState(true, true), sheet: "list" });
    expect(current("List")).toBe("page");
    expect(current("New memory")).toBeNull();

    await user.click(screen.getByRole("button", { name: "New memory" }));
    expect(current("New memory")).toBe("page");
    for (const name of ["Space", "List", "Sessions", "Projects", "Settings"]) {
      expect(current(name)).toBeNull();
    }
  });
});

describe("rail counts", () => {
  it("names what each sheet holds and shows the number quietly", () => {
    renderIn(<Rail counts={{ list: 128, sessions: 1, projects: 0 }} />);
    expect(screen.getByRole("button", { name: "List, 128 memories" }).textContent).toContain("128");
    expect(screen.getByRole("button", { name: "Sessions, 1 session" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Projects, 0 projects" })).toBeTruthy();
    // Settings counts nothing.
    expect(screen.getByRole("button", { name: "Settings" })).toBeTruthy();
  });

  it("shows the exact number, past any list limit", () => {
    renderIn(<Rail counts={{ list: 5_000 }} />);
    const shown = (5_000).toLocaleString(); // "5,000" in English
    const button = screen.getByRole("button", { name: `List, ${shown} memories` });
    expect(button.textContent).toContain(shown);
    expect(button.textContent).not.toContain("+");
  });

  it("shows no number until there is one", () => {
    renderIn(<Rail counts={{}} />);
    expect(screen.getByRole("button", { name: "List" }).textContent).toBe("List");
  });
});

describe("shell", () => {
  const row = (id: string) => ({
    id,
    title: `Memory ${id}`,
    snippet: "Body",
    kind: "note",
    source: "user",
    updatedAt: "2026-12-01T10:00:00.000Z",
  });

  function answer(method: string) {
    switch (method) {
      case "listMemoryRows":
        return [row("a"), row("b")];
      case "countAll":
        return { memories: 128, sessions: 1, projects: 0 };
      case "jobStatus":
        return idle;
      default:
        throw new Error(`unexpected call ${method}`);
    }
  }
  const callsTo = (name: string) => call.mock.calls.filter(([method]) => method === name).length;

  it("counts with one count call", async () => {
    call.mockImplementation(async (method: string) => answer(method));
    renderIn(<Shell />);
    const nav = screen.getByRole("navigation", { name: "Main" });
    expect(await screen.findByText(/128 memories saved/)).toBeTruthy();
    expect(within(nav).queryByText(/^(More|Kepler)$/)).toBeNull();
    for (const label of ["Memories", "Sessions", "Handoffs", "New memory", "Search everything"]) {
      expect(within(nav).getByRole("button", { name: label })).toBeTruthy();
    }
    expect(callsTo("countAll")).toBe(1);
  });

  it("with the List sheet closed, a memory change refetches the counts and no list", async () => {
    call.mockImplementation(async (method: string) => answer(method));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderIn(<Shell />, initialState(true, true), client);
    await waitFor(() => expect(callsTo("countAll")).toBe(1));

    await act(() => invalidateFor(client, [{ tbl: "memory", rowId: "m1", op: "insert" }]));
    await waitFor(() => expect(callsTo("countAll")).toBe(2));
    expect(callsTo("listMemoryRows")).toBe(0);
    expect(callsTo("listMemories")).toBe(0);
  });

  it("the open List sheet shows the slim rows", async () => {
    call.mockImplementation(async (method: string) => answer(method));
    renderIn(<Shell />, initialState(false, false));
    expect(await screen.findByRole("option", { name: /All memories/ })).toBeTruthy();
    // The active rows and the archived ones (for the Archived count), both slim.
    expect(callsTo("listMemoryRows")).toBe(2);
    expect(callsTo("listMemories")).toBe(0);
  });

  it("listens for the shortcuts: Esc closes the sheet and Ctrl+K opens the palette", async () => {
    call.mockImplementation(async (method: string) => answer(method));
    const user = userEvent.setup();
    // With WebGL, before milestone 4: opens on the List, and Esc shows the space under it.
    renderIn(<Shell />, initialState(true, false));
    expect(screen.getByRole("main", { name: "Memories" })).toBeTruthy();

    await user.keyboard("{Control>}k{/Control}");
    expect(shown().paletteOpen).toBe(true);
    await user.keyboard("{Escape}");
    expect(shown().paletteOpen).toBe(false);
    expect(screen.getByRole("main", { name: "Memories" })).toBeTruthy();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("main", { name: "Memories" })).toBeNull();
    expect(shown().sheet).toBeNull();
  });
});

describe("status chip", () => {
  // Connections come from the connect store (connect-entry-points.test.tsx): all connected here.
  const connected = { present: true, state: "connected", verified: true, matches: true };
  const connections = {
    claudeCode: { ...connected, claudePath: "C:/claude.exe", viaShim: false, gitBash: true },
    claudeDesktop: { ...connected, needsFirstStart: false, running: false },
    codex: { ...connected, present: false, state: "not_connected" },
    run: null,
  };
  /** The host: jobStatus answers `jobs`; anything else as an idle host would. */
  const host = (jobs: unknown) =>
    call.mockImplementation(async (method: string) =>
      method === "jobStatus"
        ? jobs
        : method === "connectionStatus"
          ? connections
          : method === "connectRun"
            ? null
            : {},
    );

  it("is hidden when jobStatus has nothing to say", async () => {
    host(idle);
    renderIn(<JobStatusChip />);
    await waitFor(() => expect(call).toHaveBeenCalledWith("jobStatus", {}));
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByRole("button")).toBeNull();
  });

  it('shows "Summarizing 2 sessions" and opens Activity, which opens Settings at its section', async () => {
    const user = userEvent.setup();
    host({ ...idle, running: 2, waiting: 3 });
    renderIn(<JobStatusChip />);
    const chip = await screen.findByRole("button", { name: "Summarizing 2 sessions" });
    expect(screen.queryByRole("dialog", { name: "Activity" })).toBeNull();

    await user.click(chip);
    expect(chip.getAttribute("aria-expanded")).toBe("true");
    const activity = screen.getByRole("dialog", { name: "Activity" });
    expect(activity.textContent).toContain("Summarizing 2 sessions");
    expect(activity.textContent).toContain("3 jobs waiting");

    await user.click(screen.getByRole("button", { name: "Settings" }));
    expect(shown()).toMatchObject({
      sheet: "settings",
      sheetTarget: "background-work",
      activityOpen: false,
    });
  });

  it("a failed job shows in red words with Retry, which retries", async () => {
    const user = userEvent.setup();
    host({ ...idle, failed: 1 });
    renderIn(<JobStatusChip />);
    await user.click(await screen.findByRole("button", { name: "1 job failed" }));
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(call).toHaveBeenCalledWith("retryFailedJobs", {});
  });

  it("Esc and a click elsewhere close Activity", async () => {
    const user = userEvent.setup();
    host({ ...idle, running: 1 });
    renderIn(
      <>
        <Shortcuts />
        <JobStatusChip />
        <p>elsewhere</p>
      </>,
    );
    const chip = await screen.findByRole("button", { name: "Summarizing 1 session" });
    await user.click(chip);
    expect(shown().activityOpen).toBe(true);
    await user.keyboard("{Escape}");
    expect(shown().activityOpen).toBe(false);

    await user.click(chip);
    await user.click(screen.getByText("elsewhere"));
    expect(shown().activityOpen).toBe(false);
  });

  it("says the most important thing first", () => {
    expect(chipMessage({ ...idle, failed: 1, running: 2, waitingForClaude: 4 }, null)).toEqual({
      text: "1 job failed",
      target: "background-work",
    });
    expect(chipMessage({ ...idle, failed: 3 }, null)?.text).toBe("3 jobs failed");
    expect(chipMessage({ ...idle, waitingForClaude: 4, running: 1 }, null)).toEqual({
      text: "4 sessions waiting for Claude to be ready",
      target: "summaries",
    });
    // What jobStatus says about connections isn't read: the connect store says it.
    expect(chipMessage({ ...idle, claudeCode: "not_connected" }, null)).toBeNull();
    expect(chipMessage({ ...idle, waiting: 5 }, null)).toBeNull();
  });

  it("renders nothing without a status", () => {
    renderIn(<StatusChip status={undefined} open={false} onToggle={() => {}} />);
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("shortcuts", () => {
  it("Ctrl+N, Ctrl+, and Ctrl+K dispatch newMemory, openSheet settings, openPalette", async () => {
    const user = userEvent.setup();
    renderIn(<Shortcuts />);

    await user.keyboard("{Control>}n{/Control}");
    expect(shown().editing).toBe("new");

    await user.keyboard("{Control>},{/Control}");
    expect(shown()).toMatchObject({ sheet: "settings" });

    await user.keyboard("{Control>}k{/Control}");
    expect(shown().paletteOpen).toBe(true);
  });

  it("Esc closes one layer at a time and an input can keep its own Esc", async () => {
    const user = userEvent.setup();
    renderIn(
      <>
        <Shortcuts />
        <input aria-label="field" onKeyDown={(e) => e.key === "Escape" && e.stopPropagation()} />
        <button type="button">elsewhere</button>
      </>,
      { ...initialState(true, true), paletteOpen: true, sheet: "list" },
    );
    await user.click(screen.getByRole("textbox", { name: "field" }));
    await user.keyboard("{Escape}");
    expect(shown()).toMatchObject({ paletteOpen: true, sheet: "list" });

    await user.click(screen.getByRole("button", { name: "elsewhere" }));
    await user.keyboard("{Escape}");
    expect(shown()).toMatchObject({ paletteOpen: false, sheet: "list" });
    await user.keyboard("{Escape}");
    expect(shown().sheet).toBeNull();
  });
});

describe("shortcuts under something modal", () => {
  it("the discard question: Ctrl+K, Ctrl+N, Ctrl+, and Ctrl+Z do nothing, and Esc closes only it (UI-6)", async () => {
    const user = userEvent.setup();
    renderIn(<Shortcuts />, {
      ...initialState(true, true),
      editing: "new",
      draftDirty: true,
      confirmDiscard: true,
    });
    await user.keyboard("{Control>}k{/Control}{Control>}n{/Control}{Control>},{/Control}");
    expect(shown()).toMatchObject({ paletteOpen: false, sheet: null, confirmDiscard: true });
    await user.keyboard("{Escape}");
    expect(shown()).toMatchObject({ confirmDiscard: false, editing: "new", paletteOpen: false });
  });

  it("a confirm dialog: no shortcut fires behind it, and Esc there closes nothing behind (UI-7)", async () => {
    const user = userEvent.setup();
    renderIn(
      <>
        <Shortcuts />
        <div role="alertdialog" aria-modal="true" aria-label="Delete forever?">
          <button type="button">Cancel</button>
        </div>
        <button type="button">outside</button>
      </>,
      { ...initialState(true, true), selectedMemoryId: "m1" },
    );
    await user.click(screen.getByRole("button", { name: "outside" }));
    await user.keyboard("{Control>}k{/Control}{Control>},{/Control}{Control>}n{/Control}");
    expect(shown()).toMatchObject({ paletteOpen: false, sheet: null, editing: "none" });
    await user.keyboard("{Escape}");
    expect(shown().selectedMemoryId).toBe("m1");
  });

  it("the palette: Ctrl+N and Ctrl+, wait until it is closed", async () => {
    const user = userEvent.setup();
    renderIn(<Shortcuts />, { ...initialState(true, true), paletteOpen: true });
    await user.keyboard("{Control>}n{/Control}{Control>},{/Control}");
    expect(shown()).toMatchObject({ paletteOpen: true, editing: "none", sheet: null });
  });

  it("the palette: Ctrl+Z in its search box is left to the box, so typing can be undone", () => {
    renderIn(
      <>
        <Shortcuts />
        <input aria-label="Search" type="text" />
      </>,
      { ...initialState(true, true), paletteOpen: true },
    );
    const box = screen.getByRole("textbox", { name: "Search" });
    const typed = new KeyboardEvent("keydown", {
      key: "z",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    box.dispatchEvent(typed);
    expect(typed.defaultPrevented).toBe(false);
    // Anywhere else behind the palette, the undo is still held back and nothing happens unseen.
    const elsewhere = new KeyboardEvent("keydown", {
      key: "z",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(elsewhere);
    expect(elsewhere.defaultPrevented).toBe(true);
  });

  it("Home on a resize edge or a panel button never closes the panel (UI-8)", async () => {
    const user = userEvent.setup();
    renderIn(
      <>
        <Shortcuts />
        {/* biome-ignore lint/a11y/useSemanticElements: the handle's own markup */}
        <div role="separator" tabIndex={0} aria-label="edge" aria-valuenow={0} />
        <aside data-reading-panel="">
          <button type="button">Edit</button>
        </aside>
      </>,
      { ...initialState(true, true), selectedMemoryId: "m1" },
    );
    screen.getByRole("separator", { name: "edge" }).focus();
    await user.keyboard("{Home}");
    expect(shown().selectedMemoryId).toBe("m1");
    screen.getByRole("button", { name: "Edit" }).focus();
    await user.keyboard("{Home}");
    expect(shown().selectedMemoryId).toBe("m1");
    expect(shown().nav.seq).toBe(0);
  });
});

describe("the space's keys", () => {
  const withPlanets = {
    ...initialState(true, true),
    planetOrder: ["a", "b", "c"],
  };

  it("Home goes to the whole system; [ and ] step between the planets", async () => {
    const user = userEvent.setup();
    renderIn(<Shortcuts />, withPlanets);
    await user.keyboard("]");
    expect(shown().focus).toEqual({ kind: "planet", projectId: "a" });
    await user.keyboard("]");
    expect(shown().focus).toEqual({ kind: "planet", projectId: "b" });
    await user.keyboard("[[");
    expect(shown().focus).toEqual({ kind: "planet", projectId: "a" });
    await user.keyboard("[[");
    expect(shown().focus).toEqual({ kind: "planet", projectId: "c" });
    await user.keyboard("{Home}");
    expect(shown()).toMatchObject({ focus: { kind: "system" }, nav: { home: true } });
  });

  it("are the space's only while it has the keys: not under a sheet, in a field or a dialog", async () => {
    const user = userEvent.setup();
    const { unmount } = renderIn(<Shortcuts />, { ...withPlanets, sheet: "list" });
    await user.keyboard("]{Home}");
    expect(shown().focus).toEqual({ kind: "system" });
    expect(shown().nav.seq).toBe(0);
    unmount();

    renderIn(
      <>
        <Shortcuts />
        <input aria-label="field" />
        <div role="dialog" aria-label="d">
          <button type="button">inside</button>
        </div>
      </>,
      withPlanets,
    );
    await user.click(screen.getByRole("textbox", { name: "field" }));
    await user.keyboard("]{Home}");
    await user.click(screen.getByRole("button", { name: "inside" }));
    await user.keyboard("]");
    expect(shown().nav.seq).toBe(0);
  });

  it("do nothing without WebGL, with Ctrl held, or while the palette is open", async () => {
    const user = userEvent.setup();
    const { unmount } = renderIn(<Shortcuts />, {
      ...initialState(false, false),
      planetOrder: ["a"],
      sheet: null,
    });
    await user.keyboard("]");
    expect(shown().nav.seq).toBe(0);
    unmount();
    renderIn(<Shortcuts />, { ...withPlanets, paletteOpen: true });
    await user.keyboard("]");
    expect(shown().nav.seq).toBe(0);
  });
});
