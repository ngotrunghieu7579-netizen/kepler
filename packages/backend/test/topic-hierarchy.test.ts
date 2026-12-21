// Topic hierarchy (migration 0023): sections over the existing topics, with cycle, depth, scope and
// name governance, merges and removals that keep every memory, and undo across the upgrade.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openConnection } from "../src/db/connection.js";
import { SCHEMA_VERSION } from "../src/db/migrate.js";
import { openStore, type Store } from "../src/db/open.js";
import { MAX_TOPIC_DEPTH } from "../src/db/topic-tree.js";
import { topicRows } from "../src/db/topics.js";
import { saveMemory } from "../src/ops/memory.js";
import { createProject } from "../src/ops/projects.js";
import { editTopic, listTopics } from "../src/ops/topics.js";
import { backupNow, restoreBackup } from "../src/ops-app-only/backup.js";
import type { Caller } from "../src/types.js";
import { freshDataDir, freshStore, saved } from "./helpers.js";

async function note(store: Store, title: string, topic?: string, project?: string) {
  return saved(
    await saveMemory(store, "user", {
      title,
      body: `Details about ${title}`,
      project,
      topic,
      force: true,
    }),
  ).id;
}
const list = (store: Store, project?: string) => listTopics(store, "user", { project });
const byName = (store: Store, name: string, project?: string) =>
  list(store, project).topics.find((t) => t.name === name);
const homeOf = (store: Store, memoryId: string, project?: string) =>
  list(store, project).memories.find((m) => m.id === memoryId)?.topicId;
const create = (store: Store, name: string, parentId?: string | null, caller: Caller = "user") =>
  editTopic(store, caller, { action: "new", name, parentId }).topicId as string;

