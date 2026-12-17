import { describe, expect, it } from "vitest";
import type { Store } from "../src/db/open.js";
import { linkMemories, mergeMemories, unlinkMemories } from "../src/ops/links.js";
import { saveMemory, updateMemory } from "../src/ops/memory.js";
import { freshStore, saved } from "./helpers.js";

const make = async (store: Store, title: string) =>
  saved(await saveMemory(store, "claude-code", { title, body: title }, { vectorCheck: false })).id;
const events = (store: Store) =>
  store.db
    .prepare(
      "select from_id, to_id, kind, event, memory_version, actor, stamp from link_event order by id",
    )
    .all() as {
    from_id: string;
    to_id: string;
    kind: string;
    event: string;
    memory_version: number;
    actor: string;
    stamp: string | null;
  }[];

describe("link_event", () => {
  it("memory_link writes an added event stamped with the target's version", async () => {
    const store = freshStore();
    const a = await make(store, "Logout clears the cookie");
    const b = await make(store, "Auth uses sessions");
    updateMemory(store, "claude-code", { id: b, body: "b2" });
    linkMemories(store, "claude-code", { from: a, to: b, kind: "related" });
    expect(events(store)).toEqual([
      {
        from_id: a,
        to_id: b,
        kind: "related",
        event: "added",
        memory_version: 1,
        actor: "claude-code",
        stamp: '{"version":2}',
      },
    ]);
  });

  it("linking again re-stamps", async () => {
    const store = freshStore();
    const a = await make(store, "Logout clears the cookie");
    const b = await make(store, "Auth uses sessions");
    linkMemories(store, "claude-code", { from: a, to: b, kind: "related" });
    updateMemory(store, "claude-code", { id: b, body: "b2" });
    linkMemories(store, "claude-code", { from: a, to: b, kind: "related" });
    expect(events(store).map((e) => e.stamp)).toEqual(['{"version":1}', '{"version":2}']);
  });

  it("memory_unlink writes one removed event by the caller", async () => {
    const store = freshStore();
    const a = await make(store, "Logout clears the cookie");
    const b = await make(store, "Auth uses sessions");
    linkMemories(store, "claude-code", { from: a, to: b, kind: "related" });
    unlinkMemories(store, "claude-desktop", { from: a, to: b });
    expect(events(store).map((e) => [e.event, e.actor])).toEqual([
      ["added", "claude-code"],
      ["removed", "claude-desktop"],
    ]);
  });

  it("a link removed by the database gets a removed event by system", async () => {
    const store = freshStore();
    const a = await make(store, "Logout clears the cookie");
    const b = await make(store, "Auth uses sessions");
    linkMemories(store, "claude-code", { from: a, to: b, kind: "related" });
    store.db.prepare("delete from link where from_id = ? and to_id = ?").run(a, b);
    expect(events(store).at(-1)).toMatchObject({ event: "removed", actor: "system", stamp: null });
  });

  it("a merge logs the merged memory's links as removed and the moved ones as added", async () => {
    const store = freshStore();
    const a = await make(store, "Logout clears the cookie");
    const b = await make(store, "Logout deletes the cookie");
    const c = await make(store, "Session length");
    linkMemories(store, "claude-code", { from: b, to: c, kind: "related" });
    mergeMemories(store, "claude-code", { keep: a, other: b });
    const name = (id: string) => (id === a ? "a" : id === b ? "b" : "c");
    expect(
      events(store).map((e) => `${e.event} ${name(e.from_id)}->${name(e.to_id)} ${e.kind}`),
    ).toEqual([
      "added b->c related",
      "removed b->c related",
      "added a->c related",
      "added a->b supersedes",
    ]);
  });
});
