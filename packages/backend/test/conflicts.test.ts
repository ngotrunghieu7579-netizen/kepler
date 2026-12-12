// Conflicting memories (a symmetric `conflicts_with` link): search shows both sides, the briefing
// lists unresolved pairs, and a conflict ends when one side replaces the other or either goes.
import { afterEach, describe, expect, it } from "vitest";
import { buildBriefing } from "../src/briefing/briefing.js";
import { embedHandlers } from "../src/embed/handlers.js";
import { setEmbedderForTests } from "../src/embed/model.js";
import { drain } from "../src/jobs/worker.js";
import { linkMemories, listLinks, mergeMemories, unlinkMemories } from "../src/ops/links.js";
import { forgetMemory, restoreMemory, saveMemory } from "../src/ops/memory.js";
import { archiveProject, createProject, restoreProject } from "../src/ops/projects.js";
import { searchMemory } from "../src/ops/search.js";
import { conceptEmbedder, freshStore, saved } from "./helpers.js";

type S = ReturnType<typeof freshStore>;
const mem = async (s: S, title: string, body: string, extra = {}) =>
  saved(await saveMemory(s, "user", { title, body, ...extra }));
const conflict = (s: S, from: string, to: string) =>
  linkMemories(s, "claude-code", { from, to, kind: "conflicts_with" });
const supersede = (s: S, from: string, to: string) =>
  linkMemories(s, "claude-code", { from, to, kind: "supersedes" });
const search = (s: S, query: string, extra = {}) => searchMemory(s, "user", { query, ...extra });
const conflictRows = (s: S) =>
  s.db.prepare("select from_id, to_id from link where kind = 'conflicts_with'").all();

describe("the link is symmetric", () => {
  it("stores one row whichever end it is made from, and a repeat changes nothing", async () => {
    const s = freshStore();
    const a = await mem(s, "DB: Postgres", "Uses Postgres");
    const b = await mem(s, "DB: SQLite", "Uses SQLite");
    conflict(s, a.id, b.id);
    conflict(s, b.id, a.id);
    conflict(s, a.id, b.id);
    expect(conflictRows(s)).toHaveLength(1);
    s.close();
  });

  it("shows as an outgoing link from both ends", async () => {
    const s = freshStore();
    const a = await mem(s, "DB: Postgres", "Uses Postgres");
    const b = await mem(s, "DB: SQLite", "Uses SQLite");
    conflict(s, b.id, a.id);
    const fromA = listLinks(s.db, a.id);
    const fromB = listLinks(s.db, b.id);
    expect(fromA).toEqual([
      { direction: "out", kind: "conflicts_with", id: b.id, type: "memory", title: b.title },
    ]);
    expect(fromB).toEqual([
      { direction: "out", kind: "conflicts_with", id: a.id, type: "memory", title: a.title },
    ]);
    s.close();
  });

  it("is removed from either end, with or without a kind", async () => {
    const s = freshStore();
    const a = await mem(s, "One", "one");
    const b = await mem(s, "Two", "two");
    const [lo, hi] = a.id < b.id ? [a.id, b.id] : [b.id, a.id];
    conflict(s, lo, hi);
    unlinkMemories(s, "user", { from: hi, to: lo, kind: "conflicts_with" });
    expect(conflictRows(s)).toHaveLength(0);
    conflict(s, lo, hi);
    unlinkMemories(s, "user", { from: hi, to: lo });
    expect(conflictRows(s)).toHaveLength(0);
    expect(() => unlinkMemories(s, "user", { from: hi, to: lo })).toThrow(/No link/);
    s.close();
  });

  it("only joins two memories", async () => {
    const s = freshStore();
    const a = await mem(s, "One", "one");
    expect(() => conflict(s, a.id, "nope")).toThrow(/Nothing to link to/);
    expect(() => conflict(s, a.id, a.id)).toThrow(/itself/);
    s.close();
  });

  it("can be made when saving, with links", async () => {
    const s = freshStore();
    const a = await mem(s, "DB: Postgres", "Uses Postgres database");
    const b = await mem(s, "DB: SQLite", "Uses SQLite database", {
      links: [{ to: a.id, kind: "conflicts_with" }],
    });
    expect((await search(s, "SQLite"))[0]?.conflictsWith?.map((c) => c.id)).toEqual([a.id]);
    expect(b.id).not.toBe(a.id);
    s.close();
  });
});

