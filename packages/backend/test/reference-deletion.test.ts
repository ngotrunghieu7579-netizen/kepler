import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import type { Store } from "../src/db/open.js";
import { storage } from "../src/handoffs/attachments.js";
import { createMcpServer } from "../src/mcp/server.js";
import { linkMemories, unlinkMemories } from "../src/ops/links.js";
import { forgetMemory } from "../src/ops/memory.js";
import { reviewConflict } from "../src/ops/reviews.js";
import { deleteMemoryForever } from "../src/ops-app-only/memory.js";
import { MANAGED_MAX_BYTES } from "../src/references/attachments.js";
import { freshStore } from "./helpers.js";

async function caller(store: Store, granted = true) {
  const server = createMcpServer({
    store,
    env: { KEPLER_CLIENT: "claude-code" },
    localAccess: () => granted,
  });
  const [c, s] = InMemoryTransport.createLinkedPair();
  await server.connect(s);
  const cl = new Client({ name: "claude-code", version: "1.0.0" });
  await cl.connect(c);
  return async (name: string, args: Record<string, unknown>) =>
    JSON.parse(
      ((await cl.callTool({ name, arguments: args })) as { content: { text: string }[] }).content[0]
        ?.text ?? "null",
    );
}
function pngFile() {
  const file = join(mkdtempSync(join(tmpdir(), "del-")), "bug.png");
  writeFileSync(file, Buffer.from("89504e47", "hex"));
  return file;
}
const attachmentOf = (store: Store, memoryId: string) =>
  store.db
    .prepare("select to_id from link_event where from_id = ? and to_type = 'attachment'")
    .pluck()
    .get(memoryId) as string;

it("removing a reference keeps the bytes", async () => {
  const store = freshStore();
  const call = await caller(store);
  const id = (
    await call("memory_save", {
      title: "Bug",
      body: "b",
      references: [{ type: "file", target: pngFile() }],
    })
  ).memory.id;
  const att = attachmentOf(store, id);
  unlinkMemories(store, "claude-code", { from: id, to: att });
  expect(existsSync(join(storage(store.dataDir), att))).toBe(true);
});

it("delete forever removes the memory's events and its file when nothing else refers to it", async () => {
  const store = freshStore();
  const call = await caller(store);
  const id = (
    await call("memory_save", {
      title: "Bug",
      body: "b",
      references: [{ type: "file", target: pngFile() }],
    })
  ).memory.id;
  const att = attachmentOf(store, id);
  forgetMemory(store, "user", { id });
  deleteMemoryForever(store, { id });
  expect(
    store.db
      .prepare("select count(*) from link_event where from_id = ? or to_id = ?")
      .pluck()
      .get(id, id),
  ).toBe(0);
  expect(existsSync(join(storage(store.dataDir), att))).toBe(false);
});

it("delete forever keeps a file another memory still refers to", async () => {
  const store = freshStore();
  const call = await caller(store);
  const id = (
    await call("memory_save", {
      title: "Bug",
      body: "b",
      references: [{ type: "file", target: pngFile() }],
    })
  ).memory.id;
  const other = (await call("memory_save", { title: "Bug report", body: "c" })).memory.id;
  const att = attachmentOf(store, id);
  linkMemories(store, "claude-code", { from: other, to: att, kind: "supports" });
  forgetMemory(store, "user", { id });
  deleteMemoryForever(store, { id });
  expect(existsSync(join(storage(store.dataDir), att))).toBe(true);
});

it("an agent without a grant never gets a local file's state", async () => {
  const store = freshStore();
  const call = await caller(store, false);
  const big = join(mkdtempSync(join(tmpdir(), "del-")), "demo.mp4");
  writeFileSync(big, Buffer.alloc(MANAGED_MAX_BYTES + 1));
  const id = (
    await call("memory_save", {
      title: "Demo",
      body: "b",
      references: [{ type: "file", target: big }],
    })
  ).memory.id;
  const trace = await call("memory_trace", { id, include: ["references"] });
  expect(trace.references[0].now).toEqual({
    state: "unavailable",
    text: "Not checked: no access granted",
  });
});