describe("topic hierarchy", () => {
  it("creates subtopics and leaves parentId out for top-level topics", async () => {
    const store = freshStore();
    const product = create(store, "Product");
    const pricing = create(store, "Pricing", product);
    const topics = list(store).topics;
    expect(topics.find((t) => t.id === product)).not.toHaveProperty("parentId");
    expect(topics.find((t) => t.id === pricing)).toMatchObject({ parentId: product });
    expect(topicRows(store.db, null).topics.find((t) => t.id === pricing)?.parentId).toBe(product);
  });

  it("reparents, and refuses loops, depth, other scopes and stray parentId", async () => {
    const store = freshStore();
    const { id: project } = createProject(store, "user", { name: "Garden" });
    const foreign = editTopic(store, "user", { action: "new", name: "Beds", project })
      .topicId as string;
    const chain = [create(store, "L1")];
    for (let i = 2; i <= MAX_TOPIC_DEPTH; i++) chain.push(create(store, `L${i}`, chain.at(-1)));
    const original = list(store);
    const [top, second] = chain as [string, string];
    const deepest = chain.at(-1) as string;
    expect(() => create(store, "Too deep", deepest)).toThrow(/levels deep/);
    expect(() =>
      editTopic(store, "user", { action: "reparent", id: top, parentId: second }),
    ).toThrow(/itself or one of its own/);
    expect(() => editTopic(store, "user", { action: "reparent", id: top, parentId: top })).toThrow(
      /itself/,
    );
    expect(() =>
      editTopic(store, "user", { action: "reparent", id: top, parentId: foreign }),
    ).toThrow(/this project/);
    expect(() => editTopic(store, "user", { action: "reparent", id: top })).toThrow(/parentId/);
    expect(() =>
      editTopic(store, "user", { action: "rename", id: top, name: "X", parentId: null }),
    ).toThrow(/only with new or reparent/);
    // Under a top-level topic, the five-level chain would be six levels deep.
    const side = create(store, "Side");
    expect(() => editTopic(store, "user", { action: "reparent", id: top, parentId: side })).toThrow(
      /levels deep/,
    );
    const sideOriginal = list(store);
    expect(sideOriginal.topics.filter((t) => t.id !== side)).toEqual(original.topics);
    // The trigger guards a stray write across scopes.
    expect(() =>
      store.db.prepare("update topic set parent_id=? where id=?").run(foreign, side),
    ).toThrow(/topic parent/);
    // Moving a subtree to the top, then undoing it.
    const r = editTopic(store, "user", { action: "reparent", id: second, parentId: null });
    expect(byName(store, "L2")).not.toHaveProperty("parentId");
    expect(byName(store, "L3")?.parentId).toBe(second);
    editTopic(store, "user", { action: "undo", undoId: r.undoId ?? "" });
    expect(list(store)).toEqual(sideOriginal);
  });

  it("keeps names unique across levels, and agents need permission to name a subtopic", async () => {
    const store = freshStore();
    const parent = create(store, "Backend");
    create(store, "Database", parent);
    expect(() => create(store, "database")).toThrow();
    expect(() => create(store, "Storage", parent, "codex")).toThrow(/Only the user names topics/);
    writeFileSync(
      join(store.dataDir, "config.json"),
      JSON.stringify({ topics: { agentsMayCreate: true } }),
    );
    const id = await note(store, "Queue retries");
    const queues = editTopic(store, "codex", {
      action: "new",
      name: "Queues",
      parentId: parent,
      ids: [id],
    }).topicId;
    expect(byName(store, "Queues")?.parentId).toBe(parent);
    expect(homeOf(store, id)).toBe(queues);
    // An agent can't start a synonym of a subtopic at the top either.
    expect(() =>
      editTopic(store, "codex", { action: "new", name: "data base", ids: [id] }),
    ).toThrow(/already has that name/);
  });

  it("merges a topic with subtopics, also into its own subtopic, without loops", async () => {
    const store = freshStore();
    const a = await note(store, "API limits", "API");
    const api = byName(store, "API")?.id as string;
    const auth = create(store, "Auth", api);
    const tokens = create(store, "Tokens", auth);
    const b = await note(store, "Token expiry", "Tokens");
    const before = list(store);
    // Merge the parent into its grandchild: Tokens takes API's place, Auth goes under Tokens.
    const merge = editTopic(store, "user", { action: "merge", id: api, destination: tokens });
    const after = list(store);
    expect(after.topics.find((t) => t.id === tokens)).not.toHaveProperty("parentId");
    expect(after.topics.find((t) => t.id === auth)?.parentId).toBe(tokens);
    expect(after.topics.find((t) => t.id === tokens)?.aliases).toContain("API");
    expect(homeOf(store, a)).toBe(tokens);
    expect(homeOf(store, b)).toBe(tokens);
    editTopic(store, "user", { action: "undo", undoId: merge.undoId ?? "" });
    expect(list(store)).toEqual(before);
    // Merge a parent into an unrelated topic: its subtopics follow.
    const ops = create(store, "Ops");
    editTopic(store, "user", { action: "merge", id: api, destination: ops });
    expect(byName(store, "Auth")?.parentId).toBe(ops);
    expect(byName(store, "Tokens")?.parentId).toBe(auth);
  });

  it("refuses a merge that would nest too deep, and changes nothing", async () => {
    const store = freshStore();
    const chain = [create(store, "D1")];
    for (let i = 2; i <= MAX_TOPIC_DEPTH; i++) chain.push(create(store, `D${i}`, chain.at(-1)));
    const other = create(store, "Other");
    create(store, "Other child", other);
    const before = list(store);
    expect(() =>
      editTopic(store, "user", { action: "merge", id: other, destination: chain.at(-1) }),
    ).toThrow(/levels deep/);
    expect(list(store)).toEqual(before);
  });

  it("removes a section, keeps its memories, promotes its subtopics, and undoes it", async () => {
    const store = freshStore();
    const { id: project } = createProject(store, "user", { name: "Shop" });
    const top = await note(store, "Checkout flow", "Checkout", project);
    const checkout = byName(store, "Checkout", project)?.id as string;
    const payments = editTopic(store, "user", {
      action: "new",
      name: "Payments",
      parentId: checkout,
      project,
    }).topicId as string;
    const cards = editTopic(store, "user", {
      action: "new",
      name: "Cards",
      parentId: payments,
      project,
    }).topicId as string;
    const paid = await note(store, "Refund rules", "Payments", project);
    const card = await note(store, "Card declines", "Cards", project);
    const other = await note(store, "Shipping zones", "Shipping", project);
    const shipping = byName(store, "Shipping", project)?.id as string;
    editTopic(store, "user", {
      action: "add_secondary",
      ids: [other],
      destination: payments,
      project,
    });
    const before = list(store, project);

    // Removing a subtopic: everything moves up to Checkout, and "Payments" leads there.
    const r = editTopic(store, "user", { action: "remove", id: payments, project });
    expect(r.topicId).toBe(checkout);
    const after = list(store, project);
    expect(after.topics.map((t) => t.id)).not.toContain(payments);
    expect(after.topics.find((t) => t.id === cards)?.parentId).toBe(checkout);
    expect(after.topics.find((t) => t.id === checkout)?.aliases).toContain("Payments");
    expect(homeOf(store, paid, project)).toBe(checkout);
    expect(homeOf(store, card, project)).toBe(cards);
    expect(after.memories.find((m) => m.id === other)?.also).toEqual([checkout]);
    expect(after.memories.find((m) => m.id === other)?.topicId).toBe(shipping);
    editTopic(store, "user", { action: "undo", undoId: r.undoId ?? "", project });
    expect(list(store, project)).toEqual(before);

    // Removing a top-level section: its memories go loose, its subtopics to the top.
    const t = editTopic(store, "user", { action: "remove", id: checkout, project });
    expect(t.topicId).toBeNull();
    expect(homeOf(store, top, project)).toBeNull();
    expect(byName(store, "Payments", project)).not.toHaveProperty("parentId");
    expect(homeOf(store, paid, project)).toBe(payments);
    expect(list(store, project).memories).toHaveLength(before.memories.length);
    editTopic(store, "user", { action: "undo", undoId: t.undoId ?? "", project });
    expect(list(store, project)).toEqual(before);
    expect(() =>
      editTopic(store, "user", { action: "remove", id: checkout, ids: [top], project }),
    ).toThrow(/only id/);
  });
});

