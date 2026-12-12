// Superseded memories (a `supersedes` link from a live memory) drop out of search and the
// briefing, stay reachable with include_superseded, and come back when the replacer goes.
import { afterEach, describe, expect, it } from "vitest";
import { buildBriefing } from "../src/briefing/briefing.js";
import { buildSinceNote } from "../src/briefing/since.js";
import { embedHandlers } from "../src/embed/handlers.js";
import { setEmbedderForTests } from "../src/embed/model.js";
import { drain } from "../src/jobs/worker.js";
import { linkMemories, mergeMemories, unlinkMemories } from "../src/ops/links.js";
import { forgetMemory, restoreMemory, saveMemory } from "../src/ops/memory.js";
import { archiveProject, createProject, restoreProject } from "../src/ops/projects.js";
import { searchMemory } from "../src/ops/search.js";
import { conceptEmbedder, freshStore, saved } from "./helpers.js";

type S = ReturnType<typeof freshStore>;
const mem = async (s: S, title: string, body: string, extra = {}) =>
  saved(await saveMemory(s, "user", { title, body, ...extra }));
const supersede = (s: S, from: string, to: string) =>
  linkMemories(s, "claude-code", { from, to, kind: "supersedes" });
const ids = async (s: S, query: string, extra = {}) =>
  (await searchMemory(s, "user", { query, ...extra })).map((h) => h.id);

describe("search hides superseded memories", () => {
  it("leaves the replaced memory out; include_superseded brings it back with replacedBy", async () => {
    const s = freshStore();
    const old = await mem(s, "Database: Postgres", "The project uses Postgres database");
    const next = await mem(s, "Database: SQLite", "The project moved to SQLite database");
    expect(await ids(s, "database")).toHaveLength(2);

    supersede(s, next.id, old.id);
    expect(await ids(s, "database")).toEqual([next.id]);
    expect(await ids(s, "Postgres")).toEqual([]);

    const all = await searchMemory(s, "user", { query: "database", include_superseded: true });
    expect(all.map((h) => h.id).sort()).toEqual([next.id, old.id].sort());
    expect(all.find((h) => h.id === old.id)?.replacedBy).toEqual({
      id: next.id,
      title: "Database: SQLite",
    });
    expect(all.find((h) => h.id === next.id)?.replacedBy).toBeUndefined();
    s.close();
  });

  it("the old memory comes back when the replacer is archived, its link removed, or its project archived", async () => {
    const s = freshStore();
    createProject(s, "user", { name: "Atlas" });
    const old = await mem(s, "Database: Postgres", "Postgres database");
    const next = await mem(s, "Database: SQLite", "SQLite database", { project: "Atlas" });
    supersede(s, next.id, old.id);
    expect(await ids(s, "Postgres")).toEqual([]);

    forgetMemory(s, "user", { id: next.id });
    expect(await ids(s, "Postgres")).toEqual([old.id]);
    restoreMemory(s, "user", { id: next.id });
    expect(await ids(s, "Postgres")).toEqual([]);

    archiveProject(s, "user", { project: "Atlas" });
    expect(await ids(s, "Postgres")).toEqual([old.id]);
    restoreProject(s, "user", { project: "Atlas" });
    expect(await ids(s, "Postgres")).toEqual([]);

    unlinkMemories(s, "user", { from: next.id, to: old.id, kind: "supersedes" });
    expect(await ids(s, "Postgres")).toEqual([old.id]);
    s.close();
  });

  it("a chain A ← B ← C shows only C; archiving C brings B back, A stays replaced by B", async () => {
    const s = freshStore();
    const a = await mem(s, "Store v1", "Datastore is MySQL");
    const b = await mem(s, "Store v2", "Datastore is Postgres");
    const c = await mem(s, "Store v3", "Datastore is SQLite");
    supersede(s, b.id, a.id);
    supersede(s, c.id, b.id);
    expect(await ids(s, "datastore")).toEqual([c.id]);

    forgetMemory(s, "user", { id: c.id });
    expect(await ids(s, "datastore")).toEqual([b.id]);
    s.close();
  });

  it("related and derived_from links hide nothing", async () => {
    const s = freshStore();
    const a = await mem(s, "Coffee one", "coffee");
    const b = await mem(s, "Coffee two", "coffee");
    linkMemories(s, "user", { from: b.id, to: a.id, kind: "related" });
    linkMemories(s, "user", { from: a.id, to: b.id, kind: "derived_from" });
    expect(await ids(s, "coffee")).toHaveLength(2);
    s.close();
  });

  it("a pinned memory stays in search, marked replacedBy", async () => {
    const s = freshStore();
    const old = await mem(s, "Editor: Vim", "Uses vim editor", { pinned: true });
    const next = await mem(s, "Editor: Helix", "Moved to helix editor");
    supersede(s, next.id, old.id);
    const hits = await searchMemory(s, "user", { query: "editor" });
    expect(hits.map((h) => h.id).sort()).toEqual([next.id, old.id].sort());
    expect(hits.find((h) => h.id === old.id)?.replacedBy?.id).toBe(next.id);
    s.close();
  });

  it("the CJK fallback hides superseded memories too", async () => {
    const s = freshStore();
    const old = await mem(s, "旅行", "東京で寿司を食べた");
    const next = await mem(s, "旅行2", "大阪で寿司を食べた");
    supersede(s, next.id, old.id);
    expect(await ids(s, "寿司")).toEqual([next.id]);
    s.close();
  });

  it("a merged duplicate stays out (archived), and a chain through it moves to the kept memory", async () => {
    const s = freshStore();
    const a = await mem(s, "Runtime: Node 22", "runtime node 22");
    const b = await mem(s, "Runtime: Node 24", "runtime node 24");
    const dup = await mem(s, "Runtime: Node 24 again", "runtime node 24 too");
    supersede(s, b.id, a.id);
    mergeMemories(s, "user", { keep: dup.id, other: b.id });
    // b is archived; its supersedes link to a now starts from dup, so a stays hidden.
    expect(await ids(s, "runtime")).toEqual([dup.id]);
    s.close();
  });
});

