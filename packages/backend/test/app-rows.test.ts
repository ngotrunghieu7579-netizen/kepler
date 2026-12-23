// The app's own listings and counts: the List sheet, the Sessions timeline and the dock.
// These are not MCP tools and are not capped like them.
import { describe, expect, it } from "vitest";
import { type Store, writeTx } from "../src/db/open.js";
import { createHost } from "../src/host/host.js";
import type { MemoryListRow, SessionView } from "../src/host/protocol.js";
import { enqueue } from "../src/jobs/queue.js";
import { saveMemoryRow } from "../src/ops/memory.js";
import { createProject, listProjects } from "../src/ops/projects.js";
import { freshStore } from "./helpers.js";

async function call<T>(store: Store, method: string, params: unknown = {}): Promise<T> {
  const res = await createHost(store).handle({
    id: 1,
    method: method as never,
    params: params as never,
  });
  if (!res.ok) throw new Error(res.error);
  return res.result as T;
}

/** `n` memories inserted directly, each with a body of a few kilobytes. Newest last. */
function seedMemories(store: Store, n: number, over: { archived?: boolean; kind?: string } = {}) {
  const body = `First line of the body\n${"Lorem ipsum dolor sit amet. ".repeat(150)}`; // ~4 KB
  const insert = store.db.prepare(
    `insert into memory (id, title, body, kind, scope, project_id, source, session_id, pinned, archived, created_at, updated_at)
     values (:id, :title, :body, :kind, 'general', null, 'claude-code', null, 0, :archived, :at, :at)`,
  );
  writeTx(store, () => {
    for (let i = 0; i < n; i++) {
      const at = new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString();
      insert.run({
        id: `${over.archived ? "a" : "m"}${over.kind ?? ""}${i}`,
        title: `Memory ${i}`,
        body,
        kind: over.kind ?? "note",
        archived: over.archived ? 1 : 0,
        at,
      });
    }
  });
}

/** `n` sessions inserted directly. Newest last. */
function seedSessions(store: Store, n: number, archived = false) {
  const insert = store.db.prepare(
    `insert into session (id, client, title, started_at, archived, created_at, updated_at)
     values (:id, 'claude-code', :title, :at, :archived, :at, :at)`,
  );
  writeTx(store, () => {
    for (let i = 0; i < n; i++) {
      const at = new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString();
      insert.run({
        id: `${archived ? "x" : "s"}${i}`,
        title: `Session ${i}`,
        at,
        archived: archived ? 1 : 0,
      });
    }
  });
}