it("delete forever keeps other memories' history of citing it, which then reads deleted", async () => {
  const store = freshStore();
  const call = await caller(store);
  const gone = (await call("memory_save", { title: "Old decision", body: "b" })).memory.id;
  const citing = (await call("memory_save", { title: "Builds on it", body: "c" })).memory.id;
  linkMemories(store, "claude-code", { from: citing, to: gone, kind: "depends_on" });
  await call("memory_update", { id: citing, body: "c2" });
  forgetMemory(store, "user", { id: gone });
  deleteMemoryForever(store, { id: gone });
  const events = store.db
    .prepare("select event, actor from link_event where from_id = ? and to_id = ? order by id")
    .all(citing, gone);
  expect(events).toEqual([
    { event: "added", actor: "claude-code" },
    { event: "removed", actor: "system" },
  ]);
  const trace = await call("memory_trace", { id: citing, at_version: 1, include: ["references"] });
  expect(trace.references).toEqual([
    expect.objectContaining({ id: gone, now: { state: "missing", text: "Now deleted" } }),
  ]);
});

it("a purge refusal does not fail the deletion: it is logged", async () => {
  const store = freshStore();
  const call = await caller(store);
  const id = (
    await call("memory_save", {
      title: "Bug",
      body: "b",
      references: [{ type: "file", target: pngFile() }],
    })
  ).memory.id;
  const att = attachmentOf(store, id);
  // The bytes are already gone, so purge refuses: nothing to purge.
  const { rmSync, readFileSync } = await import("node:fs");
  rmSync(join(storage(store.dataDir), att));
  forgetMemory(store, "user", { id });
  expect(deleteMemoryForever(store, { id })).toEqual({ id });
  expect(readFileSync(join(store.dataDir, "logs", "attachments.log"), "utf8")).toContain(att);
});

describe("links removed by a review are logged", () => {
  async function confirmedPair(store: Store) {
    const call = await caller(store);
    const one = (await call("memory_save", { title: "Deploys on Fly", body: "Fly.io" })).memory.id;
    const two = (await call("memory_save", { title: "Deploys on Render", body: "Render" })).memory
      .id;
    const [a, b] = [one, two].sort() as [string, string];
    const review = randomUUID();
    store.db
      .prepare("insert or replace into meta (key, value) values ('conflict_model', 'small')")
      .run();
    store.db
      .prepare(
        "insert into conflict_review (id, a, b, av, bv, model, score, similarity, strong, state, created) values (?, ?, ?, 1, 1, 'small', 0.9, 0.9, 1, 'possible', ?)",
      )
      .run(review, a, b, new Date().toISOString());
    reviewConflict(store, "user", {
      id: review,
      expected: "possible",
      action: "confirm",
      reason: "They disagree",
    });
    expect(
      store.db.prepare("select count(*) from link where kind = 'conflicts_with'").pluck().get(),
    ).toBe(1);
    return { a, b, review };
  }
  const removal = (store: Store, a: string, b: string) =>
    store.db
      .prepare(
        "select actor from link_event where from_id = ? and to_id = ? and kind = 'conflicts_with' and event = 'removed'",
      )
      .pluck()
      .all(a, b);

  it("by the user's decision", async () => {
    const store = freshStore();
    const { a, b, review } = await confirmedPair(store);
    reviewConflict(store, "user", {
      id: review,
      expected: "confirmed",
      action: "dismiss",
      reason: "Both true",
    });
    expect(removal(store, a, b)).toEqual(["user"]);
  });

  it("by the database, when either memory changes", async () => {
    const store = freshStore();
    const { a, b } = await confirmedPair(store);
    // A new version of either memory (an agent update is refused while the conflict is open).
    store.db
      .prepare(
        `insert into memory_version (memory_id, version, title, body, kind, scope, project_id, pinned, archived, changed_by, reason, created_at)
         select memory_id, version + 1, title, 'Changed', kind, scope, project_id, pinned, archived, 'user', null, created_at
           from memory_version where memory_id = ? and version = 1`,
      )
      .run(a);
    expect(removal(store, a, b)).toEqual(["system"]);
  });
});

