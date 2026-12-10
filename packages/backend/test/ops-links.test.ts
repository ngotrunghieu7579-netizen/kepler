import { describe, expect, it } from "vitest";
import { KeplerError } from "../src/errors.js";
import { linkMemories, mergeMemories, unlinkMemories } from "../src/ops/links.js";
import { getMemoryDetail, memoryHistory, saveMemory } from "../src/ops/memory.js";
import { freshStore, saved } from "./helpers.js";

async function mem(s: ReturnType<typeof freshStore>, title: string) {
  return saved(await saveMemory(s, "claude-code", { title, body: `${title} body` }));
}

describe("links", () => {
  it("link and unlink", async () => {
    const s = freshStore();
    const a = await mem(s, "A");
    const b = await mem(s, "B");
    const v = linkMemories(s, "claude-code", { from: a.id, to: b.id, kind: "related" });
    expect(v).toEqual({ direction: "out", kind: "related", id: b.id, type: "memory", title: "B" });
    // repeat is a no-op
    linkMemories(s, "claude-code", { from: a.id, to: b.id, kind: "related" });
    expect(s.db.prepare("select count(*) as n from link").get()).toEqual({ n: 1 });
    expect(() => linkMemories(s, "claude-code", { from: a.id, to: a.id, kind: "related" })).toThrow(
      KeplerError,
    );
    expect(() =>
      linkMemories(s, "claude-code", { from: a.id, to: "nope", kind: "related" }),
    ).toThrow(KeplerError);
    expect(unlinkMemories(s, "claude-code", { from: a.id, to: b.id })).toEqual({ removed: 1 });
    expect(() => unlinkMemories(s, "claude-code", { from: a.id, to: b.id })).toThrow(KeplerError);
    s.close();
  });

  it("derived_from to a session id has to_type session", async () => {
    const s = freshStore();
    const a = await mem(s, "A");
    const now = new Date().toISOString();
    s.db
      .prepare(
        "insert into session (id, client, title, started_at, created_at, updated_at) values ('sess1', 'claude-code', 'Planning chat', ?, ?, ?)",
      )
      .run(now, now, now);
    const v = linkMemories(s, "claude-code", { from: a.id, to: "sess1", kind: "derived_from" });
    expect(v).toMatchObject({ type: "session", title: "Planning chat", direction: "out" });
    expect(s.db.prepare("select to_type from link where to_id = 'sess1'").get()).toEqual({
      to_type: "session",
    });
    s.close();
  });

  it("get shows links both ways with titles", async () => {
    const s = freshStore();
    const a = await mem(s, "A");
    const b = await mem(s, "B");
    linkMemories(s, "claude-code", { from: a.id, to: b.id, kind: "related" });
    expect(getMemoryDetail(s, "claude-code", { id: a.id }).links).toEqual([
      { direction: "out", kind: "related", id: b.id, type: "memory", title: "B" },
    ]);
    expect(getMemoryDetail(s, "claude-code", { id: b.id }).links).toEqual([
      { direction: "in", kind: "related", id: a.id, type: "memory", title: "A" },
    ]);
    s.close();
  });

  it("save with links creates them", async () => {
    const s = freshStore();
    const a = await mem(s, "A");
    const b = saved(
      await saveMemory(s, "claude-code", {
        title: "B",
        body: "b",
        links: [{ to: a.id, kind: "derived_from" }],
      }),
    );
    expect(getMemoryDetail(s, "claude-code", { id: b.id }).links).toHaveLength(1);
    s.close();
  });
});