describe("listMemoryRows", () => {
  it("returns 5,000 memories quickly, newest first, with a snippet and no body", async () => {
    const store = freshStore();
    seedMemories(store, 5_000);

    const started = performance.now();
    const rows = await call<MemoryListRow[]>(store, "listMemoryRows");
    const ms = performance.now() - started; // about 35 ms on the dev PC, through host.handle

    expect(rows).toHaveLength(5_000);
    expect(ms).toBeLessThan(1_500);
    expect(rows[0]?.title).toBe("Memory 4999");
    expect(rows.at(-1)?.title).toBe("Memory 0");
    expect(Object.keys(rows[0] ?? {}).sort()).toEqual(
      [
        "archived",
        "createdAt",
        "id",
        "kind",
        "pinned",
        "projectId",
        "sessionId",
        "snippet",
        "source",
        "title",
        "updatedAt",
      ].sort(),
    );
    expect(rows[0]).toMatchObject({
      snippet: "First line of the body",
      kind: "note",
      source: "claude-code",
      pinned: false,
      archived: false,
      projectId: null,
    });
    expect(rows.some((r) => "body" in r)).toBe(false);
    // What crosses to the renderer is small: no row carries its multi-kilobyte body.
    expect(JSON.stringify(rows).length).toBeLessThan(5_000 * 400);
    // Seeding 5,000 indexed memories takes most of the time on a busy PC. The read has its own limit above.
  }, 60_000);

  it("cuts the snippet to the first line, at most 160 characters, CRLF or not", async () => {
    const store = freshStore();
    writeTx(store, () => {
      saveMemoryRow(store.db, "user", {
        title: "Long",
        body: `${"x".repeat(300)}\nsecond`,
        kind: "note",
        pinned: false,
        projectId: null,
      });
      saveMemoryRow(store.db, "user", {
        title: "Crlf",
        body: "\r\n  Windows line\r\nnext",
        kind: "fact",
        pinned: true,
        projectId: null,
      });
    });
    const rows = await call<MemoryListRow[]>(store, "listMemoryRows");
    const long = rows.find((r) => r.title === "Long");
    expect(long?.snippet).toBe(`${"x".repeat(159)}…`);
    expect(long?.snippet.length).toBe(160);
    expect(rows.find((r) => r.title === "Crlf")).toMatchObject({
      snippet: "Windows line",
      kind: "fact",
      pinned: true,
      source: "user",
    });
  });

  it("lists active memories by default and only archived ones with archived: true", async () => {
    const store = freshStore();
    seedMemories(store, 3);
    seedMemories(store, 2, { archived: true });
    expect(await call<MemoryListRow[]>(store, "listMemoryRows")).toHaveLength(3);
    const archived = await call<MemoryListRow[]>(store, "listMemoryRows", { archived: true });
    expect(archived).toHaveLength(2);
    expect(archived.every((r) => r.archived)).toBe(true);
  });

  it("filters by project, by name or id", async () => {
    const store = freshStore();
    const atlas = createProject(store, "user", { name: "Atlas" });
    seedMemories(store, 2);
    writeTx(store, () =>
      saveMemoryRow(store.db, "user", {
        title: "In Atlas",
        body: "B",
        kind: "note",
        pinned: false,
        projectId: atlas.id,
      }),
    );
    for (const project of ["Atlas", atlas.id]) {
      const rows = await call<MemoryListRow[]>(store, "listMemoryRows", { project });
      expect(rows.map((r) => r.title)).toEqual(["In Atlas"]);
      expect(rows[0]?.projectId).toBe(atlas.id);
    }
  });

  it("project null lists only memories with no project (About me, SP-9)", async () => {
    const store = freshStore();
    const atlas = createProject(store, "user", { name: "Atlas" });
    seedMemories(store, 2);
    writeTx(store, () =>
      saveMemoryRow(store.db, "user", {
        title: "In Atlas",
        body: "B",
        kind: "note",
        pinned: false,
        projectId: atlas.id,
      }),
    );
    const rows = await call<MemoryListRow[]>(store, "listMemoryRows", { project: null });
    expect(rows.map((r) => r.title)).toEqual(["Memory 1", "Memory 0"]);
    expect(rows.every((r) => r.projectId === null)).toBe(true);
    // Leaving it out still lists every project's memories.
    expect(await call<MemoryListRow[]>(store, "listMemoryRows")).toHaveLength(3);
  });
});

describe("countAll", () => {
  it("counts active memories, sessions and projects, the same rows the lists show", async () => {
    const store = freshStore();
    seedMemories(store, 4);
    seedMemories(store, 2, { kind: "session_summary" });
    seedMemories(store, 3, { archived: true });
    seedSessions(store, 5);
    seedSessions(store, 1, true);
    createProject(store, "user", { name: "Atlas" });
    const gone = createProject(store, "user", { name: "Old" });
    writeTx(store, () =>
      store.db.prepare("update project set archived = 1 where id = ?").run(gone.id),
    );

    const counts = await call<{ memories: number; sessions: number; projects: number }>(
      store,
      "countAll",
    );
    expect(counts).toEqual({ memories: 6, sessions: 5, projects: 1 });
    expect(await call<MemoryListRow[]>(store, "listMemoryRows")).toHaveLength(counts.memories);
    expect(await call<SessionView[]>(store, "listSessionRows")).toHaveLength(counts.sessions);
    expect(listProjects(store, "user", {})).toHaveLength(counts.projects);
  });
});

describe("listSessionRows", () => {
  it("reaches every session, past the 200 Claude's session_list stops at, each with its summary state", async () => {
    const store = freshStore();
    seedSessions(store, 1_200);
    // The oldest session is listed last, so its state is read in the last chunk of ids.
    writeTx(store, () => enqueue(store.db, "summarize_session", { sessionId: "s0" }));
    const rows = await call<SessionView[]>(store, "listSessionRows");
    expect(rows).toHaveLength(1_200);
    expect(rows[0]?.title).toBe("Session 1199");
    expect(rows.at(-1)).toMatchObject({ id: "s0", summaryState: "queued" });
    expect(rows.slice(0, -1).every((r) => r.summaryState === "not_summarized")).toBe(true);
    // Claude's own listing keeps its cap.
    await expect(call(store, "listSessions", { limit: 201 })).rejects.toThrow();
  });

  it("takes the timeline's filters", async () => {
    const store = freshStore();
    seedSessions(store, 3);
    seedSessions(store, 2, true);
    expect(
      await call<SessionView[]>(store, "listSessionRows", { include_archived: true }),
    ).toHaveLength(5);
    const since = new Date(Date.UTC(2026, 0, 1) + 60_000).toISOString();
    expect(
      (await call<SessionView[]>(store, "listSessionRows", { since })).map((s) => s.title),
    ).toEqual(["Session 2", "Session 1"]);
  });
});