describe("meaning search hides superseded memories", () => {
  afterEach(() => setEmbedderForTests(null));

  it("a meaning-only match that was replaced is left out", async () => {
    setEmbedderForTests(conceptEmbedder);
    const s = freshStore();
    const old = await mem(s, "Morning espresso", "A double shot before work");
    const next = await mem(s, "Morning tea", "Switched to green tea");
    await drain({ store: s, handlers: embedHandlers });
    expect(await ids(s, "caffeine")).toEqual([old.id]);
    supersede(s, next.id, old.id);
    expect(await ids(s, "caffeine")).toEqual([]);
    expect(await ids(s, "caffeine", { include_superseded: true })).toEqual([old.id]);
    s.close();
  });
});

describe("briefing and since-note leave superseded memories out", () => {
  it("drops a replaced decision, keeps a replaced pin with its replacement named", async () => {
    const s = freshStore();
    const project = createProject(s, "user", { name: "Atlas" });
    const oldDecision = await mem(s, "Use Postgres", "Postgres for JSON.", {
      kind: "decision",
      project: "Atlas",
    });
    const newDecision = await mem(s, "Use SQLite", "SQLite, local only.", {
      kind: "decision",
      project: "Atlas",
    });
    const oldPin = await mem(s, "Name: Sam", "Call me Sam.", { pinned: true });
    const newPin = await mem(s, "Name: Sammy", "Call me Sammy.");
    supersede(s, newDecision.id, oldDecision.id);
    supersede(s, newPin.id, oldPin.id);

    const text = buildBriefing(s, { projectId: project.id });
    expect(text).toContain("Use SQLite");
    expect(text).not.toContain("Use Postgres");
    expect(text).toContain(
      `- Name: Sam (id ${oldPin.id}, replaced by Name: Sammy id ${newPin.id}): Call me Sam.`,
    );

    forgetMemory(s, "user", { id: newDecision.id });
    const after = buildBriefing(s, { projectId: project.id });
    expect(after).toContain("Use Postgres");
    s.close();
  });

  it("the since-note leaves out a memory replaced in the meantime", async () => {
    const s = freshStore();
    const since = new Date(Date.now() - 60_000).toISOString();
    const old = await mem(s, "Port 3000", "Dev server on 3000");
    const next = await mem(s, "Port 4000", "Dev server on 4000");
    supersede(s, next.id, old.id);
    const note = buildSinceNote(s, { projectId: null, since });
    expect(note).toContain("Port 4000");
    expect(note).not.toContain("Port 3000");
    s.close();
  });
});
