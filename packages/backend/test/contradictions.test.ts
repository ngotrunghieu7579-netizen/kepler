// The AI conflict job against real saves: what it compares, what a suggestion may and may not do,
// and the user's decisions.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, expect, it } from "vitest";
import { setUpkeep } from "../src/ai/upkeep.js";
import { checkConflicts } from "../src/contradictions/handler.js";
import { getMemory, listVersions } from "../src/db/memory-rows.js";
import { openStore, type Store } from "../src/db/open.js";
import { reviewHistory, reviewWarnings } from "../src/db/reviews.js";
import { embedMemory } from "../src/embed/handlers.js";
import { setEmbedderForTests } from "../src/embed/model.js";
import { drain } from "../src/jobs/worker.js";
import { createMcpServer } from "../src/mcp/server.js";
import { getBriefing } from "../src/ops/briefing.js";
import { linkPath } from "../src/ops/folders.js";
import { linkMemories, mergeMemories, unlinkMemories } from "../src/ops/links.js";
import { forgetMemory, restoreMemory, saveMemory, updateMemory } from "../src/ops/memory.js";
import { archiveProject, createProject, getProject, restoreProject } from "../src/ops/projects.js";
import { reviewConflict, reviewCounts, reviewPage } from "../src/ops/reviews.js";
import { searchMemory } from "../src/ops/search.js";
import { saveSessionSummary } from "../src/ops/sessions.js";
import { verdicts } from "./ai-replies.js";
import { fakeAsk, ok } from "./fake-ask.js";
import { conceptEmbedder, freshStore, saved } from "./helpers.js";

afterEach(() => setEmbedderForTests(null));

/** Runs one memory's conflict job; every pair asked about comes back as a conflict. */
async function check(store: Store, memoryId: string) {
  const fake = fakeAsk(verdicts("conflict"));
  expect(await checkConflicts(fake.ask)(store, { memoryId })).toBe("done");
  return fake.calls;
}
const queued = (store: Store) =>
  store.db
    .prepare("select count(*) from job where kind='check_conflicts' and status='queued'")
    .pluck()
    .get() as number;