describe("search shows both sides of a conflict", () => {
  it("marks each hit with the other memory, title and first line", async () => {
    const s = freshStore();
    const a = await mem(s, "DB: Postgres", "The project uses Postgres database\nmore");
    const b = await mem(s, "DB: SQLite", "The project uses SQLite database");
    conflict(s, a.id, b.id);
    const hits = await search(s, "database");
    expect(hits).toHaveLength(2);
    expect(hits.find((h) => h.id === a.id)?.conflictsWith).toEqual([
      { id: b.id, title: "DB: SQLite", snippet: "The project uses SQLite database" },
    ]);
    expect(hits.find((h) => h.id === b.id)?.conflictsWith).toEqual([
      { id: a.id, title: "DB: Postgres", snippet: "The project uses Postgres database" },
    ]);
    s.close();
  });

  it("names the other side even when only one side matched the query", async () => {
    const s = freshStore();
    const a = await mem(s, "DB: Postgres", "Uses Postgres");
    const b = await mem(s, "DB: SQLite", "Uses SQLite");
    conflict(s, a.id, b.id);
    const hits = await search(s, "Postgres");
    expect(hits.map((h) => h.id)).toEqual([a.id]);
    expect(hits[0]?.conflictsWith?.map((c) => c.id)).toEqual([b.id]);
    s.close();
  });

  it("works for the CJK fallback", async () => {
    const s = freshStore();
    const a = await mem(s, "旅行", "東京で寿司を食べた");
    const b = await mem(s, "旅行2", "大阪で寿司を食べた");
    conflict(s, a.id, b.id);
    const hits = await search(s, "寿司");
    expect(hits).toHaveLength(2);
    expect(hits.every((h) => h.conflictsWith?.length === 1)).toBe(true);
    s.close();
  });

  it("leaves hits without a conflict unmarked", async () => {
    const s = freshStore();
    await mem(s, "Coffee", "coffee");
    const [hit] = await search(s, "coffee");
    expect(hit && "conflictsWith" in hit).toBe(false);
    s.close();
  });
});

describe("meaning search shows conflicts", () => {
  afterEach(() => setEmbedderForTests(null));

  it("a meaning-only match carries its conflict", async () => {
    setEmbedderForTests(conceptEmbedder);
    const s = freshStore();
    const a = await mem(s, "Morning espresso", "A double shot before work");
    const b = await mem(s, "Morning tea", "Switched to green tea");
    await drain({ store: s, handlers: embedHandlers });
    conflict(s, a.id, b.id);
    const hits = await search(s, "caffeine");
    expect(hits.map((h) => h.id)).toEqual([a.id]);
    expect(hits[0]?.conflictsWith?.map((c) => c.id)).toEqual([b.id]);
    s.close();
  });
});

describe("when a conflict is over", () => {
  it("a supersedes link, whichever memory wins, clears it; removing that link brings it back", async () => {
    const s = freshStore();
    const a = await mem(s, "DB: Postgres", "Uses Postgres database");
    const b = await mem(s, "DB: SQLite", "Uses SQLite database");
    conflict(s, a.id, b.id);
    for (const [winner, loser] of [
      [b, a],
      [a, b],
    ] as const) {
      supersede(s, winner.id, loser.id);
      const hits = await search(s, "database");
      expect(hits.map((h) => h.id)).toEqual([winner.id]);
      expect(hits[0]?.conflictsWith).toBeUndefined();

      unlinkMemories(s, "user", { from: winner.id, to: loser.id, kind: "supersedes" });
      const back = await search(s, "database");
      expect(back).toHaveLength(2);
      expect(back.every((h) => h.conflictsWith?.length === 1)).toBe(true);
    }
    s.close();
  });

  it("a pinned replaced memory does not keep a resolved conflict alive", async () => {
    const s = freshStore();
    const a = await mem(s, "Editor: Vim", "Uses vim editor", { pinned: true });
    const b = await mem(s, "Editor: Helix", "Uses helix editor");
    conflict(s, a.id, b.id);
    supersede(s, b.id, a.id);
    const hits = await search(s, "editor");
    expect(hits.map((h) => h.id).sort()).toEqual([a.id, b.id].sort());
    expect(hits.every((h) => h.conflictsWith === undefined)).toBe(true);
    s.close();
  });

  it("archiving either memory or its project ends it; restoring brings it back", async () => {
    const s = freshStore();
    createProject(s, "user", { name: "Atlas" });
    const a = await mem(s, "DB: Postgres", "Uses Postgres database");
    const b = await mem(s, "DB: SQLite", "Uses SQLite database", { project: "Atlas" });
    conflict(s, a.id, b.id);
    const marked = async () => (await search(s, "Postgres"))[0]?.conflictsWith;

    expect(await marked()).toHaveLength(1);
    forgetMemory(s, "user", { id: b.id });
    expect(await marked()).toBeUndefined();
    restoreMemory(s, "user", { id: b.id });
    expect(await marked()).toHaveLength(1);

    archiveProject(s, "user", { project: "Atlas" });
    expect(await marked()).toBeUndefined();
    restoreProject(s, "user", { project: "Atlas" });
    expect(await marked()).toHaveLength(1);

    unlinkMemories(s, "user", { from: b.id, to: a.id, kind: "conflicts_with" });
    expect(await marked()).toBeUndefined();
    s.close();
  });
});

