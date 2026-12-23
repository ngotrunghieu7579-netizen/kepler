// Files a memory relies on (issue #59): flagged when the file changes, cleared by a recheck.
import { mkdirSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildBriefing } from "../src/briefing/briefing.js";
import { changesAfter, latestChangeId } from "../src/db/change-log.js";
import type { Store } from "../src/db/open.js";
import { getPolicy, manualConnection, savePolicy } from "../src/handoffs/access.js";
import { knowledge } from "../src/ops/knowledge.js";
import { mergeMemories, unlinkMemories } from "../src/ops/links.js";
import { getMemoryDetail, saveMemory, updateMemory } from "../src/ops/memory.js";
import { createProject } from "../src/ops/projects.js";
import { searchMemory } from "../src/ops/search.js";
import { memoryTrace } from "../src/ops/trace.js";
import { checkFilesHandler, queueFileChecks } from "../src/ops-app-only/file-checks.js";
import { handoff } from "../src/ops-app-only/handoffs.js";
import { confirmImpact } from "../src/ops-app-only/impacts.js";
import { runInCallScope } from "../src/provenance/scope.js";
import { MANAGED_MAX_BYTES } from "../src/references/attachments.js";
import type { Caller } from "../src/types.js";
import { freshDataDir, freshStore, saved } from "./helpers.js";

const check = (store: Store) => checkFilesHandler(store, {}, undefined as never);
const file = (store: Store, id: string) => memoryTrace(store, "user", { id }).files?.[0];

async function setup(content = "price in dollars") {
  const store = freshStore();
  const project = createProject(store, "user", { name: "Shop" }).id;
  const api = join(freshDataDir(), "prices.ts");
  writeFileSync(api, content);
  const save = async (title: string, caller: Caller = "user", path = api) =>
    saved(
      await saveMemory(
        store,
        caller,
        {
          project,
          title,
          body: `${title} body`,
          force: true,
          references: [{ type: "file", target: path, kind: "depends_on" }],
        },
        { vectorCheck: false },
      ),
    ).id;
  const id = await save("Checkout shows dollars");
  return { store, project, api, id, save };
}