async function add(store: Store, title: string, project?: string, topic?: string, pinned = false) {
  return saved(
    await saveMemory(
      store,
      "codex",
      { title, body: title, project, topic, pinned, force: true },
      { vectorCheck: false },
    ),
  );
}
async function pair(enabled = true) {
  const store = freshStore();
  setEmbedderForTests(conceptEmbedder);
  if (enabled) setUpkeep(store, true);
  const [a, b] = await Promise.all([
    add(store, "Backups are encrypted.", undefined, "Storage", true),
    add(store, "Backups are not encrypted."),
  ]);
  await drain({ store, handlers: { embed_memory: embedMemory } });
  return { store, a, b };
}
async function detected() {
  const p = await pair();
  await check(p.store, p.a.id);
  const row = reviewPage(p.store, { offset: 0 })?.row;
  if (!row) throw Error("missing review");
  return { ...p, row, decision: { id: row.id, expected: row.state, reason: "user clarified" } };
}
it("queues existing memories when upkeep is turned on, resumes on reopen and prioritizes edits", async () => {
  const { store, a } = await pair(false);
  saveSessionSummary(store, "codex", { title: "Old options", summary: "We used to run offline." });
  expect(queued(store)).toBe(0);
  setUpkeep(store, true);
  expect(queued(store)).toBe(2);
  const another = openStore({ dataDir: store.dataDir });
  try {
    updateMemory(another, "user", { id: a.id, body: "New claim" });
    const order = store.db
      .prepare("select priority from job where kind='check_conflicts' order by priority desc")
      .pluck()
      .all();
    expect(order).toEqual([4, 1]);
    setUpkeep(another, false);
    expect(queued(store)).toBe(0);
  } finally {
    another.close();
  }
});
it("compares its own project, a few very close others, and never summaries", async () => {
  const store = freshStore();
  setEmbedderForTests(conceptEmbedder);
  setUpkeep(store, true);
  const p = createProject(store, "user", { name: "Orion" });
  const q = createProject(store, "user", { name: "Another" });
  for (let i = 0; i < 12; i++) await add(store, `unrelated ${i}`, q.id);
  const a = await add(store, "A", p.id, "Security");
  await add(store, "B", p.id, "Product");
  await add(store, "C", p.id);
  await add(store, "D");
  saveSessionSummary(store, "codex", { title: "Context", summary: "A", project: p.id });
  await drain({ store, handlers: { embed_memory: embedMemory } });
  store.db.exec(
    `delete from job where kind='check_conflicts' and payload!=json_object('memoryId','${a.id}')`,
  );
  const [call] = await check(store, a.id);
  // Its own project's two, four from elsewhere, and itself.
  expect(call?.label).toBe("conflict check (7 memories)");
  expect(call?.prompt).not.toContain("Context");
  expect(reviewCounts(store)).toMatchObject({ alerts: 0, total: 6 });
  updateMemory(store, "user", { id: a.id, project: q.id });
  expect(reviewCounts(store).total).toBe(0);
});
it("warns agents only once the user confirms, and captures an explicit agent decision", async () => {
  const { store, a, b, decision } = await detected();
  const server = createMcpServer({ store, env: { KEPLER_CLIENT: "codex" } });
  const [left, right] = InMemoryTransport.createLinkedPair();
  await server.connect(right);
  const client = new Client({ name: "codex", version: "1" });
  await client.connect(left);
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    const first = (result.content as { text: string }[])[0];
    if (result.isError) throw Error(first?.text);
    return JSON.parse(first?.text ?? "null");
  };
  try {
    expect(await call("memory_get", { id: a.id })).not.toHaveProperty("reviews");
    await expect(
      call("memory_review", { ...decision, action: "dismiss", reason: "guessed id" }),
    ).rejects.toThrow(/changed/);
    reviewConflict(store, "user", { ...decision, action: "confirm" });
    expect(reviewCounts(store)).toMatchObject({ alerts: 1, total: 1 });
    const result = await call("memory_get", { id: b.id });
    expect(result.instruction).toMatch(/before relying/);
    expect(
      (await call("memory_search", { query: "Backups" })).filter(
        (x: { reviews?: unknown }) => x.reviews,
      ),
    ).toHaveLength(1);
    expect((await call("memory_list", {})).reviews).toHaveLength(1);
    expect(getBriefing(store, "codex")).toContain("disagrees with");
    const choice = { id: result.reviews[0].id, expected: "confirmed", action: "context" };
    await expect(call("memory_review", choice)).rejects.toThrow(/reason/);
    await call("memory_review", { ...choice, reason: "Separate environments" });
    expect((await call("memory_get", { id: a.id })).reviewHistory[0]).toMatchObject({
      action: "context",
      reason: "Separate environments",
      caller: "codex",
    });
    expect(reviewCounts(store).total).toBe(0);
  } finally {
    await client.close();
    await server.close();
  }
});
it("records nothing when an edit wins during the call, and rejects a decision on old claims", async () => {
  const { store, a, b } = await pair();
  const racing = fakeAsk((input) => {
    updateMemory(store, "user", { id: b.id, body: "Updated during inference" });
    return verdicts("conflict")(input);
  });
  await checkConflicts(racing.ask)(store, { memoryId: a.id });
  expect(reviewCounts(store).total).toBe(0);
  expect(store.db.prepare("select count(*) from conflict_judged").pluck().get()).toBe(0);
  const p = await detected();
  updateMemory(p.store, "user", { id: p.a.id, body: "Now different" });
  expect(() => reviewConflict(p.store, "user", { ...p.decision, action: "dismiss" })).toThrow(
    /changed/,
  );
  expect(reviewCounts(p.store).total).toBe(0);
});
it("does not reissue false alarms or let agents bypass a confirmed dispute", async () => {
  const { store, a, b, decision } = await detected();
  expect(() => reviewConflict(store, "summarizer", { ...decision, action: "dismiss" })).toThrow();
  expect(() =>
    reviewConflict(store, "user", { ...decision, reason: " ", action: "dismiss" }),
  ).toThrow();
  reviewConflict(store, "user", { ...decision, action: "confirm" });
  expect(() => mergeMemories(store, "codex", { keep: a.id, other: b.id })).toThrow(/conflict/);
  expect(() => forgetMemory(store, "codex", { id: b.id })).toThrow(/conflict/);
  await expect(
    saveMemory(store, "summarizer", {
      title: "Coffee",
      body: "C",
      links: [{ to: a.id, kind: "supersedes" }],
    }),
  ).rejects.toThrow(/conflict/);
  reviewConflict(store, "user", { ...decision, expected: "confirmed", action: "dismiss" });
  expect(await check(store, b.id)).toHaveLength(0);
  expect(reviewCounts(store).total).toBe(0);
  expect(getMemory(store.db, a.id)).toEqual(a);
  expect(getMemory(store.db, b.id)).toEqual(b);
});
it("confirmation creates one canonical link, leaves a dispute open and rejects stale decisions", async () => {
  const { store, a, b, decision } = await detected();
  reviewConflict(store, "user", { ...decision, action: "confirm" });
  expect(getBriefing(store, "codex")).toContain("disagrees with");
  expect(() =>
    unlinkMemories(store, "codex", { from: b.id, to: a.id, kind: "conflicts_with" }),
  ).toThrow();
  expect(() => reviewConflict(store, "user", { ...decision, action: "dismiss" })).toThrow(
    /changed/,
  );
  setUpkeep(store, false);
  expect(reviewCounts(store)).toMatchObject({ total: 1, alerts: 1 });
  reviewConflict(store, "codex", { ...decision, expected: "confirmed", action: "context" });
  expect(reviewHistory(store.db, b.id)).toHaveLength(2);
  expect(getBriefing(store, "codex")).not.toContain("disagrees with");
});
it.each(["replace", "merge"] as const)(
  "supports explicit %s with preserved history",
  async (action) => {
    const { store, a, b, decision } = await detected();
    reviewConflict(store, "user", {
      ...decision,
      action,
      keep: a.id,
      ...(action === "merge" ? { body: "combined" } : {}),
    });
    expect(reviewCounts(store).total).toBe(0);
    expect(listVersions(store.db, b.id)[0]?.body).toBe(b.body);
    expect(getMemory(store.db, b.id)?.archived).toBe(action === "merge");
    expect(getMemory(store.db, a.id)?.body).toBe(action === "merge" ? "combined" : a.body);
    expect(
      (await searchMemory(store, "user", { query: "Backups" })).some((h) => h.id === b.id),
    ).toBe(false);
  },
);
it("skips superseded and archived claims, and results that arrive after upkeep is off", async () => {
  const { store, a, b } = await pair();
  linkMemories(store, "user", { from: b.id, to: a.id, kind: "supersedes" });
  expect(await check(store, a.id)).toHaveLength(0);
  expect(await check(store, b.id)).toHaveLength(0);
  forgetMemory(store, "user", { id: b.id });
  expect(await check(store, a.id)).toHaveLength(0);
  restoreMemory(store, "user", { id: b.id });
  unlinkMemories(store, "user", { from: b.id, to: a.id, kind: "supersedes" });
  await embedMemory(store, { memoryId: b.id });
  const late = fakeAsk((input) => {
    setUpkeep(store, false);
    return verdicts("conflict")(input);
  });
  await checkConflicts(late.ask)(store, { memoryId: b.id });
  expect(late.calls).toHaveLength(1);
  expect(reviewCounts(store).total).toBe(0);
  expect(store.db.prepare("select count(*) from conflict_judged").pluck().get()).toBe(0);
});
it("a failed call leaves the job to the worker and never blocks writes", async () => {
  const { store, a } = await pair();
  const failing = fakeAsk({ kind: "failed", detail: "offline" });
  await expect(checkConflicts(failing.ask)(store, { memoryId: a.id })).rejects.toThrow(/failed/);
  const retryAt = new Date(Date.now() + 60_000);
  const waiting = fakeAsk({ kind: "not_ready", why: "limited", retryAt });
  expect(await checkConflicts(waiting.ask)(store, { memoryId: a.id })).toEqual({
    waitUntil: retryAt,
  });
  expect((await add(store, "Still works")).title).toBe("Still works");
  setUpkeep(store, false);
  expect(await check(store, a.id)).toHaveLength(0);
});
it("keeps the same decision on pin changes and updates alert importance without asking again", async () => {
  const { store, row, a, decision } = await detected();
  updateMemory(store, "user", { id: a.id, pinned: false });
  expect(reviewCounts(store).alerts).toBe(0);
  updateMemory(store, "codex", { id: a.id, pinned: true });
  expect(reviewCounts(store).alerts).toBe(1);
  reviewConflict(store, "user", { ...decision, action: "confirm" });
  expect(() => updateMemory(store, "codex", { id: a.id, body: "overwrite" })).toThrow(/conflict/);
  setUpkeep(store, false);
  updateMemory(store, "user", { id: a.id, pinned: false });
  expect(reviewPage(store, { offset: 0 })?.row).toMatchObject({ id: row.id, state: "confirmed" });
  reviewConflict(store, "user", { ...decision, expected: "confirmed", action: "dismiss" });
  setUpkeep(store, true);
  updateMemory(store, "user", { id: a.id, pinned: true });
  expect(await check(store, a.id)).toHaveLength(0);
});
it.each(["replace", "merge"] as const)(
  "allows an approved %s in a three-way dispute",
  async (action) => {
    const { store, a, b, decision } = await detected();
    const c = await add(store, "Third claim");
    await embedMemory(store, { memoryId: c.id });
    await check(store, c.id);
    expect(reviewCounts(store).total).toBe(3);
    reviewConflict(store, "user", { ...decision, action: "confirm" });
    const confirmed = { ...decision, expected: "confirmed" } as const;
    expect(() =>
      reviewConflict(store, "codex", { ...confirmed, keep: a.id, action: "merge" }),
    ).toThrow(/combined/);
    reviewConflict(store, "codex", {
      ...confirmed,
      action,
      keep: a.id,
      ...(action === "merge" ? { body: "Merged text" } : {}),
    });
    expect(reviewWarnings(store.db, [b.id])).toHaveLength(0);
    if (action === "replace") {
      expect(reviewCounts(store).total).toBe(1);
      unlinkMemories(store, "user", { from: a.id, to: b.id, kind: "supersedes" });
      await check(store, b.id);
      expect(reviewCounts(store).total).toBe(3);
      expect(reviewHistory(store.db, b.id)).toHaveLength(2);
    }
  },
);
it("waits for a vector, coalesces rapid edits and never compares a stale one", async () => {
  const { store, a } = await pair();
  for (let i = 0; i < 15; i++) updateMemory(store, "user", { id: a.id, body: `Change ${i}` });
  expect(queued(store)).toBe(2);
  setEmbedderForTests(async () => {
    throw Error("transient");
  });
  await expect(embedMemory(store, { memoryId: a.id })).rejects.toThrow();
  const none = fakeAsk(ok({ pairs: [] }));
  await drain({ store, handlers: { check_conflicts: checkConflicts(none.ask) } });
  expect(none.calls).toHaveLength(0);
  setEmbedderForTests(conceptEmbedder);
  await embedMemory(store, { memoryId: a.id });
  expect(queued(store)).toBe(1);
  expect(await check(store, a.id)).toHaveLength(2);
});
it("marks every disputed claim even when details are capped, including decisions in a briefing", async () => {
  const store = freshStore();
  setEmbedderForTests(conceptEmbedder);
  setUpkeep(store, true);
  const project = createProject(store, "user", { name: "Library" }).id;
  for (let i = 0; i < 8; i++) {
    saved(
      await saveMemory(store, "user", {
        title: `Memory ${i}`,
        body: "Backups",
        kind: "decision",
        project,
        pinned: i % 2 === 0,
        force: true,
      }),
    );
  }
  await drain({ store, handlers: { embed_memory: embedMemory } });
  const fake = fakeAsk(verdicts("conflict"));
  await drain({ store, handlers: { check_conflicts: checkConflicts(fake.ask) } });
  expect(fake.calls).toHaveLength(2);
  const ids = store.db.prepare("select id from conflict_review").pluck().all() as string[];
  expect(ids).toHaveLength(28);
  for (const id of ids)
    reviewConflict(store, "user", { id, expected: "possible", action: "confirm" });
  const hits = await searchMemory(store, "codex", { query: "Backups", project });
  expect(hits).toHaveLength(8);
  for (const hit of hits) expect(hit).toMatchObject({ disputed: true });
  for (const hit of getProject(store, "codex", { project }).pinned)
    expect(hit).toMatchObject({ disputed: true });
  expect(getBriefing(store, "codex", { project }).match(/disputed —/g)?.length).toBeGreaterThan(4);
  archiveProject(store, "user", { project });
  expect(reviewCounts(store).total).toBe(0);
  restoreProject(store, "user", { project });
  expect(reviewCounts(store).total).toBe(28);
});
it("keeps unversioned legacy claims reviewable and auditable", async () => {
  const { store, a } = await pair();
  store.db.prepare("delete from memory_version where memory_id=?").run(a.id);
  await check(store, a.id);
  const row = reviewPage(store, { offset: 0 })?.row;
  if (!row) throw Error("Legacy review missing");
  reviewConflict(store, "user", {
    id: row.id,
    expected: "possible",
    action: "dismiss",
    reason: "Legacy test",
  });
  expect(reviewHistory(store.db, a.id)[0]?.reason).toBe("Legacy test");
});