describe("the briefing lists unresolved conflicts", () => {
  it("names both sides and tells Claude to ask, then drops the block when resolved", async () => {
    const s = freshStore();
    const project = createProject(s, "user", { name: "Atlas" });
    const a = await mem(s, "DB: Postgres", "Postgres for JSON.", { project: "Atlas" });
    const b = await mem(s, "DB: SQLite", "SQLite, local only.", { project: "Atlas" });
    conflict(s, a.id, b.id);

    const text = buildBriefing(s, { projectId: project.id });
    expect(text).toContain("These memories disagree");
    expect(text).toContain("ask the user");
    expect(text).toContain(`DB: Postgres (id ${a.id}): Postgres for JSON.`);
    expect(text).toContain(`DB: SQLite (id ${b.id}): SQLite, local only.`);

    supersede(s, b.id, a.id);
    expect(buildBriefing(s, { projectId: project.id })).not.toContain("These memories disagree");
    s.close();
  });

  it("shows a general conflict with no project, and a project's only in that project", async () => {
    const s = freshStore();
    const atlas = createProject(s, "user", { name: "Atlas" });
    createProject(s, "user", { name: "Borealis" });
    const g1 = await mem(s, "Editor: Vim", "Uses vim");
    const g2 = await mem(s, "Editor: Helix", "Uses helix");
    const p1 = await mem(s, "Port 3000", "Dev on 3000", { project: "Atlas" });
    const p2 = await mem(s, "Port 4000", "Dev on 4000", { project: "Atlas" });
    conflict(s, g1.id, g2.id);
    conflict(s, p1.id, p2.id);

    const none = buildBriefing(s, {});
    expect(none).toContain("Editor: Vim");
    expect(none).not.toContain("Port 3000");

    const other = buildBriefing(s, { projectId: createProject(s, "user", { name: "C" }).id });
    expect(other).toContain("Editor: Vim");
    expect(other).not.toContain("Port 3000");

    const inAtlas = buildBriefing(s, { projectId: atlas.id });
    expect(inAtlas).toContain("Port 3000");
    expect(inAtlas).toContain("Editor: Vim");
    s.close();
  });

  it("lists three pairs and says more exist when there are more", async () => {
    const s = freshStore();
    for (let i = 0; i < 4; i++) {
      const a = await mem(s, `Setting ${i} on`, `setting ${i} is on`);
      const b = await mem(s, `Setting ${i} off`, `setting ${i} is off`);
      conflict(s, a.id, b.id);
    }
    const text = buildBriefing(s, {});
    expect(text.match(/disagrees with/g)).toHaveLength(3);
    expect(text).toContain("more memories disagree");
    s.close();
  });

  it("says nothing when there are no conflicts", async () => {
    const s = freshStore();
    await mem(s, "A fact", "a fact");
    expect(buildBriefing(s, {})).not.toContain("disagree");
    s.close();
  });
});

describe("merge", () => {
  it("drops a conflict between the two merged memories and moves one with a third", async () => {
    const s = freshStore();
    const keep = await mem(s, "Port A", "dev port a");
    const other = await mem(s, "Port B", "dev port b");
    const third = await mem(s, "Port C", "dev port c");
    conflict(s, keep.id, other.id);
    conflict(s, third.id, other.id);

    mergeMemories(s, "user", { keep: keep.id, other: other.id });
    expect(conflictRows(s)).toHaveLength(1);
    const hits = await search(s, "dev");
    const kept = hits.find((h) => h.id === keep.id);
    expect(kept?.conflictsWith?.map((c) => c.id)).toEqual([third.id]);
    expect(hits.find((h) => h.id === third.id)?.conflictsWith?.map((c) => c.id)).toEqual([keep.id]);
    // Still one row per pair, in the canonical order.
    const [row] = conflictRows(s) as { from_id: string; to_id: string }[];
    expect((row?.from_id ?? "") < (row?.to_id ?? "")).toBe(true);
    s.close();
  });
});
