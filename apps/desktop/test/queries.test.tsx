import type { Change, HostMethod, HostRequest } from "@kepler/backend/protocol";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The real rpc client on a real MessageChannel, with a fake back-end host on the other end.
vi.mock("../src/renderer/src/host", async () => {
  const { createRpcClient } = await import("../src/renderer/src/rpc");
  return { rpc: createRpcClient({ timeoutMs: 2_000 }) };
});

import {
  isChangedElsewhere,
  useArchiveMemory,
  useHostMutation,
  useRestoreMemory,
  useUpdateMemory,
} from "../src/renderer/src/data/mutations";
import {
  connectLiveUpdates,
  createQueryClient,
  holdLiveUpdates,
  invalidateFor,
  keys,
  LIVE_UPDATE_WINDOW_MS,
  queryKeysFor,
  useDockCounts,
  useJobStatus,
  useMemories,
  useMemory,
  useSearch,
  useSessions,
} from "../src/renderer/src/data/queries";
import { useUndo } from "../src/renderer/src/data/undo";
import { rpc } from "../src/renderer/src/host";
import { createRpcClient } from "../src/renderer/src/rpc";
import { useShortcuts } from "../src/renderer/src/shell/useShortcuts";
import { AppStateProvider } from "../src/renderer/src/state/AppStateProvider";
import { initialState } from "../src/renderer/src/state/app-state";

/** A window with the shortcuts on and a text field. */
function Keys() {
  useShortcuts();
  return <input aria-label="field" />;
}

type Handler = (params: never) => unknown;

/** A host that fails a call the way the real one does. */
class HostFailure {
  constructor(
    readonly error: string,
    readonly code?: string,
    readonly details?: unknown,
  ) {}
}

interface FakeHost {
  calls: { method: HostMethod; params: unknown }[];
  count(method: HostMethod): number;
  push(changes: Change[]): void;
  close(): void;
}

const open: FakeHost[] = [];

/** Attaches a new port to the rpc client and answers calls from `handlers`. */
function startHost(handlers: Partial<Record<HostMethod, Handler>>): FakeHost {
  const channel = new MessageChannel();
  const calls: FakeHost["calls"] = [];
  channel.port2.onmessage = (e: MessageEvent<HostRequest>) => {
    const { id, method, params } = e.data;
    calls.push({ method, params });
    try {
      const result = (handlers[method] as Handler | undefined)?.(params as never) ?? null;
      channel.port2.postMessage({ id, ok: true, result });
    } catch (error) {
      if (!(error instanceof HostFailure)) throw error;
      channel.port2.postMessage({
        id,
        ok: false,
        error: error.error,
        code: error.code,
        details: error.details,
      });
    }
  };
  rpc.attach(channel.port1);
  const host: FakeHost = {
    calls,
    count: (method) => calls.filter((c) => c.method === method).length,
    push: (changes) => channel.port2.postMessage({ event: "changes", changes }),
    close: () => {
      channel.port1.close();
      channel.port2.close();
    },
  };
  open.push(host);
  return host;
}

const memory = (id: string, over: Record<string, unknown> = {}) => ({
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
  createdAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
  ...over,
});

let client: QueryClient;
let stopLive: () => void;

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

/** For components that listen for shortcuts: they also need the app state. */
function shortcutsWrapper({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={client}>
      <AppStateProvider initial={initialState(true, true)}>{children}</AppStateProvider>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  client = createQueryClient();
  stopLive = connectLiveUpdates(rpc, client);
});

afterEach(() => {
  stopLive();
  cleanup();
  for (const host of open.splice(0)) host.close();
  vi.useRealTimers();
});