it.each([false, true])(
  "guards a folder link moving disputed memories (both in session: %s)",
  async (both) => {
    const { store, a, b, decision } = await detected();
    const { session, summary } = saveSessionSummary(store, "codex", {
      title: "Backups",
      summary: "Options",
    });
    const project = createProject(store, "user", { name: "Workspace" }).id;
    const path = store.dataDir;
    store.db.prepare("update session set cwd=? where id=?").run(path, session.id);
    const attach = store.db.prepare("update memory set session_id=? where id=?");
    attach.run(session.id, a.id);
    if (both) attach.run(session.id, b.id);
    reviewConflict(store, "user", { ...decision, action: "confirm" });
    expect(() => linkPath(store, "codex", { project, path })).toThrow(/conflict/);
    expect(getProject(store, "user", { project }).paths).toEqual([]);
    expect(getMemory(store.db, summary.id)?.projectId).toBeNull();
    expect(getMemory(store.db, a.id)?.projectId).toBeNull();
    expect(reviewPage(store, { offset: 0 })?.row.state).toBe("confirmed");
    expect(() => updateMemory(store, "codex", { id: a.id, body: "Overwrite" })).toThrow(/conflict/);
    expect(linkPath(store, "user", { project, path }).filedSessions).toBe(1);
    expect(getMemory(store.db, a.id)?.projectId).toBe(project);
    expect(getMemory(store.db, b.id)?.projectId).toBe(both ? project : null);
    expect(reviewCounts(store).total).toBe(0);
  },
);