describe("mergeMemories", () => {
  it("other archived, keep supersedes other, other's related link now on keep, both histories intact", async () => {
    const s = freshStore();
    const keep = await mem(s, "Keep");
    const other = await mem(s, "Other");
    const x = await mem(s, "X");
    const y = await mem(s, "Y");
    linkMemories(s, "claude-code", { from: other.id, to: x.id, kind: "related" });
    linkMemories(s, "claude-code", { from: y.id, to: other.id, kind: "related" });
    linkMemories(s, "claude-code", { from: other.id, to: keep.id, kind: "related" });

    const merged = mergeMemories(s, "claude-desktop", {
      keep: keep.id,
      other: other.id,
      body: "Combined body",
    });
    expect(merged.id).toBe(keep.id);
    expect(merged.body).toBe("Combined body");

    const o = getMemoryDetail(s, "claude-code", { id: other.id });
    expect(o.memory.archived).toBe(true);
    expect(o.links).toEqual([
      { direction: "in", kind: "supersedes", id: keep.id, type: "memory", title: "Keep" },
    ]);

    const k = getMemoryDetail(s, "claude-code", { id: keep.id }).links;
    expect(k).toHaveLength(3);
    expect(k).toContainEqual({
      direction: "out",
      kind: "related",
      id: x.id,
      type: "memory",
      title: "X",
    });
    expect(k).toContainEqual({
      direction: "in",
      kind: "related",
      id: y.id,
      type: "memory",
      title: "Y",
    });
    expect(k).toContainEqual({
      direction: "out",
      kind: "supersedes",
      id: other.id,
      type: "memory",
      title: "Other",
    });

    expect(memoryHistory(s, "claude-code", { id: keep.id }).map((v) => v.reason)).toEqual([
      null,
      `merged ${other.id}`,
    ]);
    const oh = memoryHistory(s, "claude-code", { id: other.id });
    expect(oh).toHaveLength(2);
    expect(oh[1]?.reason).toBe(`merged into ${keep.id}`);
    s.close();
  });

  it("merge into itself is invalid", async () => {
    const s = freshStore();
    const a = await mem(s, "A");
    expect(() => mergeMemories(s, "claude-code", { keep: a.id, other: a.id })).toThrow(KeplerError);
    s.close();
  });
});

describe("mergeMemories link hygiene", () => {
  it("merge skips a link whose target is gone and keeps the original author and time on re-pointed links", async () => {
    const s = freshStore();
    const keep = await mem(s, "Keep");
    const other = await mem(s, "Other");
    const x = await mem(s, "X");
    const y = await mem(s, "Y");
    const then = "2026-01-02T03:04:05.000Z";
    s.db
      .prepare(
        "insert into session (id, client, title, started_at, created_at, updated_at) values ('sess1', 'claude-code', 'Chat', ?, ?, ?)",
      )
      .run(then, then, then);
    linkMemories(s, "claude-code", { from: other.id, to: x.id, kind: "related" });
    linkMemories(s, "claude-code", { from: other.id, to: "sess1", kind: "derived_from" });
    linkMemories(s, "claude-desktop", { from: y.id, to: other.id, kind: "related" });
    s.db
      .prepare("update link set created_at = ? where to_id = ? or from_id = ?")
      .run(then, other.id, other.id);
    // The session is deleted after the link was made, so the link now points at nothing.
    s.db.prepare("delete from session where id = 'sess1'").run();

    mergeMemories(s, "user", { keep: keep.id, other: other.id });

    const rows = s.db
      .prepare(
        "select from_id, to_id, kind, created_by, created_at from link where from_id = ? or to_id = ? order by kind, to_id",
      )
      .all(keep.id, keep.id);
    expect(rows).toContainEqual({
      from_id: keep.id,
      to_id: x.id,
      kind: "related",
      created_by: "claude-code",
      created_at: then,
    });
    expect(rows).toContainEqual({
      from_id: y.id,
      to_id: keep.id,
      kind: "related",
      created_by: "claude-desktop",
      created_at: then,
    });
    // The new supersedes link is the merger's own; nothing was made for the missing session.
    expect(rows).toHaveLength(3);
    expect(rows.find((r) => (r as { kind: string }).kind === "supersedes")).toMatchObject({
      created_by: "user",
    });
    expect(s.db.prepare("select count(*) as n from link where to_id = 'sess1'").get()).toEqual({
      n: 0,
    });
    s.close();
  });
});