describe("delete forever leaves nothing it cited behind (Task 19 review)", () => {
  it("drops the cited URL row and the purged file's row", async () => {
    const store = freshStore();
    const call = await caller(store);
    const id = (
      await call("memory_save", {
        title: "Bug",
        body: "b",
        references: [
          { type: "file", target: pngFile() },
          { type: "url", target: "https://example.com/secret-path" },
        ],
      })
    ).memory.id;
    forgetMemory(store, "user", { id });
    deleteMemoryForever(store, { id });
    expect(store.db.prepare("select count(*) from attachment").pluck().get()).toBe(0);
  });

  it("keeps the bytes while a backup still cites the file", async () => {
    const { backupNow } = await import("../src/ops-app-only/backup.js");
    const store = freshStore();
    const call = await caller(store);
    const id = (
      await call("memory_save", {
        title: "Bug",
        body: "b",
        references: [{ type: "file", target: pngFile() }],
      })
    ).memory.id;
    const att = attachmentOf(store, id);
    await backupNow(store);
    forgetMemory(store, "user", { id });
    deleteMemoryForever(store, { id });
    expect(existsSync(join(storage(store.dataDir), att))).toBe(true);
  });

  it("removes the review reasons on the conflict link whichever side is deleted", async () => {
    const store = freshStore();
    const c = await caller(store);
    const one = (await c("memory_save", { title: "Deploys on Fly", body: "Fly.io" })).memory.id;
    const two = (await c("memory_save", { title: "Deploys on Render", body: "Render" })).memory.id;
    const [a, b] = [one, two].sort() as [string, string];
    store.db
      .prepare("insert or replace into meta (key, value) values ('conflict_model', 'small')")
      .run();
    const review = randomUUID();
    store.db
      .prepare(
        "insert into conflict_review (id, a, b, av, bv, model, score, similarity, strong, state, created) values (?, ?, ?, 1, 1, 'small', 0.9, 0.9, 1, 'possible', ?)",
      )
      .run(review, a, b, new Date().toISOString());
    reviewConflict(store, "user", {
      id: review,
      expected: "possible",
      action: "confirm",
      reason: "They disagree",
    });
    reviewConflict(store, "user", {
      id: review,
      expected: "confirmed",
      action: "dismiss",
      reason: "Render is staging only",
    });
    forgetMemory(store, "user", { id: b });
    deleteMemoryForever(store, { id: b });
    expect(
      store.db
        .prepare("select count(*) from link_event where kind = 'conflicts_with'")
        .pluck()
        .get(),
    ).toBe(0);
  });
});

describe("deleting a handoff forever keeps what a memory cites (final review C1)", () => {
  async function citedHandoffLinks(store: Store) {
    const { addFile } = await import("../src/handoffs/attachments.js");
    const { change, create, deleteArchived } = await import("../src/handoffs/core.js");
    const c = {
      store,
      connection: "a",
      client: "Test",
      hours: 24,
      allows: () => true,
      grants: [],
      desktop: true,
    };
    const { id } = create(c, {
      title: "Paper",
      objective: "Check",
      general: true,
      status: "draft",
    });
    const url = await addFile(c, {
      id,
      expected_version: 1,
      kind: "url",
      url: "https://example.test/notes",
    });
    const path = join(mkdtempSync(join(tmpdir(), "del-")), "notes.txt");
    writeFileSync(path, "notes");
    const local = await addFile(c, { id, expected_version: 2, kind: "local", path });
    if (!("attachment_id" in url) || !("attachment_id" in local)) throw Error();
    const remove = () => {
      change(c, "archive", { id, expected_version: 3 });
      deleteArchived(c, { id, expected_version: 4 });
    };
    return { url: url.attachment_id, local: local.attachment_id, remove };
  }

  it("a URL or path a memory links to now stays", async () => {
    const store = freshStore();
    const call = await caller(store);
    const handoff = await citedHandoffLinks(store);
    const memory = (await call("memory_save", { title: "Notes", body: "b" })).memory.id;
    await call("memory_link", { from: memory, to: handoff.url, kind: "supports" });
    await call("memory_link", { from: memory, to: handoff.local, kind: "related" });
    handoff.remove();
    expect(store.db.prepare("select kind from attachment order by kind").pluck().all()).toEqual([
      "local",
      "url",
    ]);
    const trace = await call("memory_trace", { id: memory, include: ["references"] });
    expect(trace.references).toEqual([
      expect.objectContaining({ type: "url", recorded: "https://example.test/notes" }),
      expect.objectContaining({ type: "file", title: "notes.txt" }),
    ]);
  });

  it("a URL a memory cited once, then unlinked, stays for its history", async () => {
    const store = freshStore();
    const call = await caller(store);
    const handoff = await citedHandoffLinks(store);
    const memory = (await call("memory_save", { title: "Notes", body: "b" })).memory.id;
    await call("memory_link", { from: memory, to: handoff.url, kind: "supports" });
    unlinkMemories(store, "claude-code", { from: memory, to: handoff.url });
    handoff.remove();
    expect(store.db.prepare("select kind from attachment").pluck().all()).toEqual(["url"]);
  });

  it("what no memory cites still goes", async () => {
    const store = freshStore();
    const handoff = await citedHandoffLinks(store);
    handoff.remove();
    expect(store.db.prepare("select count(*) from attachment").pluck().get()).toBe(0);
  });
});