describe("files a memory relies on", () => {
  it("flags the memory everywhere when the file changes, and edits nothing", async () => {
    const { store, project, api, id } = await setup();
    await check(store);
    expect(file(store, id)).toEqual({
      path: api,
      title: "prices.ts",
      state: "current",
      text: "Now the same",
    });
    // Evidence is separate: nothing is copied or linked.
    expect(store.db.prepare("select count(*) from attachment").pluck().get()).toBe(0);
    const before = getMemoryDetail(store, "user", { id }).memory;
    const change = latestChangeId(store.db);

    writeFileSync(api, "price in cents");
    await check(store);
    expect(changesAfter(store.db, change).changes).toContainEqual({
      tbl: "memory_file",
      rowId: id,
      op: "update",
    });
    expect(file(store, id)).toMatchObject({ state: "changed", changed: true });
    const hits = await searchMemory(store, "codex", { query: "Checkout dollars" });
    expect(hits.find((h) => h.id === id)).toMatchObject({ dependencyChanged: true });
    updateMemory(store, "user", { id, pinned: true });
    expect(
      buildBriefing(store, { projectId: project, guessed: false, sessionId: null, folder: null }),
    ).toMatch(/Checkout shows dollars \(id [^)]*dependency changed/);
    const after = getMemoryDetail(store, "user", { id }).memory;
    expect([after.title, after.body, after.archived]).toEqual([before.title, before.body, false]);
  });

  it("does not flag a touched file, and clears when the old contents return", async () => {
    const { store, api, id } = await setup();
    await check(store);
    utimesSync(api, new Date(), new Date(Date.now() + 60_000));
    await check(store);
    expect(file(store, id)?.changed).toBeUndefined();
    writeFileSync(api, "price in cents");
    await check(store);
    expect(file(store, id)?.changed).toBe(true);
    writeFileSync(api, "price in dollars");
    await check(store);
    expect(file(store, id)).toMatchObject({ state: "current", text: "Now the same" });
  });

  it("tells missing, unreadable and unchanged apart", async () => {
    const { store, api, id } = await setup();
    await check(store);
    renameSync(api, `${api}.old`);
    await check(store);
    expect(file(store, id)).toMatchObject({ state: "missing", changed: true });
    renameSync(`${api}.old`, api);
    await check(store);
    expect(file(store, id)?.state).toBe("current");
    rmSync(api);
    // A folder in its place cannot be read as the file.
    mkdirSync(api);
    await check(store);
    expect(file(store, id)).toMatchObject({ state: "unavailable", text: "Couldn't be read" });
  });

  it("clears with Still true until the file changes again", async () => {
    const { store, project, api, id } = await setup();
    await check(store);
    const impacts = (caller: Caller = "user") =>
      knowledge(store, caller, { project, limit: 100 }).impacts.items;
    const answer = () => {
      const [edge] = impacts();
      if (!edge?.confirm) throw Error("Nothing to confirm");
      return confirmImpact(store, "user", {
        project,
        source: { id: edge.source.id, version: edge.source.version },
        target: { id: edge.target.id, type: edge.target.type },
        relation: edge.relation,
        confirm: edge.confirm,
      });
    };
    writeFileSync(api, "price in cents");
    await check(store);
    expect(impacts()).toMatchObject([{ source: { id }, target: { type: "file", id: api } }]);
    expect(impacts("codex")[0]?.confirm).toBeUndefined();
    answer();
    expect(impacts()).toEqual([]);
    await check(store);
    expect(file(store, id)?.changed).toBeUndefined();
    rmSync(api);
    await check(store);
    answer();
    await check(store);
    expect(impacts()).toEqual([]);
    writeFileSync(api, "price in yen");
    await check(store);
    expect(impacts()).toHaveLength(1);
  });

  it("clears when the memory is corrected or the file is named again, not when it is pinned", async () => {
    const { store, api, id } = await setup();
    await check(store);
    const change = async (text: string) => {
      await new Promise((r) => setTimeout(r, 5));
      writeFileSync(api, text);
      await check(store);
      await new Promise((r) => setTimeout(r, 5));
    };
    await change("price in cents");
    updateMemory(store, "user", { id, pinned: true });
    expect(file(store, id)?.changed).toBe(true);
    updateMemory(store, "user", { id, body: "Prices are in cents" });
    expect(file(store, id)?.changed).toBeUndefined();
    await change("price in yen, now");
    expect(file(store, id)?.changed).toBe(true);
    updateMemory(store, "user", {
      id,
      references: [{ type: "file", target: api, kind: "depends_on" }],
    });
    expect(file(store, id)).toMatchObject({ state: "current" });
    await check(store);
    expect(file(store, id)?.changed).toBeUndefined();
  });

  it("leaves a large file to the worker, and notices a change made before it was read", async () => {
    const { store, id, save } = await setup();
    const big = join(freshDataDir(), "big.bin");
    writeFileSync(big, Buffer.alloc(MANAGED_MAX_BYTES + 1));
    const first = await save("Relies on the big file", "user", big);
    expect(file(store, first)).toMatchObject({ state: "unavailable", text: "Not checked yet" });
    expect(store.db.prepare("select kind from job where kind='check_files'").pluck().get()).toBe(
      "check_files",
    );
    writeFileSync(big, Buffer.alloc(MANAGED_MAX_BYTES + 2));
    await check(store);
    expect(file(store, first)?.changed).toBe(true);
    const second = await save("Also relies on the big file", "user", big);
    await check(store);
    expect(file(store, second)).toMatchObject({ state: "current" });
    expect(file(store, id)).toMatchObject({ state: "current" });
  });

  it("reads a file only while a connection has access to it", async () => {
    const { store, project, api, save } = await setup();
    const scoped = <T>(allowed: boolean, fn: () => T) =>
      runInCallScope({ automaticSession: null, toolUseId: null, localAccess: () => allowed }, fn);
    const id = await scoped(false, () => save("Named without access", "codex"));
    await check(store);
    const row = () =>
      store.db.prepare("select found, blocked, size from memory_file where memory_id=?").get(id);
    expect(row()).toEqual({ found: null, blocked: "no_access", size: null });
    expect(file(store, id)).toMatchObject({ state: "unavailable" });

    const { id: connection } = manualConnection(store.dataDir, { name: "Codex" });
    const grant = (grants: { project: string; path: string; folder: boolean }[]) => {
      const policy = getPolicy(store.dataDir);
      savePolicy(store.dataDir, {
        ...policy,
        connections: policy.connections.map((c) => (c.id === connection ? { ...c, grants } : c)),
      });
    };
    grant([{ project, path: api, folder: false }]);
    await check(store);
    expect(file(store, id)?.state).toBe("current");
    // Access removed: the file is not read again, and never reads as unchanged.
    grant([]);
    writeFileSync(api, "price in cents");
    await check(store);
    expect(file(store, id)).toMatchObject({ state: "unavailable" });
    expect(row()).toMatchObject({ blocked: "no_access" });
    // A connection without access learns nothing about a file another one may read.
    const other = await save("Named by the user");
    const trace = scoped(false, () => memoryTrace(store, "codex", { id: other }));
    expect(trace.files?.[0]).toMatchObject({ state: "unavailable" });
  });

  it("follows a merge, can be removed, and refuses a file that is not there", async () => {
    const { store, api, id, save } = await setup();
    const keep = saved(
      await saveMemory(store, "user", { title: "Prices", body: "Kept" }, { vectorCheck: false }),
    ).id;
    mergeMemories(store, "user", { keep, other: id });
    expect(file(store, keep)?.path).toBe(api);
    expect(file(store, id)).toBeUndefined();
    expect(unlinkMemories(store, "user", { from: keep, to: api })).toEqual({ removed: 1 });
    expect(file(store, keep)).toBeUndefined();
    await expect(save("Nothing there", "user", `${api}.none`)).rejects.toThrow(/is there/);
  });

  it("is queued only when due", async () => {
    const { store } = await setup();
    expect(queueFileChecks(store)).toBe(true);
    expect(queueFileChecks(store)).toBe(false);
    store.db.exec("delete from job");
    await check(store);
    expect(queueFileChecks(store)).toBe(false);
    expect(queueFileChecks(store, new Date(Date.now() + 3_600_000))).toBe(true);
    expect(queueFileChecks(freshStore())).toBe(false);
  });

  it("is one thing to recheck in a handoff, however many memories rely on it", async () => {
    const { store, project, api, id, save } = await setup();
    const second = await save("Receipts show dollars");
    const made = await handoff(store, {
      action: "create",
      input: {
        title: "Prices",
        objective: "Finish",
        project,
        memories: [id, second],
      },
    } as never);
    await check(store);
    writeFileSync(api, "price in cents");
    await check(store);
    const got = (await handoff(store, {
      action: "get",
      input: { id: (made as { id: string }).id },
    } as never)) as { recheck?: { items: { text: string }[] } };
    expect(got.recheck?.items.map((i) => i.text)).toEqual([
      "2 linked memories rely on “prices.ts”, which changed.",
    ]);
  });
});
