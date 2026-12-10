import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type {
  Change,
  HostMethod,
  HostRequest,
  LinkView,
  Memory,
  MemoryVersion,
} from "@kepler/backend/protocol";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The real rpc client on a real MessageChannel, with a fake back-end host on the other end, so
// a reconnect is a real `rpc.attach` with a new port.
vi.mock("../src/renderer/src/host", async () => {
  const { createRpcClient } = await import("../src/renderer/src/rpc");
  return { rpc: createRpcClient({ timeoutMs: 2_000 }) };
});

import { connectLiveUpdates, createQueryClient } from "../src/renderer/src/data/queries";
import { rpc } from "../src/renderer/src/host";
import { clearAllDrafts, loadDraft } from "../src/renderer/src/panel/drafts";
import { Shell } from "../src/renderer/src/shell/Shell";
import { AppStateProvider } from "../src/renderer/src/state/AppStateProvider";
import { type AppState, initialState, useAppState } from "../src/renderer/src/state/app-state";

// ---- A fake host with a small store ----

type Handler = (params: never) => unknown;

class HostFailure {
  constructor(
    readonly error: string,
    readonly code?: string,
    readonly details?: unknown,
  ) {}
}

interface FakeHost {
  calls: { method: HostMethod; params: Record<string, unknown> }[];
  last(method: HostMethod): Record<string, unknown> | undefined;
  count(method: HostMethod): number;
  push(changes: Change[]): void;
  close(): void;
}

const hosts: FakeHost[] = [];

function startHost(handlers: Partial<Record<HostMethod, Handler>>): FakeHost {
  const channel = new MessageChannel();
  const calls: FakeHost["calls"] = [];
  channel.port2.onmessage = (e: MessageEvent<HostRequest>) => {
    const { id, method, params } = e.data;
    calls.push({ method, params: params as Record<string, unknown> });
    try {
      const result = (handlers[method] as Handler | undefined)?.(params as never) ?? null;
      channel.port2.postMessage({ id, ok: true, result });
    } catch (error) {
      if (!(error instanceof HostFailure)) throw error;
      const { error: message, code, details } = error;
      channel.port2.postMessage({ id, ok: false, error: message, code, details });
    }
  };
  rpc.attach(channel.port1);
  const host: FakeHost = {
    calls,
    last: (method) => calls.filter((c) => c.method === method).at(-1)?.params,
    count: (method) => calls.filter((c) => c.method === method).length,
    push: (changes) => channel.port2.postMessage({ event: "changes", changes }),
    close: () => {
      channel.port1.close();
      channel.port2.close();
    },
  };
  hosts.push(host);
  return host;
}

const T0 = "2026-12-01T10:00:00.000Z";

function memory(id: string, over: Partial<Memory> = {}): Memory {
  return {
    id,
    title: `Memory ${id}`,
    body: "Body",
    kind: "note",
    scope: "general",
    projectId: null,
    source: "user",
    sessionId: null,
    pinned: false,
    archived: false,
    createdAt: T0,
    updatedAt: T0,
    ...over,
  };
}

class Store {
  memories = new Map<string, Memory>();
  versions = new Map<string, MemoryVersion[]>();
  links: { from: string; to: string; kind: LinkView["kind"] }[] = [];
  /** Where the changes go: the host the app is attached to now. */
  host: FakeHost | null = null;

  add(m: Memory, by: MemoryVersion["changedBy"] = m.source): void {
    this.memories.set(m.id, m);
    this.versions.set(m.id, []);
    this.version(m, by, null);
  }

  private version(m: Memory, by: MemoryVersion["changedBy"], reason: string | null): void {
    const list = this.versions.get(m.id) ?? [];
    list.push({
      version: list.length + 1,
      title: m.title,
      body: m.body,
      kind: m.kind,
      projectId: m.projectId,
      pinned: m.pinned,
      archived: m.archived,
      changedBy: by,
      reason,
      createdAt: m.updatedAt,
    });
    this.versions.set(m.id, list);
  }

  get(id: string): Memory {
    const m = this.memories.get(id);
    if (!m) throw new HostFailure(`No memory with id ${id}.`, "not_found");
    return m;
  }