describe("invalidateFor", () => {
  const seed = () => {
    const all = {
      memory: keys.memory("m1"),
      otherMemory: keys.memory("m2"),
      history: keys.memoryHistory("m1"),
      list: keys.memories({}),
      counts: keys.counts(),
      sessions: keys.sessions({}),
      sessionDetail: keys.session("s1", 1),
      projects: keys.projects(false),
      jobStatus: keys.jobStatus(),
    };
    for (const key of Object.values(all)) client.setQueryData(key, "x");
    return all;
  };
  const stale = (key: readonly unknown[]) => client.getQueryState(key)?.isInvalidated === true;

  it("a memory change invalidates that memory, its history and the list, not sessions", async () => {
    const k = seed();
    await invalidateFor(client, [{ tbl: "memory", rowId: "m1", op: "update" }]);

    expect(stale(k.memory)).toBe(true);
    expect(stale(k.history)).toBe(true);
    expect(stale(k.list)).toBe(true);
    expect(stale(k.counts)).toBe(true);
    expect(stale(k.otherMemory)).toBe(false);
    expect(stale(k.sessions)).toBe(false);
    expect(stale(k.jobStatus)).toBe(false);
  });

  it("refreshes what embeds memories: projects, an open session and search", async () => {
    const k = seed();
    client.setQueryData(keys.search("x", {}), []);
    await invalidateFor(client, [{ tbl: "memory", rowId: "m1", op: "insert" }]);
    expect(stale(k.projects)).toBe(true);
    expect(stale(k.sessionDetail)).toBe(true);
    expect(stale(keys.search("x", {}))).toBe(true);
  });

  it("a session change invalidates sessions and that session and the open memories (their panel names it), not the memory list", async () => {
    const k = seed();
    await invalidateFor(client, [{ tbl: "session", rowId: "s1", op: "update" }]);
    expect(stale(k.sessions)).toBe(true);
    expect(stale(k.sessionDetail)).toBe(true);
    expect(stale(k.counts)).toBe(true);
    expect(stale(k.list)).toBe(false);
    expect(stale(k.memory)).toBe(true);
  });

  it("a project change invalidates projects", async () => {
    const k = seed();
    client.setQueryData(keys.project("p1"), "x");
    await invalidateFor(client, [{ tbl: "project", rowId: "p1", op: "update" }]);
    expect(stale(k.projects)).toBe(true);
    expect(stale(keys.project("p1"))).toBe(true);
    expect(stale(k.counts)).toBe(true);
    expect(stale(k.list)).toBe(false);
  });

  it("a link change refreshes every memory, because only the from side is named", async () => {
    const k = seed();
    await invalidateFor(client, [{ tbl: "link", rowId: "m1", op: "insert" }]);
    expect(stale(k.memory)).toBe(true);
    expect(stale(k.otherMemory)).toBe(true);
    expect(stale(k.list)).toBe(false);
  });

  it('rowId "*" refetches everything for that table', async () => {
    const k = seed();
    await invalidateFor(client, [{ tbl: "memory", rowId: "*", op: "update" }]);
    expect(stale(k.memory)).toBe(true);
    expect(stale(k.otherMemory)).toBe(true);
    expect(stale(k.history)).toBe(true);
    expect(stale(k.list)).toBe(true);
    expect(stale(k.sessions)).toBe(false);
  });

  it("after a restore (every table, rowId *) everything on screen is fetched again", async () => {
    const k = seed();
    const tables = ["memory", "session", "project", "project_path", "document", "link"];
    await invalidateFor(
      client,
      tables.map((tbl) => ({ tbl, rowId: "*", op: "update" as const })),
    );
    for (const [name, key] of Object.entries(k)) {
      if (name !== "jobStatus") expect(stale(key), name).toBe(true);
    }
  });

  it("names each key once, however many changes there are", () => {
    const changes: Change[] = [
      { tbl: "memory", rowId: "m1", op: "update" },
      { tbl: "memory", rowId: "m1", op: "update" },
      { tbl: "memory", rowId: "m2", op: "insert" },
    ];
    const names = queryKeysFor(changes).map((key) => JSON.stringify(key));
    expect(new Set(names).size).toBe(names.length);
    expect(names).toContain(JSON.stringify(["memory", "m2"]));
  });

  it("refreshes the space for memories, projects and links, and nothing else", () => {
    const space = JSON.stringify(keys.spaceScene());
    const touches = (tbl: string, rowId = "x") =>
      queryKeysFor([{ tbl, rowId, op: "update" }]).some((key) => JSON.stringify(key) === space);
    for (const tbl of ["memory", "project", "link"]) expect(touches(tbl), tbl).toBe(true);
    for (const tbl of ["session", "project_path", "document"])
      expect(touches(tbl), tbl).toBe(false);
  });

  it("a renamed project or session refreshes the memories that show its name, and search (UI-40)", () => {
    const touched = (tbl: string) =>
      queryKeysFor([{ tbl, rowId: "x", op: "update" }]).map((key) => JSON.stringify(key));
    expect(touched("project")).toEqual(
      expect.arrayContaining([JSON.stringify(["memory"]), JSON.stringify(["search"])]),
    );
    expect(touched("session")).toContain(JSON.stringify(["memory"]));
  });

  it("ignores tables it doesn't know", async () => {
    const k = seed();
    await invalidateFor(client, [{ tbl: "mystery", rowId: "1", op: "insert" }]);
    for (const key of Object.values(k)) expect(stale(key)).toBe(false);
  });
});

