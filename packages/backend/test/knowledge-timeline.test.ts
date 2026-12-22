import { describe, expect, it } from "vitest";
import { writeTx } from "../src/db/open.js";
import { knowledge } from "../src/ops/knowledge.js";
import { linkMemories } from "../src/ops/links.js";
import { forgetMemory, type SaveMemoryInput, saveMemory, updateMemory } from "../src/ops/memory.js";
import { createProject } from "../src/ops/projects.js";
import { freshStore, saved } from "./helpers.js";

function fixture() {
  const store = freshStore();
  const project = createProject(store, "user", { name: "Dispatch" }).id;
  let day = 0;
  /** Saved one day after the memory before it. */
  const save = async (title: string, body: string, extra: Partial<SaveMemoryInput> = {}) => {
    const { id } = saved(
      await saveMemory(
        store,
        "user",
        { project, title, body, kind: "fact", force: true, ...extra },
        { vectorCheck: false },
      ),
    );
    const at = date(++day);
    writeTx(store, () => {
      store.db.prepare("update memory set created_at=?,updated_at=? where id=?").run(at, at, id);
      store.db.prepare("update memory_version set created_at=? where memory_id=?").run(at, id);
    });
    return id;
  };
  const read = () => knowledge(store, "user", { project });
  return { store, project, save, read };
}
const date = (n: number) => `2026-01-${String(n).padStart(2, "0")}T00:00:00.000Z`;