it("keeps confirmed links while a project is hidden and invalidates both history views across clients", async () => {
  const store = freshStore();
  setEmbedderForTests(conceptEmbedder);
  const project = createProject(store, "user", { name: "Workspace" }).id;
  const a = await add(store, "A", project);
  const b = await add(store, "B", project);
  setUpkeep(store, true);
  await drain({ store, handlers: { embed_memory: embedMemory } });
  await check(store, a.id);
  const row = reviewPage(store, { offset: 0 })?.row;
  if (!row) throw Error("Missing review");
  const common = { id: row.id, reason: "Discussed with user" };
  reviewConflict(store, "user", { ...common, expected: "possible", action: "confirm" });
  archiveProject(store, "user", { project });
  expect(() => updateMemory(store, "codex", { id: a.id, body: "Overwrite" })).toThrow(/conflict/);
  expect(() => forgetMemory(store, "codex", { id: b.id })).toThrow(/conflict/);
  for (const kind of [undefined, "conflicts_with"] as const) {
    expect(() => unlinkMemories(store, "codex", { from: a.id, to: b.id, kind })).toThrow(
      /memory_review/,
    );
  }
  restoreProject(store, "user", { project });
  const other = openStore({ dataDir: store.dataDir });
  try {
    const cursor = store.db.prepare("select max(id) from change_log").pluck().get();
    reviewConflict(other, "codex", { ...common, expected: "confirmed", action: "context" });
    expect(
      store.db
        .prepare(
          "select distinct row_id from change_log where id>? and tbl='memory' order by row_id",
        )
        .pluck()
        .all(cursor),
    ).toEqual([a.id, b.id].sort());
  } finally {
    other.close();
  }
});

it("does not compare a failed approach with what was decided because of it", async () => {
  const { store, a, b } = await pair();
  updateMemory(store, "user", { id: b.id, failed: { why: "The keys leaked." } });
  await drain({ store, handlers: { embed_memory: embedMemory } });
  linkMemories(store, "user", { from: a.id, to: b.id, kind: "supports" });
  expect(await check(store, a.id)).toHaveLength(0);
  expect(await check(store, b.id)).toHaveLength(0);
  expect(reviewCounts(store).total).toBe(0);
});

it("names a failed approach as one among possible contradictions", async () => {
  const { store, a, b } = await pair();
  updateMemory(store, "user", { id: b.id, failed: { why: "The keys leaked." } });
  await drain({ store, handlers: { embed_memory: embedMemory } });
  await check(store, a.id);
  // An agent is told of a checkout review, never of an AI suggestion nobody confirmed.
  store.db.exec("update conflict_review set model='checkout'");
  expect(getBriefing(store, "codex", {})).toContain("Failed approach: Backups are not encrypted.");
});
