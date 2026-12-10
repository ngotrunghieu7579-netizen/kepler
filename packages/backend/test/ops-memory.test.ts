import { afterEach, describe, expect, it } from "vitest";
import { NewerSchemaError, openStore, type Store } from "../src/db/open.js";
import { embedHandlers } from "../src/embed/handlers.js";
import { setEmbedderForTests } from "../src/embed/model.js";
import { KeplerError } from "../src/errors.js";
import { drain } from "../src/jobs/worker.js";
import {
  forgetMemory,
  getMemoryDetail,
  listMemories,
  memoryHistory,
  restoreMemory,
  restoreMemoryVersion,
  saveMemory,
  updateMemory,
} from "../src/ops/memory.js";
import { createProject } from "../src/ops/projects.js";
import type { Memory } from "../src/types.js";
import { conceptEmbedder, freshDataDir, saved } from "./helpers.js";

function store(): Store {
  return openStore({ dataDir: freshDataDir() });
}

describe("saveMemory", () => {
  it("saves a memory with the caller as its source and defaults for the rest", async () => {
    const s = store();
    const r = await saveMemory(s, "claude-code", {
      title: "Prefers pnpm",
      body: "Uses pnpm, not npm.",
    });
    expect(r.status).toBe("saved");
    const m = saved(r);
    expect(m).toMatchObject({
      title: "Prefers pnpm",
      body: "Uses pnpm, not npm.",
      kind: "note",
      scope: "general",
      projectId: null,
      source: "claude-code",
      pinned: false,
      archived: false,
    });
    expect(m.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(m.createdAt).toBe(m.updatedAt);
    s.close();
  });

  it("records version 1 in history, changed by the caller", async () => {
    const s = store();
    const m = saved(
      await saveMemory(s, "claude-desktop", {
        title: "T",
        body: "B",
        kind: "decision",
        reason: "decided in chat",
      }),
    );
    const v = s.db
      .prepare(
        "select version, title, kind, changed_by, reason from memory_version where memory_id = ?",
      )
      .all(m.id);
    expect(v).toEqual([
      {
        version: 1,
        title: "T",
        kind: "decision",
        changed_by: "claude-desktop",
        reason: "decided in chat",
      },
    ]);
    s.close();
  });

  it("rejects an empty title and an unknown kind", async () => {
    const s = store();
    await expect(saveMemory(s, "user", { title: "  ", body: "B" })).rejects.toThrow();
    await expect(
      saveMemory(s, "user", { title: "T", body: "B", kind: "gossip" as never }),
    ).rejects.toThrow();
    expect(listMemories(s, "user", {})).toEqual([]);
    s.close();
  });

  it("refuses to write to a database newer than the code", async () => {
    const s = store();
    const readOnly: Store = { ...s, readOnly: true };
    await expect(saveMemory(readOnly, "user", { title: "T", body: "B" })).rejects.toThrow(
      NewerSchemaError,
    );
    s.close();
  });
});

async function save(s: Store, title: string, extra: Record<string, unknown> = {}): Promise<Memory> {
  return saved(await saveMemory(s, "user", { title, body: `${title} body`, ...extra }));
}

function jobs(s: Store): { kind: string; payload: string }[] {
  return s.db.prepare("select kind, payload from job order by id").all() as never;
}

describe("memory projects, history and duplicates", () => {
  it("saves into a project with scope project", async () => {
    const s = store();
    const p = createProject(s, "user", { name: "App" });
    const m = await save(s, "T", { project: "app" });
    expect(m).toMatchObject({ scope: "project", projectId: p.id });
    s.close();
  });

  it("'Prefers  PNPM!' is a duplicate of 'prefers pnpm'; force saves it", async () => {
    const s = store();
    const a = await save(s, "prefers pnpm");
    const r = await saveMemory(s, "user", { title: "Prefers  PNPM!", body: "x" });
    expect(r).toMatchObject({ status: "duplicate", existing: { id: a.id } });
    expect((r as { hint: string }).hint).toBe(
      "A memory with this title already exists. Use memory_update to change it, or save again with force: true if it is different.",
    );
    expect(
      (await saveMemory(s, "user", { title: "Prefers  PNPM!", body: "x", force: true })).status,
    ).toBe("saved");
    s.close();
  });

  it("duplicates are checked per project and ignore archived memories", async () => {
    const s = store();
    createProject(s, "user", { name: "App" });
    const a = await save(s, "same");
    expect((await save(s, "same", { project: "app" })).title).toBe("same");
    forgetMemory(s, "user", { id: a.id });
    expect((await saveMemory(s, "user", { title: "same", body: "x" })).status).toBe("saved");
    s.close();
  });

  it("update writes version 2 with the reason and caller", async () => {
    const s = store();
    const m = await save(s, "T");
    const u = updateMemory(s, "claude-code", { id: m.id, body: "new", reason: "fixed" });
    expect(u.body).toBe("new");
    expect(
      memoryHistory(s, "user", { id: m.id }).map((v) => [v.version, v.changedBy, v.reason]),
    ).toEqual([
      [1, "user", null],
      [2, "claude-code", "fixed"],
    ]);
    s.close();
  });

  it("an update that changes nothing writes no version", async () => {
    const s = store();
    const m = await save(s, "T");
    const u = updateMemory(s, "user", { id: m.id, title: "T", pinned: false });
    expect(u).toEqual(m);
    expect(memoryHistory(s, "user", { id: m.id })).toHaveLength(1);
    s.close();
  });

  it("project: null moves it to general", async () => {
    const s = store();
    createProject(s, "user", { name: "App" });
    const m = await save(s, "T", { project: "app" });
    const u = updateMemory(s, "user", { id: m.id, project: null });
    expect(u).toMatchObject({ scope: "general", projectId: null });
    expect(memoryHistory(s, "user", { id: m.id })).toHaveLength(2);
    s.close();
  });

  it("forget then restore: versions 2 and 3, archived true then false", async () => {
    const s = store();
    const m = await save(s, "T");
    expect(forgetMemory(s, "user", { id: m.id }).archived).toBe(true);
    expect(restoreMemory(s, "user", { id: m.id }).archived).toBe(false);
    expect(memoryHistory(s, "user", { id: m.id }).map((v) => [v.version, v.archived])).toEqual([
      [1, false],
      [2, true],
      [3, false],
    ]);
    s.close();
  });

  it("forget on an archived memory and restore on an active one change nothing", async () => {
    const s = store();
    const m = await save(s, "T");
    expect(restoreMemory(s, "user", { id: m.id })).toEqual(m);
    forgetMemory(s, "user", { id: m.id });
    forgetMemory(s, "user", { id: m.id });
    expect(memoryHistory(s, "user", { id: m.id })).toHaveLength(2);
    s.close();
  });

  it("restore_version 1 after two edits: version 4 equals version 1's text", async () => {
    const s = store();
    const m = await save(s, "T");
    updateMemory(s, "user", { id: m.id, body: "two" });
    updateMemory(s, "user", { id: m.id, body: "three" });
    const r = restoreMemoryVersion(s, "user", { id: m.id, version: 1 });
    expect(r.body).toBe("T body");
    const h = memoryHistory(s, "user", { id: m.id });
    expect(h).toHaveLength(4);
    expect(h[3]).toMatchObject({
      version: 4,
      title: "T",
      body: "T body",
      reason: "restored version 1",
    });
    expect(() => restoreMemoryVersion(s, "user", { id: m.id, version: 9 })).toThrow(KeplerError);
    s.close();
  });

  it("queues one embed_memory job per save and per text edit, none for a pin-only edit", async () => {
    const s = store();
    const m = await save(s, "T");
    expect(jobs(s)).toEqual([
      { kind: "embed_memory", payload: JSON.stringify({ memoryId: m.id }) },
    ]);
    s.db.exec("update job set status = 'done'"); // so a wrongly queued job could not be deduped away
    updateMemory(s, "user", { id: m.id, pinned: true });
    expect(jobs(s)).toHaveLength(1);
    updateMemory(s, "user", { id: m.id, body: "changed" });
    expect(jobs(s)).toHaveLength(2);
    updateMemory(s, "user", { id: m.id, title: "T2" });
    expect(jobs(s)).toHaveLength(2); // the queued job for this memory is not repeated
    s.close();
  });

  it("getMemoryDetail gives project and session, and not_found for an unknown id", async () => {
    const s = store();
    const p = createProject(s, "user", { name: "App" });
    const m = await save(s, "T", { project: "app" });
    expect(getMemoryDetail(s, "user", { id: m.id })).toMatchObject({
      memory: { id: m.id },
      project: { id: p.id, name: "App" },
      session: null,
      links: [],
    });
    expect(() => getMemoryDetail(s, "user", { id: "nope" })).toThrow(KeplerError);
    s.close();
  });
});

describe("listMemories", () => {
  it("lists newest first, limited", async () => {
    const s = store();
    for (const title of ["one", "two", "three"]) await saveMemory(s, "user", { title, body: "x" });
    expect(listMemories(s, "user", { limit: 2 }).map((m) => m.title)).toEqual(["three", "two"]);
    s.close();
  });

  it("filters by a keyword in the title or body, case-insensitively", async () => {
    const s = store();
    await saveMemory(s, "user", { title: "Coffee", body: "Drinks it black" });
    await saveMemory(s, "user", { title: "Tea", body: "Never in the evening" });
    await saveMemory(s, "user", { title: "Water", body: "Lots of COFFEE too" });
    expect(listMemories(s, "user", { query: "coffee" }).map((m) => m.title)).toEqual([
      "Water",
      "Coffee",
    ]);
    s.close();
  });

  it("treats % and _ in the query as plain characters", async () => {
    const s = store();
    await saveMemory(s, "user", { title: "100% sure", body: "x" });
    await saveMemory(s, "user", { title: "1000 sure", body: "x" });
    expect(listMemories(s, "user", { query: "100%" }).map((m) => m.title)).toEqual(["100% sure"]);
    s.close();
  });

  it("leaves archived memories out", async () => {
    const s = store();
    const m = saved(await saveMemory(s, "user", { title: "Old", body: "x" }));
    s.db.prepare("update memory set archived = 1 where id = ?").run(m.id);
    expect(listMemories(s, "user", {})).toEqual([]);
    s.close();
  });
});

describe("meaning-based duplicate check", () => {
  afterEach(() => setEmbedderForTests(null));

  it("a paraphrase above the threshold is a duplicate; force saves it", async () => {
    setEmbedderForTests(conceptEmbedder);
    const s = store();
    createProject(s, "user", { name: "App" });
    const a = await save(s, "Morning espresso", { body: "Double shot" });
    await drain({ store: s, handlers: embedHandlers });
    const r = await saveMemory(s, "user", { title: "Caffeine first thing", body: "Strong coffee" });
    expect(r).toMatchObject({ status: "duplicate", existing: { id: a.id } });
    expect((r as { hint: string }).hint).toContain("nearly the same meaning");
    // Another scope is not a duplicate; an unrelated text is not either.
    expect(
      (await saveMemory(s, "user", { title: "Latte", body: "Oat", project: "App" })).status,
    ).toBe("saved");
    expect((await saveMemory(s, "user", { title: "Uses pnpm", body: "Not npm" })).status).toBe(
      "saved",
    );
    const forced = await saveMemory(s, "user", {
      title: "Caffeine first thing",
      body: "x",
      force: true,
    });
    expect(forced.status).toBe("saved");
    s.close();
  });
});

describe("duplicate check details", () => {
  afterEach(() => setEmbedderForTests(null));

  it("ignores session summaries, in the title check and the vector check", async () => {
    setEmbedderForTests(conceptEmbedder);
    const s = store();
    const sum = await save(s, "Morning espresso");
    s.db.prepare("update memory set kind = 'session_summary' where id = ?").run(sum.id);
    await drain({ store: s, handlers: embedHandlers });
    expect((await saveMemory(s, "user", { title: "Morning espresso", body: "x" })).status).toBe(
      "saved",
    );
    expect((await saveMemory(s, "user", { title: "Caffeine", body: "y" })).status).toBe("saved");
    s.close();
  });

  it("still saves, using the title check only, when embedding throws", async () => {
    setEmbedderForTests(async () => {
      throw new Error("model broke");
    });
    const s = store();
    await save(s, "Same title");
    expect((await saveMemory(s, "user", { title: "same title", body: "x" })).status).toBe(
      "duplicate",
    );
    expect((await saveMemory(s, "user", { title: "Other", body: "y" })).status).toBe("saved");
    s.close();
  });

  it("0.89 similarity is a duplicate and 0.87 is not", async () => {
    const at = (c: number) =>
      Float32Array.from({ length: 384 }, (_, i) =>
        i === 0 ? c : i === 1 ? Math.sqrt(1 - c * c) : 0,
      );
    setEmbedderForTests(async (_d, texts) =>
      texts.map((t) => (/^base/.test(t) ? at(1) : /^hi/.test(t) ? at(0.89) : at(0.87))),
    );
    const s = store();
    await save(s, "base");
    await drain({ store: s, handlers: embedHandlers });
    expect((await saveMemory(s, "user", { title: "hi", body: "x" })).status).toBe("duplicate");
    expect((await saveMemory(s, "user", { title: "lo", body: "x" })).status).toBe("saved");
    s.close();
  });
});
