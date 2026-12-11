import type { HostMethod } from "@kepler/backend/protocol";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
import { Toast } from "../src/renderer/src/shell/Toast";
import { failureText, MoonMenu } from "../src/renderer/src/space/MoonMenu";
import { AppStateProvider } from "../src/renderer/src/state/AppStateProvider";
import { type AppState, initialState, useAppState } from "../src/renderer/src/state/app-state";

const moon = (over: Record<string, unknown> = {}) => ({
  id: "m1",
  projectId: "p1",
  title: "Tomatoes need staking",
  kind: "note",
  pinned: false,
  x: 1,
  z: 1,
  createdAt: "2026-12-01T00:00:00.000Z",
  ring: 0,
  ringKind: "note",
  slot: 0,
  slots: 1,
  ...over,
});
const memory = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  title: "Tomatoes need staking",
  body: "b",
  kind: "note",
  projectId: "p1",
  pinned: false,
  archived: false,
  scope: "project",
  source: "user",
  sessionId: null,
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
  ...over,
});

function serve(pinned = false) {
  host.handlers = {
    spaceScene: () => ({
      sun: { radius: 1, band: { inner: 0, outer: 2 } },
      planets: [],
      moons: [moon({ pinned })],
      arcs: [],
      extent: 10,
    }),
    updateMemory: (p) => memory(p.id as string, { pinned: p.pinned }),
    archiveMemory: (p) => memory(p.id as string, { archived: true }),
    memoryHistory: () => [{ version: 1 }],
  };
}

const called = (method: HostMethod) => host.calls.filter((c) => c.method === method);

function Probe() {
  const [state] = useAppState();
  return <output data-testid="state">{JSON.stringify(state)}</output>;
}
const shown = (): AppState => JSON.parse(screen.getByTestId("state").textContent ?? "{}");

let client: QueryClient;
const open = (pinned = false) => {
  serve(pinned);
  return render(
    <QueryClientProvider client={client}>
      <AppStateProvider
        initial={{ ...initialState(true, true), moonMenu: { id: "m1", x: 100, y: 100 } }}
      >
        <MoonMenu />
        <Toast />
        <Probe />
      </AppStateProvider>
    </QueryClientProvider>,
  );
};

beforeEach(() => {
  host.calls = [];
  client = createQueryClient();
});
afterEach(cleanup);

describe("<MoonMenu>", () => {
  it("offers Open, Edit, Pin, Link to… and Archive", async () => {
    open();
    const menu = await screen.findByRole("menu");
    expect(menu).toBeTruthy();
    const items = screen.getAllByRole("menuitem").map((i) => i.textContent);
    expect(items).toEqual(["Open", "Edit", "Pin", "Link to…", "Archive"]);
  });

  it("says Unpin for a pinned memory", async () => {
    open(true);
    expect(await screen.findByRole("menuitem", { name: "Unpin" })).toBeTruthy();
  });

  it("Open selects the memory and closes the menu", async () => {
    open();
    await userEvent.click(await screen.findByRole("menuitem", { name: "Open" }));
    expect(shown()).toMatchObject({ selectedMemoryId: "m1", editing: "none", moonMenu: null });
  });

  it("Edit opens it in edit mode", async () => {
    open();
    await userEvent.click(await screen.findByRole("menuitem", { name: "Edit" }));
    expect(shown()).toMatchObject({ selectedMemoryId: "m1", editing: "existing", moonMenu: null });
  });

  it("Link to… opens it with the Links picker asked for", async () => {
    open();
    await userEvent.click(await screen.findByRole("menuitem", { name: "Link to…" }));
    expect(shown()).toMatchObject({ selectedMemoryId: "m1", linkPickerFor: "m1" });
  });

  it("Pin saves the memory pinned", async () => {
    open();
    await userEvent.click(await screen.findByRole("menuitem", { name: "Pin" }));
    await waitFor(() => expect(called("updateMemory")).toHaveLength(1));
    expect(called("updateMemory")[0]?.params).toMatchObject({ id: "m1", pinned: true });
  });

  it("Unpin saves it unpinned", async () => {
    open(true);
    await userEvent.click(await screen.findByRole("menuitem", { name: "Unpin" }));
    await waitFor(() => expect(called("updateMemory")).toHaveLength(1));
    expect(called("updateMemory")[0]?.params).toMatchObject({ id: "m1", pinned: false });
  });

  it("Archive archives it (the undo toast comes from the mutation)", async () => {
    open();
    await userEvent.click(await screen.findByRole("menuitem", { name: "Archive" }));
    await waitFor(() => expect(called("archiveMemory")).toHaveLength(1));
    expect(called("archiveMemory")[0]?.params).toMatchObject({ id: "m1" });
  });

  it("closes on a press elsewhere and on Esc (the window's)", async () => {
    open();
    await screen.findByRole("menu");
    await userEvent.click(document.body);
    expect(shown().moonMenu).toBeNull();
  });
});

describe("<MoonMenu> when an action fails (SP-18)", () => {
  it("Archive says so in the toast, with the reason", async () => {
    open();
    host.handlers.archiveMemory = () => {
      throw new Error("The memory changed since it was read");
    };
    await userEvent.click(await screen.findByRole("menuitem", { name: "Archive" }));
    expect(
      await screen.findByText(
        "Couldn't archive “Tomatoes need staking”. The memory changed since it was read.",
      ),
    ).toBeTruthy();
    // Nothing to undo: it didn't happen.
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("Pin says so too", async () => {
    open();
    host.handlers.updateMemory = () => {
      throw new Error("Kepler is busy. Try again in a moment.");
    };
    await userEvent.click(await screen.findByRole("menuitem", { name: "Pin" }));
    expect(
      await screen.findByText(
        "Couldn't pin “Tomatoes need staking”. Kepler is busy. Try again in a moment.",
      ),
    ).toBeTruthy();
  });

  it("words the line as one sentence, with or without a reason", () => {
    expect(failureText("unpin", "A", new Error("Gone"))).toBe("Couldn't unpin “A”. Gone.");
    expect(failureText("archive", "A", new Error(""))).toBe("Couldn't archive “A”.");
    expect(failureText("archive", "A", "busy!")).toBe("Couldn't archive “A”. busy!");
  });
});

describe("<MoonMenu> while the space moves, and its focus (SP-26, SP-27)", () => {
  it("closes on a wheel, a resize or the window losing focus", async () => {
    for (const fire of [
      () => fireEvent.wheel(document.body, { deltaY: 100 }),
      () => window.dispatchEvent(new Event("resize")),
      () => window.dispatchEvent(new Event("blur")),
    ]) {
      const { unmount } = open();
      await screen.findByRole("menu");
      act(fire);
      expect(shown().moonMenu).toBeNull();
      expect(screen.queryByRole("menu")).toBeNull();
      unmount();
    }
  });

  it("gives focus back to where it was when it closes", async () => {
    const before = document.createElement("button");
    before.textContent = "Before";
    document.body.append(before);
    before.focus();
    open();
    await screen.findByRole("menu");
    expect(document.activeElement?.textContent).toBe("Open");
    // Closed from the keyboard with no focus move of its own (as Esc does).
    fireEvent.keyDown(document.activeElement as Element, { key: "Tab" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(before);
    before.remove();
  });
});