  /** A change from anyone: a new version, a later updatedAt. `announce` pushes it as a live change. */
  change(
    id: string,
    fields: Partial<Memory>,
    by: MemoryVersion["changedBy"],
    reason: string | null = null,
    announce = true,
  ): Memory {
    const before = this.get(id);
    const next = {
      ...before,
      ...fields,
      updatedAt: new Date(Date.parse(before.updatedAt) + 60_000).toISOString(),
    };
    this.memories.set(id, next);
    this.version(next, by, reason);
    if (announce) this.host?.push([{ tbl: "memory", rowId: id, op: "update" }]);
    return next;
  }

  linksOf(id: string): LinkView[] {
    return this.links.flatMap((l): LinkView[] => {
      if (l.from === id) {
        const to = this.memories.get(l.to);
        return to
          ? [{ direction: "out", kind: l.kind, id: to.id, type: "memory", title: to.title }]
          : [];
      }
      if (l.to === id) {
        const from = this.memories.get(l.from);
        return from
          ? [{ direction: "in", kind: l.kind, id: from.id, type: "memory", title: from.title }]
          : [];
      }
      return [];
    });
  }

  handlers(): Partial<Record<HostMethod, Handler>> {
    type P = Record<string, unknown> & { id: string };
    const linked = (id: string) => this.host?.push([{ tbl: "link", rowId: id, op: "insert" }]);
    return {
      getMemory: ({ id }: P) => {
        const m = this.get(id);
        return {
          memory: m,
          project: m.projectId ? { id: m.projectId, name: "Quán" } : null,
          session: m.sessionId ? { id: m.sessionId, title: "Planning the café" } : null,
          links: this.linksOf(id),
        };
      },
      memoryHistory: ({ id }: P) => this.versions.get(id) ?? [],
      updateMemory: (p: P) => {
        const current = this.get(p.id);
        if (p.expected_updated_at !== undefined && p.expected_updated_at !== current.updatedAt) {
          throw new HostFailure(
            "This memory changed since you opened it. Nothing was saved.",
            "changed_elsewhere",
            { current },
          );
        }
        const fields: Partial<Memory> = {};
        for (const name of ["title", "body", "kind", "pinned"] as const) {
          if (p[name] !== undefined) Object.assign(fields, { [name]: p[name] });
        }
        if (p.project !== undefined) fields.projectId = (p.project as string | null) ?? null;
        return this.change(p.id, fields, "user", (p.reason as string | undefined) ?? null);
      },
      saveMemory: (p: P & { title: string; body: string; force?: boolean }) => {
        const existing = [...this.memories.values()].find(
          (m) => !m.archived && m.title.toLowerCase() === p.title.toLowerCase(),
        );
        if (existing && !p.force) return { status: "duplicate", existing, hint: "MCP wording" };
        const saved = memory(`new${this.memories.size}`, {
          title: p.title,
          body: p.body,
          kind: (p.kind as Memory["kind"]) ?? "note",
        });
        this.add(saved, "user");
        this.host?.push([{ tbl: "memory", rowId: saved.id, op: "insert" }]);
        return { status: "saved", memory: saved };
      },
      archiveMemory: ({ id }: P) => this.change(id, { archived: true }, "user"),
      restoreMemory: ({ id }: P) => this.change(id, { archived: false }, "user"),
      restoreMemoryVersion: ({ id, version }: P) => {
        const old = (this.versions.get(id) ?? []).find((v) => v.version === version);
        if (!old) throw new HostFailure("No such version", "not_found");
        return this.change(id, { title: old.title, body: old.body }, "user", `restored ${version}`);
      },
      linkMemories: (p: { from: string; to: string; kind: LinkView["kind"] }) => {
        this.links.push(p);
        linked(p.from);
        return this.linksOf(p.from).find((l) => l.id === p.to);
      },
      unlinkMemories: (p: { from: string; to: string }) => {
        const before = this.links.length;
        this.links = this.links.filter((l) => !(l.from === p.from && l.to === p.to));
        linked(p.from);
        return { removed: before - this.links.length };
      },
      mergeMemories: (p: { keep: string; other: string; body?: string }) => {
        this.links.push({ from: p.keep, to: p.other, kind: "supersedes" });
        if (p.body !== undefined) this.change(p.keep, { body: p.body }, "user");
        this.change(p.other, { archived: true }, "user", `merged into ${p.keep}`);
        return this.get(p.keep);
      },
      deleteMemoryForever: ({ id }: P) => {
        this.memories.delete(id);
        this.host?.push([{ tbl: "memory", rowId: id, op: "delete" }]);
        return { id };
      },
      search: ({ query }: { query: string }) =>
        [...this.memories.values()]
          .filter((m) => m.title.toLowerCase().includes(query.toLowerCase()))
          .map((m) => ({
            type: "memory",
            id: m.id,
            title: m.title,
            snippet: m.body,
            project: null,
            pinned: m.pinned,
            updatedAt: m.updatedAt,
            score: 1,
          })),
      listProjects: () => [{ id: "p1", name: "Quán", memoryCount: 1 }],
      countAll: () => ({ memories: 0, sessions: 0, projects: 0 }),
      jobStatus: () => ({
        waiting: 0,
        running: 0,
        failed: 0,
        waitingForClaude: 0,
        paused: false,
        claudeCode: "connected",
        claudeDesktop: "connected",
      }),
      listMemoryRows: () => [],
    };
  }