describe("topic hierarchy migration", () => {
  /** Turns a current database back into a version 22 one: no parent column, no 0023 objects. */
  function downgrade(store: Pick<Store, "db">) {
    store.db.exec(
      "drop trigger topic_parent_insert; drop trigger topic_parent_update; drop index topic_children; alter table topic drop column parent_id;",
    );
    store.db.pragma("user_version = 22");
  }

  it("keeps a top-level topic's keys as before 0023, so old undo hashes still match", async () => {
    const store = freshStore();
    const parent = create(store, "Parent");
    create(store, "Child", parent);
    const [root, child] = topicRows(store.db, null).topics;
    // Literal key order: JSON.stringify of this shape is what an old token's hash was made from.
    expect(Object.keys(root ?? {})).toEqual([
      "id",
      "projectId",
      "name",
      "slot",
      "creator",
      "aliases",
    ]);
    expect(Object.keys(child ?? {})).toEqual([
      "id",
      "projectId",
      "name",
      "slot",
      "creator",
      "aliases",
      "parentId",
    ]);
  });

  it("restores a version 22 backup over a store with subtopics", async () => {
    const store = freshStore();
    await note(store, "Soil acidity", "Soil");
    const soil = byName(store, "Soil")?.id as string;
    const { undoId } = editTopic(store, "user", { action: "rename", id: soil, name: "Earth" });
    const { path } = await backupNow(store, { now: new Date("2026-12-01T10:00:00.000Z") });
    const old = openConnection(path);
    try {
      downgrade({ db: old });
    } finally {
      old.close();
    }
    create(store, "Clay", soil);
    expect(byName(store, "Clay")?.parentId).toBe(soil);
    await restoreBackup(store, { path });
    expect(store.db.pragma("user_version", { simple: true })).toBe(SCHEMA_VERSION);
    expect(list(store).topics.map((t) => t.name)).toEqual(["Earth"]);
    expect(list(store).topics.every((t) => !("parentId" in t))).toBe(true);
    editTopic(store, "user", { action: "undo", undoId: undoId ?? "" });
    expect(byName(store, "Soil")?.id).toBe(soil);
    expect(byName(store, "Loam")).toBeUndefined();
    create(store, "Loam", soil);
    expect(byName(store, "Loam")?.parentId).toBe(soil);
  });

  it("lets an agent reparent and remove, and a later reparent voids an older undo token", async () => {
    const store = freshStore();
    const a = create(store, "Alpha");
    const b = create(store, "Beta");
    for (const action of ["remove", "merge", "reparent"] as const)
      expect(() => editTopic(store, "codex", { action, id: b })).toThrow(/Only the user/);
    writeFileSync(
      join(store.dataDir, "config.json"),
      JSON.stringify({ topics: { agentsMayCreate: true } }),
    );
    const first = editTopic(store, "codex", { action: "reparent", id: b, parentId: a });
    editTopic(store, "codex", { action: "reparent", id: b, parentId: null });
    expect(() => editTopic(store, "codex", { action: "undo", undoId: first.undoId ?? "" })).toThrow(
      /changed/,
    );
    const removed = editTopic(store, "codex", { action: "remove", id: b });
    expect(removed.topicId).toBeNull();
    expect(byName(store, "Beta")).toBeUndefined();
    editTopic(store, "codex", { action: "undo", undoId: removed.undoId ?? "" });
    expect(byName(store, "Beta")?.id).toBe(b);
  });

  it("upgrades a version 22 database, keeps its topics, and honours its undo tokens", async () => {
    const dataDir = freshDataDir();
    let store = openStore({ dataDir });
    await note(store, "Soil acidity", "Soil");
    const soil = byName(store, "Soil")?.id as string;
    create(store, "Water");
    // A token issued before the upgrade: its snapshot and hash have no parentId.
    const { undoId } = editTopic(store, "user", { action: "rename", id: soil, name: "Earth" });
    const renamed = list(store);
    downgrade(store);
    store.close();
    store = openStore({ dataDir });
    try {
      expect(store.db.pragma("user_version", { simple: true })).toBe(SCHEMA_VERSION);
      expect(list(store)).toEqual(renamed);
      expect(list(store).topics.every((t) => !("parentId" in t))).toBe(true);
      editTopic(store, "user", { action: "undo", undoId: undoId ?? "" });
      expect(byName(store, "Soil")).toBeDefined();
      // The upgraded database takes subtopics.
      const sub = create(store, "Clay", soil);
      expect(byName(store, "Clay")?.parentId).toBe(soil);
      expect(sub).toBeTruthy();
    } finally {
      store.close();
    }
  });

  it("re-runs 0023 when the column already exists (a restored file or an earlier preview)", async () => {
    const dataDir = freshDataDir();
    let store = openStore({ dataDir });
    const parent = create(store, "Parent");
    create(store, "Child", parent);
    const before = list(store);
    store.db.exec("drop trigger topic_parent_insert; drop index topic_children;");
    store.db.pragma("user_version = 22");
    store.close();
    store = openStore({ dataDir });
    try {
      expect(store.db.pragma("user_version", { simple: true })).toBe(SCHEMA_VERSION);
      expect(list(store)).toEqual(before);
      const objects = store.db
        .prepare(
          "select name from sqlite_master where name in ('topic_parent_insert','topic_children')",
        )
        .pluck()
        .all();
      expect(objects.sort()).toEqual(["topic_children", "topic_parent_insert"]);
    } finally {
      store.close();
    }
  });
});