describe("how a section got here", () => {
  it("puts a replaced approach before what replaced it", async () => {
    const { store, save, read } = fixture();
    const old = await save("Queue", "Redis holds the queue.");
    const next = await save("Queue engine", "SQLite holds the queue.");
    linkMemories(store, "user", { from: next, to: old, kind: "supersedes" });
    expect(read().timeline).toEqual({
      total: 2,
      items: [
        {
          id: old,
          title: "Queue",
          version: 1,
          text: "Redis holds the queue.",
          at: date(1),
          replaced: true,
        },
        {
          id: next,
          title: "Queue engine",
          version: 1,
          text: "SQLite holds the queue.",
          at: date(2),
          replaced: false,
        },
      ],
    });
  });

  it("shows the earlier wording of an answer that changed", async () => {
    const { store, save, read } = fixture();
    const id = await save("Engine", "SQLite stores jobs.");
    updateMemory(store, "user", {
      id,
      body: "PostgreSQL stores jobs.",
      change: "evolution",
      reason: "Concurrent writers",
    });
    updateMemory(store, "user", { id, body: "PostgreSQL stores all jobs." });
    expect(read().timeline.items.map((e) => [e.version, e.text, e.replaced])).toEqual([
      [1, "SQLite stores jobs.", true],
      [3, "PostgreSQL stores all jobs.", false],
    ]);
  });

  it("includes events and changes, not ordinary facts", async () => {
    const { save, read } = fixture();
    await save("Port", "The host listens on 4100.");
    const event = await save("Launch", "The beta opened.", { kind: "event" });
    const moved = await save("Paths", "Files live in data. They were previously in cache.");
    expect(read().timeline.items.map((e) => [e.id, e.text])).toEqual([
      [event, "The beta opened."],
      [moved, "They were previously in cache."],
    ]);
  });

  it.each([
    ["the day it was saved, in a session that ran for days", 20, 25, 23, 23],
    ["the day the session ended, when it was imported later", 2, 3, 23, 3],
    ["the day it was saved, in a session still open", 20, null, 23, 23],
  ])("uses %s", async (_, started, ended, savedOn, shown) => {
    const { store, project, save, read } = fixture();
    const id = await save("Launch", "The beta opened.", { kind: "event" });
    writeTx(store, () => {
      store.db
        .prepare(`insert into session (id,client,project_id,title,started_at,ended_at,created_at,updated_at)
          values ('s1','codex',?,'Launch day',?,?,?,?)`)
        .run(project, date(started), ended && date(ended), date(started), date(started));
      store.db
        .prepare("update memory set session_id='s1',created_at=? where id=?")
        .run(date(savedOn), id);
    });
    expect(read().timeline.items[0]?.at).toBe(date(shown));
  });

  it("never shows a disputed or archived memory", async () => {
    const { store, save, read } = fixture();
    const a = await save("Launch", "The beta opened on Monday.", { kind: "event" });
    const b = await save("Launch day", "The beta opened on Friday.", { kind: "event" });
    const gone = await save("Party", "The team celebrated.", { kind: "event" });
    forgetMemory(store, "user", { id: gone });
    linkMemories(store, "user", { from: a, to: b, kind: "conflicts_with" });
    expect(read().timeline).toEqual({ items: [], total: 0 });
  });

  it("shows the part that changed in a long memory", async () => {
    const { store, save, read } = fixture();
    const same = "Workers claim one job at a time and report back. ".repeat(8);
    const id = await save("Engine", `${same}SQLite stores jobs.`);
    updateMemory(store, "user", {
      id,
      body: `${same}PostgreSQL stores jobs.`,
      change: "evolution",
      reason: "Concurrent writers",
    });
    const [then, now] = read().timeline.items.map((e) => e.text);
    expect(then).toContain("SQLite stores jobs.");
    expect(now).toContain("PostgreSQL stores jobs.");
  });

  it("never dates a change before the wording it replaced", async () => {
    const { store, project, save, read } = fixture();
    const id = await save("Engine", "SQLite stores jobs.");
    updateMemory(store, "user", {
      id,
      body: "PostgreSQL stores jobs.",
      change: "evolution",
      reason: "Concurrent writers",
    });
    writeTx(store, () => {
      store.db
        .prepare(`insert into session (id,client,project_id,title,started_at,ended_at,created_at,updated_at)
          values ('s1','codex',?,'Imported',?,?,?,?)`)
        .run(project, ...Array(4).fill("2025-06-01T00:00:00.000Z"));
      store.db
        .prepare("update memory_version set session_id='s1' where memory_id=? and version=2")
        .run(id);
    });
    expect(read().timeline.items.map((e) => [e.text, e.at])).toEqual([
      ["SQLite stores jobs.", date(1)],
      ["PostgreSQL stores jobs.", date(1)],
    ]);
  });

  it("gives the earlier entries when asked", async () => {
    const { store, project, save } = fixture();
    for (let i = 1; i <= 20; i++) await save(`Event ${i}`, `Release ${i}.`, { kind: "event" });
    const { items } = knowledge(store, "user", { project, timelineLimit: 200 }).timeline;
    expect(items.map((e) => e.title)).toEqual(
      Array.from({ length: 20 }, (_, i) => `Event ${i + 1}`),
    );
  });

  it("keeps the newest twelve, oldest first", async () => {
    const { save, read } = fixture();
    for (let i = 1; i <= 20; i++) await save(`Event ${i}`, `Release ${i}.`, { kind: "event" });
    const { items, total } = read().timeline;
    expect(total).toBe(20);
    expect(items.map((e) => e.title)).toEqual(
      Array.from({ length: 12 }, (_, i) => `Event ${i + 9}`),
    );
  });

  it("dates the section by its newest current memory", async () => {
    const { store, save, read } = fixture();
    expect(read().lastChanged).toBeNull();
    const old = await save("Queue", "Redis holds the queue.");
    const next = await save("Engine", "SQLite holds the queue.");
    expect(read().lastChanged).toBe(date(2));
    linkMemories(store, "user", { from: old, to: next, kind: "supersedes" });
    expect(read().lastChanged).toBe(date(1));
    updateMemory(store, "user", { id: old, pinned: true });
    expect(read().lastChanged).toBe(date(1));
  });

  it("lists archived memories after the rest", async () => {
    const { store, project, save } = fixture();
    const kept = await save("Queue", "Redis holds the queue.");
    for (let i = 0; i < 3; i++)
      forgetMemory(store, "user", { id: await save(`Old ${i}`, `Note ${i}.`) });
    const { items } = knowledge(store, "user", { project, limit: 1 }).records;
    expect(items.map((m) => m.id)).toEqual([kept]);
  });
});