  /** Starts a host on this store and attaches the app to it (a second call is a reconnect). */
  start(): FakeHost {
    const host = startHost(this.handlers());
    this.host = host;
    return host;
  }
}

function seed(): Store {
  const store = new Store();
  store.add(
    memory("m1", {
      title: "Cà phê sữa đá",
      body: "Uống mỗi sáng ☕",
      source: "claude-code",
      projectId: "p1",
      scope: "project",
      sessionId: "s1",
    }),
  );
  store.add(memory("m2", { title: "Morning routine" }));
  store.add(memory("m3", { title: "Coffee order", body: "Two shots, oat milk" }));
  store.add(memory("a1", { title: "Old idea", archived: true }));
  store.links.push({ from: "m1", to: "m2", kind: "related" });
  return store;
}

// ---- Rendering ----

function Probe() {
  const [state, dispatch] = useAppState();
  return (
    <>
      <output data-testid="state">{JSON.stringify(state)}</output>
      <button type="button" onClick={() => dispatch({ type: "selectMemory", id: "m2" })}>
        Probe: open m2
      </button>
    </>
  );
}
const shown = (): AppState => JSON.parse(screen.getByTestId("state").textContent ?? "{}");

let client: QueryClient;
let stopLive: () => void = () => {};

function renderApp(over: Partial<AppState> = { selectedMemoryId: "m1" }) {
  return render(
    <QueryClientProvider client={client}>
      <AppStateProvider initial={{ ...initialState(true, true), ...over }}>
        <Shell />
        <Probe />
      </AppStateProvider>
    </QueryClientProvider>,
  );
}

const panel = () => screen.getByRole("complementary");
const bodyBox = () => screen.getByRole("textbox", { name: "Text" });

beforeEach(() => {
  client = createQueryClient();
  stopLive = connectLiveUpdates(rpc, client);
});

afterEach(() => {
  stopLive();
  cleanup();
  clearAllDrafts();
  for (const host of hosts.splice(0)) host.close();
});

// ---- Tests ----

describe("reading", () => {
  it("reads title and body in the memory type and metadata in the app's sans", async () => {
    seed().start();
    renderApp();
    const title = await screen.findByRole("heading", { name: "Cà phê sữa đá" });
    const body = screen.getByText("Uống mỗi sáng ☕");
    const meta = screen.getByText(/^Saved by Claude Code, /);

    // jsdom's import.meta.url isn't a file URL; the tests run from apps/desktop.
    const css = readFileSync(resolve("src/renderer/src/panel/ReadingPanel.module.css"), "utf8");
    const rule = (name: string) => css.match(new RegExp(`\\.${name} \\{([^}]*)\\}`))?.[1] ?? "";
    const classOf = (el: HTMLElement) => el.className.split(/\s+/);

    expect(classOf(title).some((c) => /title/.test(c))).toBe(true);
    expect(rule("title")).toContain("var(--font-memory)");
    expect(rule("title")).toContain("var(--weight-memory-title)");
    expect(classOf(body).some((c) => /body/.test(c))).toBe(true);
    expect(rule("body")).toContain("var(--font-memory)");
    expect(classOf(meta.closest("header") as HTMLElement).some((c) => /header/.test(c))).toBe(true);
    expect(rule("header")).toContain("var(--font-sans)");

    // Kind, project and the session it came from, and its link.
    expect(within(panel()).getByRole("button", { name: "Quán" })).toBeTruthy();
    expect(within(panel()).getByRole("button", { name: "Planning the café" })).toBeTruthy();
    expect(within(panel()).getByRole("button", { name: "Morning routine" })).toBeTruthy();
  });

  it("says when the memory is gone", async () => {
    seed().start();
    renderApp({ selectedMemoryId: "nope" });
    expect(await screen.findByText(/This memory is gone/)).toBeTruthy();
  });
});

