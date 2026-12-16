import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { Store } from "../src/db/open.js";
import { linkMemories } from "../src/ops/links.js";
import { saveMemory } from "../src/ops/memory.js";
import { freshStore, saved } from "./helpers.js";

const make = async (store: Store, title: string) =>
  saved(await saveMemory(store, "claude-code", { title, body: title }, { vectorCheck: false })).id;
function urlAttachment(store: Store) {
  const id = randomUUID();
  store.db
    .prepare(
      "insert into attachment (id, kind, filename, mime, size, sha256, created_at, locator) values (?, 'url', 'Design doc', 'text/html', null, null, ?, 'https://example.com/d')",
    )
    .run(id, new Date().toISOString());
  return id;
}

describe("link targets and kinds", () => {
  it("links a memory to an attachment as supporting evidence", async () => {
    const store = freshStore();
    const id = await make(store, "Chose SQLite");
    const att = urlAttachment(store);
    expect(linkMemories(store, "claude-code", { from: id, to: att, kind: "supports" })).toEqual({
      direction: "out",
      kind: "supports",
      id: att,
      type: "attachment",
      title: "Design doc",
    });
  });

  it("refuses depends_on to anything but a memory", async () => {
    const store = freshStore();
    const id = await make(store, "Chose SQLite");
    expect(() =>
      linkMemories(store, "claude-code", {
        from: id,
        to: urlAttachment(store),
        kind: "depends_on",
      }),
    ).toThrow(/two memories/);
  });

  it("refuses supersedes to an attachment", async () => {
    const store = freshStore();
    const id = await make(store, "Chose SQLite");
    expect(() =>
      linkMemories(store, "claude-code", {
        from: id,
        to: urlAttachment(store),
        kind: "supersedes",
      }),
    ).toThrow(/supports or related/);
  });

  it("keeps the old kinds working as before", async () => {
    const store = freshStore();
    const id = await make(store, "Chose SQLite");
    const other = await make(store, "Uses WAL");
    for (const kind of ["related", "derived_from"] as const)
      expect(linkMemories(store, "claude-code", { from: id, to: other, kind }).type).toBe("memory");
  });
});