describe("live updates", () => {
  it("a memory change from the host refetches the list on screen, and not sessions", async () => {
    const host = startHost({ listMemoryRows: () => [], listSessionRows: () => [] });
    renderHook(
      () => {
        useMemories();
        useSessions();
      },
      { wrapper },
    );
    await waitFor(() => expect(host.count("listMemoryRows")).toBe(1));
    await waitFor(() => expect(host.count("listSessionRows")).toBe(1));

    host.push([{ tbl: "memory", rowId: "m1", op: "insert" }]);
    await waitFor(() => expect(host.count("listMemoryRows")).toBe(2));
    await new Promise((r) => setTimeout(r, 30));
    expect(host.count("listSessionRows")).toBe(1);
  });

  /** A change source the test drives by hand, in place of the rpc client. */
  function manualSource() {
    let emit: (changes: Change[]) => void = () => {};
    let reconnect: () => void = () => {};
    return {
      source: {
        onChanges: (listener: (changes: Change[]) => void) => {
          emit = listener;
          return () => {};
        },
        onReconnect: (listener: () => void) => {
          reconnect = listener;
          return () => {};
        },
      },
      emit: (changes: Change[]) => emit(changes),
      reconnect: () => reconnect(),
    };
  }
  const counts = { memories: 5, sessions: 0, projects: 0 };
  const settle = () => new Promise((r) => setTimeout(r, LIVE_UPDATE_WINDOW_MS + 150));

  it("a burst of 50 changes refetches each affected query once", async () => {
    stopLive();
    const manual = manualSource();
    stopLive = connectLiveUpdates(manual.source, client);
    const host = startHost({
      listMemoryRows: () => [],
      countAll: () => counts,
      getMemory: () => ({ memory: memory("m1") }),
      listSessionRows: () => [],
    });
    renderHook(
      () => {
        useMemories();
        useDockCounts();
        useMemory("m1");
        useSessions();
      },
      { wrapper },
    );
    await waitFor(() => expect(host.count("listMemoryRows")).toBe(1));
    await waitFor(() => expect(host.count("countAll")).toBe(1));
    await waitFor(() => expect(host.count("getMemory")).toBe(1));
    await waitFor(() => expect(host.count("listSessionRows")).toBe(1));

    // An import or the summarizer writes: one push per write, each its own event.
    for (let i = 0; i < 50; i++) manual.emit([{ tbl: "memory", rowId: `m${i % 5}`, op: "update" }]);
    await settle();

    expect(host.count("listMemoryRows")).toBe(2);
    expect(host.count("countAll")).toBe(2);
    expect(host.count("getMemory")).toBe(2);
    expect(host.count("listSessionRows")).toBe(1);
  });

  it("a steady stream still refreshes: the window starts at the first change, not the last", async () => {
    stopLive();
    const manual = manualSource();
    stopLive = connectLiveUpdates(manual.source, client);
    const host = startHost({ countAll: () => counts });
    renderHook(() => useDockCounts(), { wrapper });
    await waitFor(() => expect(host.count("countAll")).toBe(1));

    // A change every 50 ms for 600 ms: a debounce would wait for the stream to stop.
    for (let i = 0; i < 12; i++) {
      manual.emit([{ tbl: "memory", rowId: `m${i}`, op: "insert" }]);
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(host.count("countAll")).toBeGreaterThanOrEqual(2);
  });

  it("while a bulk holds them, changes wait and refresh once at its end (UI-20)", async () => {
    stopLive();
    const manual = manualSource();
    stopLive = connectLiveUpdates(manual.source, client);
    const host = startHost({ countAll: () => counts });
    renderHook(() => useDockCounts(), { wrapper });
    await waitFor(() => expect(host.count("countAll")).toBe(1));

    const release = holdLiveUpdates(client);
    for (let i = 0; i < 5; i++) {
      manual.emit([{ tbl: "memory", rowId: `m${i}`, op: "update" }]);
      await settle();
    }
    expect(host.count("countAll")).toBe(1);
    release();
    await waitFor(() => expect(host.count("countAll")).toBe(2));
    await settle();
    expect(host.count("countAll")).toBe(2);
  });

  it("stopping drops changes still waiting for their window", async () => {
    stopLive();
    const manual = manualSource();
    stopLive = connectLiveUpdates(manual.source, client);
    const host = startHost({ countAll: () => counts });
    renderHook(() => useDockCounts(), { wrapper });
    await waitFor(() => expect(host.count("countAll")).toBe(1));

    manual.emit([{ tbl: "memory", rowId: "m1", op: "insert" }]);
    stopLive();
    await settle();
    expect(host.count("countAll")).toBe(1);
  });

  it("a reconnect refetches what is shown", async () => {
    let title = "Before";
    startHost({ getMemory: () => ({ memory: memory("m1", { title }) }) });
    const { result } = renderHook(() => useMemory("m1"), { wrapper });
    await waitFor(() => expect(result.current.data?.memory.title).toBe("Before"));

    // The back end restarted: main hands over a new port. Changes made meanwhile were never pushed.
    title = "After";
    startHost({ getMemory: () => ({ memory: memory("m1", { title }) }) });
    await waitFor(() => expect(result.current.data?.memory.title).toBe("After"));
  });

  it("the first port is not a reconnect, the second is", () => {
    const fresh = createRpcClient();
    const stop = connectLiveUpdates(fresh, client);
    const spy = vi.spyOn(client, "invalidateQueries");
    const first = new MessageChannel();
    const second = new MessageChannel();
    fresh.attach(first.port1);
    expect(spy).not.toHaveBeenCalled();
    fresh.attach(second.port1);
    expect(spy).toHaveBeenCalledTimes(1);
    stop();
    for (const port of [first.port1, first.port2, second.port1, second.port2]) port.close();
  });
});

describe("mutations", () => {
  it("surface changed_elsewhere as a typed error carrying the current memory", async () => {
    const current = memory("m1", { title: "Changed by Claude" });
    startHost({
      updateMemory: () => {
        throw new HostFailure("This memory changed since you opened it.", "changed_elsewhere", {
          current,
        });
      },
    });
    const { result } = renderHook(() => useUpdateMemory(), { wrapper });
    await act(async () => {
      result.current.mutate({ id: "m1", body: "mine", expected_updated_at: "old" });
    });
    await waitFor(() => expect(result.current.isError).toBe(true));
    const error = result.current.error;
    expect(isChangedElsewhere(error)).toBe(true);
    if (isChangedElsewhere(error)) expect(error.details.current.title).toBe("Changed by Claude");
  });

  it("other failures are not changed_elsewhere", () => {
    expect(isChangedElsewhere(new Error("x"))).toBe(false);
    expect(isChangedElsewhere(null)).toBe(false);
  });

  it("a generic mutation calls any host method", async () => {
    const host = startHost({ backupNow: () => ({ path: "p" }) });
    const { result } = renderHook(() => useHostMutation("backupNow"), { wrapper });
    await act(async () => {
      await result.current.mutateAsync({});
    });
    expect(host.count("backupNow")).toBe(1);
  });
});

describe("undo", () => {
  /** A host that keeps one memory, like the real one: an update changes only what it names. */
  function memoryHost(failReads = false) {
    let stored = memory("m1", { title: "Same" });
    const update = (p: Record<string, unknown>) => {
      const next = { ...stored };
      for (const field of ["title", "body", "kind", "pinned"] as const) {
        if (p[field] !== undefined) Object.assign(next, { [field]: p[field] });
      }
      if (p.project !== undefined) next.projectId = p.project as null;
      stored = next;
      return stored;
    };
    const host = startHost({
      getMemory: () => {
        if (failReads) throw new HostFailure("The back end is restarting.", "unavailable");
        return { memory: stored, project: null, session: null, links: [] };
      },
      updateMemory: update,
      archiveMemory: () => memory("m1", { archived: true }),
      restoreMemory: () => memory("m1"),
    });
    /** Claude's own write, between the app's edit and its undo. */
    const claudeWrites = (p: Record<string, unknown>) => update(p);
    return { ...host, claudeWrites };
  }

  it("Ctrl+Z after an edit puts back the field it changed, as a new version", async () => {
    const host = memoryHost();
    const { result } = renderHook(() => ({ edit: useUpdateMemory(), undo: useUndo() }), {
      wrapper,
    });
    await act(async () => {
      await result.current.edit.mutateAsync({ id: "m1", body: "New text" });
    });
    expect(result.current.undo.lastLabel).toMatch(/^Edited/);

    render(<Keys />, { wrapper: shortcutsWrapper });
    await userEvent.setup().keyboard("{Control>}z{/Control}");

    await waitFor(() => expect(host.count("updateMemory")).toBe(2));
    const undo = host.calls.filter((c) => c.method === "updateMemory")[1];
    expect(undo?.params).toEqual({ id: "m1", reason: "undo", body: "Body" });
    await waitFor(() => expect(result.current.undo.lastLabel).toBeNull());
  });

  it("undoing a pin leaves the text Claude wrote since alone (UI-18)", async () => {
    const host = memoryHost();
    const { result } = renderHook(() => ({ edit: useUpdateMemory(), undo: useUndo() }), {
      wrapper,
    });
    await act(async () => {
      await result.current.edit.mutateAsync({ id: "m1", pinned: true });
    });
    host.claudeWrites({ body: "Claude's text" });
    await act(async () => {
      await result.current.undo.undoLast();
    });
    const undo = host.calls.filter((c) => c.method === "updateMemory")[1];
    expect(undo?.params).toEqual({ id: "m1", reason: "undo", pinned: false });
    expect(result.current.undo.error).toBeNull();
  });

  it("an edit whose memory can't be read first is saved, and says it has no Undo (UI-43)", async () => {
    const host = memoryHost(true);
    const { result } = renderHook(() => ({ edit: useUpdateMemory(), undo: useUndo() }), {
      wrapper,
    });
    await act(async () => {
      await result.current.edit.mutateAsync({ id: "m1", body: "New text" });
    });
    expect(host.count("updateMemory")).toBe(1);
    expect(result.current.undo.lastLabel).toBeNull();
    expect(result.current.undo.notice).toMatch(/can't be undone/);
  });

  it("labels a pin as a pin, even when the other fields are passed as undefined", async () => {
    startHost({
      getMemory: () => ({ memory: memory("m1"), project: null, session: null, links: [] }),
      updateMemory: () => memory("m1", { pinned: true }),
    });
    const { result } = renderHook(() => ({ edit: useUpdateMemory(), undo: useUndo() }), {
      wrapper,
    });
    await act(async () => {
      await result.current.edit.mutateAsync({
        id: "m1",
        pinned: true,
        title: undefined,
        body: undefined,
      });
    });
    expect(result.current.undo.lastLabel).toBe("Pinned “Memory m1”");
  });

  it("an edit that changed nothing leaves nothing to undo", async () => {
    memoryHost();
    const { result } = renderHook(() => ({ edit: useUpdateMemory(), undo: useUndo() }), {
      wrapper,
    });
    await act(async () => {
      await result.current.edit.mutateAsync({ id: "m1", title: "Same" });
    });
    expect(result.current.undo.lastLabel).toBeNull();
  });

  it("Ctrl+Z after an archive restores the memory", async () => {
    const host = memoryHost();
    const { result } = renderHook(() => ({ archive: useArchiveMemory(), undo: useUndo() }), {
      wrapper,
    });
    await act(async () => {
      await result.current.archive.mutateAsync({ id: "m1" });
    });
    expect(result.current.undo.lastLabel).toMatch(/^Archived/);

    render(<Keys />, { wrapper: shortcutsWrapper });
    await userEvent.setup().keyboard("{Control>}z{/Control}");
    await waitFor(() => expect(host.count("restoreMemory")).toBe(1));
    expect(host.count("archiveMemory")).toBe(1);
  });

  it("undoing never pushes: a second Ctrl+Z does nothing", async () => {
    const host = memoryHost();
    const { result } = renderHook(() => ({ archive: useArchiveMemory(), undo: useUndo() }), {
      wrapper,
    });
    await act(async () => {
      await result.current.archive.mutateAsync({ id: "m1" });
    });
    await act(async () => {
      await result.current.undo.undoLast();
      await result.current.undo.undoLast();
    });
    expect(host.count("restoreMemory")).toBe(1);
    expect(host.count("archiveMemory")).toBe(1);
  });

  it("restoring a memory can be undone by archiving it again", async () => {
    const host = memoryHost();
    const { result } = renderHook(() => ({ restore: useRestoreMemory(), undo: useUndo() }), {
      wrapper,
    });
    await act(async () => {
      await result.current.restore.mutateAsync({ id: "m1" });
      await result.current.undo.undoLast();
    });
    expect(host.count("archiveMemory")).toBe(1);
  });

  it("undoes the newest first, one per press", async () => {
    const { result } = renderHook(() => useUndo(), { wrapper });
    const order: string[] = [];
    act(() => {
      result.current.push({ label: "First", undo: async () => void order.push("first") });
      result.current.push({ label: "Second", undo: async () => void order.push("second") });
    });
    expect(result.current.lastLabel).toBe("Second");
    await act(() => result.current.undoLast());
    expect(order).toEqual(["second"]);
    expect(result.current.lastLabel).toBe("First");
  });

  it("keeps the failure when an undo fails, instead of dropping it silently", async () => {
    const { result } = renderHook(() => useUndo(), { wrapper });
    act(() =>
      result.current.push({
        label: "Edited it",
        undo: async () => {
          throw new Error("No memory with id m1.");
        },
      }),
    );
    await act(() => result.current.undoLast());
    expect(result.current.error).toBe("No memory with id m1.");
    expect(result.current.lastLabel).toBeNull();
  });

  it("Ctrl+Z is left to the field when focus is in an input", async () => {
    const run = vi.fn(async () => {});
    const { result } = renderHook(() => useUndo(), { wrapper });
    act(() => result.current.push({ label: "Edited it", undo: run }));

    render(<Keys />, { wrapper: shortcutsWrapper });
    const user = userEvent.setup();
    await user.click(screen.getByRole("textbox", { name: "field" }));
    await user.keyboard("{Control>}z{/Control}");
    expect(run).not.toHaveBeenCalled();

    await user.click(document.body);
    await user.keyboard("{Control>}z{/Control}");
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("Ctrl+Z is left to a contenteditable and a textarea too", async () => {
    const run = vi.fn(async () => {});
    const { result } = renderHook(() => useUndo(), { wrapper });
    act(() => result.current.push({ label: "Edited it", undo: run }));

    render(
      <>
        <Keys />
        {/* biome-ignore lint/a11y/useSemanticElements: the test needs a contenteditable element, which an input is not */}
        <div
          contentEditable
          suppressContentEditableWarning
          tabIndex={0}
          role="textbox"
          aria-label="rich"
        >
          <span>text</span>
        </div>
        <textarea aria-label="long" />
      </>,
      { wrapper: shortcutsWrapper },
    );
    const user = userEvent.setup();
    await user.click(screen.getByLabelText("rich"));
    await user.keyboard("{Control>}z{/Control}");
    await user.click(screen.getByRole("textbox", { name: "long" }));
    await user.keyboard("{Control>}z{/Control}");
    expect(run).not.toHaveBeenCalled();
  });

  it("each QueryClient has its own stack", async () => {
    const other = createQueryClient();
    const first = renderHook(() => useUndo(), { wrapper });
    const second = renderHook(() => useUndo(), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={other}>{children}</QueryClientProvider>
      ),
    });
    act(() => first.result.current.push({ label: "Only here", undo: async () => {} }));
    expect(first.result.current.lastLabel).toBe("Only here");
    expect(second.result.current.lastLabel).toBeNull();
  });
});

describe("search", () => {
  it("waits 120 ms after the last keystroke and then asks once", async () => {
    const host = startHost({ search: () => [] });
    const { rerender } = renderHook(({ q }) => useSearch(q), {
      wrapper,
      initialProps: { q: "" },
    });
    rerender({ q: "p" });
    rerender({ q: "pa" });
    rerender({ q: "pal" });
    await new Promise((r) => setTimeout(r, 60));
    expect(host.count("search")).toBe(0);
    await waitFor(() => expect(host.count("search")).toBe(1));
    expect(host.calls.find((c) => c.method === "search")?.params).toMatchObject({ query: "pal" });
  });

  it("asks nothing for an empty box", async () => {
    const host = startHost({ search: () => [] });
    renderHook(() => useSearch("   "), { wrapper });
    await new Promise((r) => setTimeout(r, 200));
    expect(host.count("search")).toBe(0);
  });
});

describe("job status", () => {
  const status = (over: Record<string, unknown> = {}) => ({
    waiting: 0,
    running: 0,
    failed: 0,
    waitingForClaude: 0,
    paused: false,
    claudeCode: "connected",
    claudeDesktop: "connected",
    ...over,
  });

  it("polls every 5 seconds and refreshes sessions only when the counts change", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
    let current = status({ running: 1 });
    const host = startHost({ jobStatus: () => current, listSessionRows: () => [] });
    renderHook(
      () => {
        useJobStatus();
        useSessions();
      },
      { wrapper },
    );
    await vi.waitFor(() => expect(host.count("jobStatus")).toBe(1));
    await vi.waitFor(() => expect(host.count("listSessionRows")).toBe(1));

    // Nothing changed: it polls, and sessions are left alone.
    await vi.advanceTimersByTimeAsync(5_000);
    await vi.waitFor(() => expect(host.count("jobStatus")).toBe(2));
    await vi.advanceTimersByTimeAsync(50);
    expect(host.count("listSessionRows")).toBe(1);

    // A summary finished: the counts moved, so the sessions' summaryState is fetched again.
    current = status({ running: 0 });
    await vi.advanceTimersByTimeAsync(5_000);
    await vi.waitFor(() => expect(host.count("jobStatus")).toBe(3));
    await vi.waitFor(() => expect(host.count("listSessionRows")).toBe(2));
  });

  it("doesn't poll while the window is hidden", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
    const host = startHost({ jobStatus: () => status() });
    renderHook(() => useJobStatus(), { wrapper });
    await vi.waitFor(() => expect(host.count("jobStatus")).toBe(1));

    const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(15_000);
    expect(host.count("jobStatus")).toBe(1);
    hidden.mockRestore();
  });
});