describe("editing in place", () => {
  it("E and clicking the text enter edit; Save calls updateMemory with expected_updated_at and an optional why", async () => {
    const store = seed();
    const host = store.start();
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("heading", { name: "Cà phê sữa đá" });

    await user.keyboard("e");
    expect(shown().editing).toBe("existing");
    await waitFor(() => expect(document.activeElement).toBe(bodyBox()));
    await user.type(bodyBox(), " nhé");
    await user.type(screen.getByRole("textbox", { name: /Why/ }), "  sửa lỗi  ");
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(shown().editing).toBe("none"));
    expect(host.last("updateMemory")).toEqual({
      id: "m1",
      body: "Uống mỗi sáng ☕ nhé",
      reason: "sửa lỗi",
      expected_updated_at: T0,
    });
    expect(await screen.findByText("Uống mỗi sáng ☕ nhé")).toBeTruthy();
    expect(loadDraft("m1")).toBeUndefined();

    // The toast offers to undo it; Undo restores the version before, as a new version.
    const toast = await screen.findByRole("status", { name: "Undo" });
    expect(within(toast).getByText("Edited “Cà phê sữa đá”")).toBeTruthy();
    await user.click(within(toast).getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(host.last("restoreMemoryVersion")).toEqual({ id: "m1", version: 1, reason: "undo" }),
    );

    // Clicking the text edits too; Cancel leaves without saving.
    await user.click(await screen.findByText("Uống mỗi sáng ☕"));
    expect(shown().editing).toBe("existing");
    const saves = host.count("updateMemory");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(shown().editing).toBe("none");
    expect(host.count("updateMemory")).toBe(saves);
  });

  it("E does nothing while typing in a field", async () => {
    seed().start();
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("heading", { name: "Cà phê sữa đá" });
    await user.click(screen.getByRole("button", { name: "Add link" }));
    await user.type(screen.getByRole("searchbox", { name: /Find a memory/ }), "e");
    expect(shown().editing).toBe("none");
  });

  it('a changed_elsewhere error keeps the draft and shows "Changed by Claude Code while you were editing" with Compare', async () => {
    const store = seed();
    const host = store.start();
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("heading", { name: "Cà phê sữa đá" });
    await user.keyboard("e");
    await user.clear(bodyBox());
    await user.type(bodyBox(), "Uống mỗi tối");

    // Claude Code saves first; the app hasn't heard yet.
    const claude = store.change("m1", { body: "Uống mỗi sáng 🍵" }, "claude-code", null, false);
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByText("Changed by Claude Code while you were editing")).toBeTruthy();
    expect(host.last("updateMemory")?.expected_updated_at).toBe(T0);
    expect(bodyBox()).toHaveProperty("value", "Uống mỗi tối");
    expect(loadDraft("m1")?.body).toBe("Uống mỗi tối");
    expect(shown().editing).toBe("existing");

    await user.click(screen.getByRole("button", { name: "Compare" }));
    const removed = [...document.querySelectorAll("del")].map((d) => d.textContent);
    const added = [...document.querySelectorAll("ins")].map((d) => d.textContent);
    expect(removed.join("|")).toContain("🍵");
    expect(added.join("|")).toContain("tối");

    await user.click(screen.getByRole("button", { name: "Save over it" }));
    await waitFor(() => expect(shown().editing).toBe("none"));
    expect(host.last("updateMemory")).toMatchObject({
      id: "m1",
      body: "Uống mỗi tối",
      expected_updated_at: claude.updatedAt,
    });
  });

  it("a change from another client is named; Discard draft keeps theirs", async () => {
    const store = seed();
    const host = store.start();
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("heading", { name: "Cà phê sữa đá" });
    await user.keyboard("e");
    await user.type(bodyBox(), " nữa");

    const title = screen.getByRole("textbox", { name: "Title" });
    await user.click(title);

    // This time the change arrives while editing: the notice shows before Save is pressed,
    // the fields keep the draft and the caret stays where it was.
    store.change("m1", { body: "Desktop's text" }, "claude-desktop");
    expect(
      await screen.findByText("Changed by Claude Desktop while you were editing"),
    ).toBeTruthy();
    expect(bodyBox()).toHaveProperty("value", "Uống mỗi sáng ☕ nữa");
    expect(document.activeElement).toBe(title);
    expect(screen.getByRole("button", { name: "Save" })).toHaveProperty("disabled", true);

    await user.click(screen.getByRole("button", { name: "Discard draft" }));
    expect(await screen.findByText("Desktop's text")).toBeTruthy();
    expect(loadDraft("m1")).toBeUndefined();
    expect(host.count("updateMemory")).toBe(0);
  });

  it("a change made elsewhere by an unknown hand says so plainly", async () => {
    const store = seed();
    store.start();
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("heading", { name: "Cà phê sữa đá" });
    await user.keyboard("e");
    await user.type(bodyBox(), "!");
    store.change("m1", { title: "Renamed" }, "user");
    expect(await screen.findByText("Changed elsewhere while you were editing")).toBeTruthy();
  });

  it("the draft survives a host reconnect and saves afterwards", async () => {
    const store = seed();
    const first = store.start();
    const user = userEvent.setup();
    const view = renderApp();
    await screen.findByRole("heading", { name: "Cà phê sữa đá" });
    await user.keyboard("e");
    await user.type(bodyBox(), " sau giờ trưa");

    // The back end restarts: a new port, and everything on screen is fetched again from it.
    first.close();
    const second = store.start();
    await waitFor(() => expect(second.count("getMemory")).toBeGreaterThan(0));
    expect(bodyBox()).toHaveProperty("value", "Uống mỗi sáng ☕ sau giờ trưa");

    // Even a panel built again from nothing finds the draft and opens in edit mode.
    view.unmount();
    renderApp();
    await waitFor(() => expect(bodyBox()).toHaveProperty("value", "Uống mỗi sáng ☕ sau giờ trưa"));
    expect(shown().editing).toBe("existing");

    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(second.count("updateMemory")).toBe(1));
    expect(second.last("updateMemory")).toMatchObject({
      id: "m1",
      body: "Uống mỗi sáng ☕ sau giờ trưa",
      expected_updated_at: T0,
    });
    expect(first.count("updateMemory")).toBe(0);
    await waitFor(() => expect(loadDraft("m1")).toBeUndefined());
  });

  it("kind, project and pin each save as a version", async () => {
    const store = seed();
    const host = store.start();
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("heading", { name: "Cà phê sữa đá" });
    await user.selectOptions(screen.getByRole("combobox", { name: "Kind" }), "decision");
    await waitFor(() => expect(host.last("updateMemory")).toEqual({ id: "m1", kind: "decision" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Project" }), "");
    await waitFor(() => expect(host.last("updateMemory")).toEqual({ id: "m1", project: null }));
    await user.click(screen.getByRole("checkbox", { name: /Pinned/ }));
    await waitFor(() => expect(host.last("updateMemory")).toEqual({ id: "m1", pinned: true }));
    expect(store.versions.get("m1")?.length).toBe(4);
  });

  it("Ctrl+Z right after changing the kind undoes it, though focus is still on the select", async () => {
    const store = seed();
    const host = store.start();
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("heading", { name: "Cà phê sữa đá" });
    const kind = screen.getByRole("combobox", { name: "Kind" });
    await user.selectOptions(kind, "decision");
    await screen.findByText("Edited “Cà phê sữa đá”");
    expect(document.activeElement).toBe(kind);
    await user.keyboard("{Control>}z{/Control}");
    await waitFor(() =>
      expect(host.last("restoreMemoryVersion")).toEqual({ id: "m1", version: 1, reason: "undo" }),
    );
  });

  it("E from History goes back to the memory to edit it, and stays there after Save", async () => {
    seed().start();
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("heading", { name: "Cà phê sữa đá" });
    await user.click(screen.getByRole("button", { name: "History" }));
    await screen.findByRole("list", { name: "Versions" });
    await user.keyboard("e");
    await user.type(bodyBox(), "!");
    expect(panel().getAttribute("data-wide")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(shown().editing).toBe("none"));
    expect(screen.queryByRole("list", { name: "Versions" })).toBeNull();
    expect(await screen.findByText("Uống mỗi sáng ☕!")).toBeTruthy();
  });
});

describe("history", () => {
  it("history lists versions with who and when; Compare shows diffWords; Restore calls restoreMemoryVersion", async () => {
    const store = seed();
    store.change("m1", { body: "Uống mỗi sáng 🍵 với bạn" }, "claude-desktop", "thêm bạn");
    const host = store.start();
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("heading", { name: "Cà phê sữa đá" });

    await user.click(screen.getByRole("button", { name: "History" }));
    expect(panel().getAttribute("data-wide")).not.toBeNull();
    const list = await screen.findByRole("list", { name: "Versions" });
    const rows = within(list).getAllByRole("listitem");
    expect(rows.map((r) => within(r).getByRole("heading").textContent)).toEqual([
      "Version 2",
      "Version 1",
    ]);
    expect(within(rows[0] as HTMLElement).getByText(/^Claude Desktop, /)).toBeTruthy();
    expect(within(rows[0] as HTMLElement).getByText("thêm bạn")).toBeTruthy();
    expect(within(rows[1] as HTMLElement).getByText(/^Claude Code, /)).toBeTruthy();

    await user.click(within(rows[0] as HTMLElement).getByRole("button", { name: "Compare" }));
    expect([...(rows[0] as HTMLElement).querySelectorAll("del")].map((d) => d.textContent)).toEqual(
      ["☕"],
    );
    expect([...(rows[0] as HTMLElement).querySelectorAll("ins")].map((d) => d.textContent)).toEqual(
      ["🍵 với bạn"],
    );

    expect(
      within(rows[0] as HTMLElement).queryByRole("button", { name: "Restore this version" }),
    ).toBeNull();
    await user.click(
      within(rows[1] as HTMLElement).getByRole("button", { name: "Restore this version" }),
    );
    await waitFor(() =>
      expect(host.last("restoreMemoryVersion")).toMatchObject({ id: "m1", version: 1 }),
    );
    expect(await screen.findByRole("heading", { name: "Version 3" })).toBeTruthy();
  });
});

describe("new memory", () => {
  it("new memory: Save with a near-duplicate offers to update the existing one", async () => {
    const store = seed();
    const host = store.start();
    const user = userEvent.setup();
    renderApp({ editing: "new" });
    const title = await screen.findByRole("textbox", { name: "Title" });
    await waitFor(() => expect(document.activeElement).toBe(title));
    await user.type(title, "cà phê sữa đá");
    await user.type(bodyBox(), "Ít đá");
    expect(shown().draftDirty).toBe(true);
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByText(/“Cà phê sữa đá” already says much the same/)).toBeTruthy();
    expect(host.last("saveMemory")).toMatchObject({
      title: "cà phê sữa đá",
      body: "Ít đá",
      kind: "note",
    });

    await user.click(screen.getByRole("button", { name: "Update it instead" }));
    await waitFor(() => expect(shown().selectedMemoryId).toBe("m1"));
    expect(host.last("updateMemory")).toMatchObject({
      id: "m1",
      title: "cà phê sữa đá",
      body: "Ít đá",
      expected_updated_at: T0,
    });
    expect(shown()).toMatchObject({ editing: "none", confirmDiscard: false });
    expect(loadDraft("new")).toBeUndefined();
  });

  it("Save as new saves anyway, and opens the new memory", async () => {
    const store = seed();
    const host = store.start();
    const user = userEvent.setup();
    renderApp({ editing: "new" });
    await user.type(await screen.findByRole("textbox", { name: "Title" }), "Morning routine");
    await user.type(bodyBox(), "Run first");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await user.click(await screen.findByRole("button", { name: "Save as new" }));
    await waitFor(() => expect(shown().selectedMemoryId).toMatch(/^new/));
    expect(host.last("saveMemory")).toMatchObject({ title: "Morning routine", force: true });
  });

  it("opening another memory over a written one asks first", async () => {
    seed().start();
    const user = userEvent.setup();
    renderApp({ editing: "new" });
    await user.type(await screen.findByRole("textbox", { name: "Title" }), "Half a thought");

    await user.click(screen.getByRole("button", { name: "Probe: open m2" }));
    const ask = await screen.findByRole("alertdialog", { name: "Discard this new memory?" });
    await user.click(within(ask).getByRole("button", { name: "Keep writing" }));
    expect(shown()).toMatchObject({ editing: "new", selectedMemoryId: null });
    expect(screen.getByRole("textbox", { name: "Title" })).toHaveProperty(
      "value",
      "Half a thought",
    );

    await user.click(screen.getByRole("button", { name: "Probe: open m2" }));
    await user.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Discard" }),
    );
    expect(shown()).toMatchObject({ editing: "none", selectedMemoryId: "m2" });
    expect(loadDraft("new")).toBeUndefined();
    expect(await screen.findByRole("heading", { name: "Morning routine" })).toBeTruthy();
  });
});

describe("links", () => {
  it("hovering a link lights it in the space; × removes it", async () => {
    const store = seed();
    const host = store.start();
    const user = userEvent.setup();
    renderApp();
    const link = await screen.findByRole("button", { name: "Morning routine" });
    await user.hover(link);
    expect(shown().searchLit).toEqual(["m2"]);
    await user.unhover(link);
    expect(shown().searchLit).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Remove link to “Morning routine”" }));
    await waitFor(() => expect(host.last("unlinkMemories")).toEqual({ from: "m1", to: "m2" }));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Morning routine" })).toBeNull(),
    );
  });

  it("moving from one link straight to the next, then away, leaves nothing lit", async () => {
    const store = seed();
    store.add(memory("m4", { title: "Evening routine" }));
    store.links.push({ from: "m1", to: "m4", kind: "related" });
    store.start();
    const user = userEvent.setup();
    renderApp();
    const morning = await screen.findByRole("button", { name: "Morning routine" });
    const evening = screen.getByRole("button", { name: "Evening routine" });
    await user.hover(morning);
    // In a real window the pointer leaves one row and enters the next before React renders.
    act(() => {
      fireEvent.mouseLeave(morning);
      fireEvent.mouseEnter(evening);
    });
    expect(shown().searchLit).toEqual(["m4"]);
    await user.unhover(evening);
    expect(shown().searchLit).toEqual([]);

    // Closing the panel while a link is lit clears it too.
    await user.hover(morning);
    expect(shown().searchLit).toEqual(["m2"]);
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(shown().searchLit).toEqual([]);
  });

  it("Add link picks a memory by search and a link kind", async () => {
    const store = seed();
    const host = store.start();
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("heading", { name: "Cà phê sữa đá" });
    await user.click(screen.getByRole("button", { name: "Add link" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Link kind" }), "derived_from");
    await user.type(screen.getByRole("searchbox", { name: /Find a memory/ }), "coffee");
    await user.click(await screen.findByRole("button", { name: /Coffee order/ }));
    await waitFor(() =>
      expect(host.last("linkMemories")).toEqual({ from: "m1", to: "m3", kind: "derived_from" }),
    );
  });
});

describe("the ⋯ menu", () => {
  it("Delete forever appears only on archived memories and asks to confirm", async () => {
    const store = seed();
    const host = store.start();
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("heading", { name: "Cà phê sữa đá" });
    await user.click(screen.getByRole("button", { name: "More actions" }));
    const menu = screen.getByRole("menu");
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((i) => i.textContent),
    ).toEqual(["Merge with…", "Archive"]);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(shown().selectedMemoryId).toBe("m1"); // Esc closed the menu, not the panel

    cleanup();
    renderApp({ selectedMemoryId: "a1" });
    await screen.findByRole("heading", { name: "Old idea" });
    expect(screen.getByText(/Archived/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "More actions" }));
    expect(
      within(screen.getByRole("menu"))
        .getAllByRole("menuitem")
        .map((i) => i.textContent),
    ).toEqual(["Restore", "Delete forever"]);
    await user.click(screen.getByRole("menuitem", { name: "Delete forever" }));
    const ask = screen.getByRole("alertdialog", { name: "Delete “Old idea” forever?" });
    await user.click(within(ask).getByRole("button", { name: "Cancel" }));
    expect(host.count("deleteMemoryForever")).toBe(0);

    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Delete forever" }));
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete forever" }),
    );
    await waitFor(() => expect(host.last("deleteMemoryForever")).toEqual({ id: "a1" }));
    await waitFor(() => expect(shown().selectedMemoryId).toBeNull());
    expect(screen.queryByRole("complementary")).toBeNull();
  });

  it("Archive archives, with an undo", async () => {
    const store = seed();
    const host = store.start();
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("heading", { name: "Cà phê sữa đá" });
    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Archive" }));
    await waitFor(() => expect(host.last("archiveMemory")).toEqual({ id: "m1" }));
    expect(await screen.findByText("Archived “Cà phê sữa đá”")).toBeTruthy();
  });

  it("Merge with… archives the other memory with a supersedes link", async () => {
    const store = seed();
    const host = store.start();
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("heading", { name: "Cà phê sữa đá" });
    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Merge with…" }));

    const find = screen.getByRole("searchbox", { name: /Find a memory/ });
    await user.type(find, "o");
    // The memory itself is never offered.
    await screen.findByRole("button", { name: /Coffee order/ });
    expect(screen.queryByRole("button", { name: /Cà phê sữa đá/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: /Coffee order/ }));

    expect(await screen.findByText(/“Coffee order” is archived/)).toBeTruthy();
    const text = screen.getByRole("textbox", { name: "Combined text" });
    expect(text).toHaveProperty("value", "Uống mỗi sáng ☕");
    await user.click(screen.getByRole("button", { name: "Use “Coffee order”’s text" }));
    expect(text).toHaveProperty("value", "Two shots, oat milk");
    await user.click(screen.getByRole("button", { name: "Merge" }));

    await waitFor(() =>
      expect(host.last("mergeMemories")).toEqual({
        keep: "m1",
        other: "m3",
        body: "Two shots, oat milk",
      }),
    );
    expect(store.get("m3").archived).toBe(true);
    expect(store.links).toContainEqual({ from: "m1", to: "m3", kind: "supersedes" });
    // Back in the memory, the link reads "Replaces".
    expect(await screen.findByText("Replaces")).toBeTruthy();
  });

  it("Merge never writes the old text over a change made meanwhile", async () => {
    const store = seed();
    const host = store.start();
    const user = userEvent.setup();
    renderApp();
    await screen.findByRole("heading", { name: "Cà phê sữa đá" });
    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(screen.getByRole("menuitem", { name: "Merge with…" }));
    await user.type(screen.getByRole("searchbox", { name: /Find a memory/ }), "coffee");
    await user.click(await screen.findByRole("button", { name: /Coffee order/ }));
    const text = await screen.findByRole("textbox", { name: "Combined text" });

    // Claude Code edits the kept memory while the merge step is open.
    const reads = host.count("getMemory");
    store.change("m1", { body: "Claude's newer text" }, "claude-code");
    await waitFor(() => expect(host.count("getMemory")).toBeGreaterThan(reads));
    await user.click(screen.getByRole("button", { name: "Merge" }));
    expect(await screen.findByText(/changed while you were merging/)).toBeTruthy();
    expect(host.count("mergeMemories")).toBe(0);
    expect(text).toHaveProperty("value", "Claude's newer text");

    await user.click(screen.getByRole("button", { name: "Merge" }));
    await waitFor(() => expect(host.last("mergeMemories")).toEqual({ keep: "m1", other: "m3" }));
  });
});
