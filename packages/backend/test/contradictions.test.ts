import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, expect, it, vi } from "vitest";
import { checkConflicts, compareMemory, policy } from "../src/contradictions/handler.js";
import {
  cancelDownload,
  download,
  releaseModel,
  type Score,
  scorer,
} from "../src/contradictions/model.js";
import {
  configureDetector,
  detectorStatus,
  selectDetector,
} from "../src/contradictions/settings.js";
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
import { conceptEmbedder, freshStore, saved } from "./helpers.js";

afterEach(() => {
  setEmbedderForTests(null);
  vi.unstubAllGlobals();
});
const high: Score = async () => [0.999, 0.999];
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
  if (enabled) configureDetector(store, "multi");
  const [a, b] = await Promise.all([
    add(store, "Backups are encrypted.", undefined, "Storage", true),
    add(store, "Backups are not encrypted."),
  ]);
  await drain({ store, handlers: { embed_memory: embedMemory } });
  return { store, a, b };
}
async function detected() {
  const p = await pair();
  await compareMemory(p.store, p.a.id, "multi", high);
  const row = reviewPage(p.store, { offset: 0 })?.row;
  if (!row) throw Error("missing review");
  return { ...p, row, decision: { id: row.id, expected: row.state, reason: "user clarified" } };
}
it("automatically queues existing individual memories, resumes on reopen and prioritizes edits", async () => {
  const { store, a } = await pair(false);
  saveSessionSummary(store, "codex", { title: "Old options", summary: "We used to run offline." });
  expect(detectorStatus(store).queued).toBe(0);
  configureDetector(store, "multi");
  expect(detectorStatus(store).queued).toBe(2);
  const another = openStore({ dataDir: store.dataDir });
  try {
    updateMemory(another, "user", { id: a.id, body: "New claim" });
    const order = store.db
      .prepare("select priority from job where kind='check_conflicts' order by priority desc")
      .pluck()
      .all();
    expect(order).toEqual([4, 1]);
    configureDetector(another, "off");
    expect(detectorStatus(store).queued).toBe(0);
  } finally {
    another.close();
  }
});
it("filters projects, general, and session summaries before ranking, includes belt and different topics", async () => {
  const store = freshStore();
  setEmbedderForTests(conceptEmbedder);
  configureDetector(store, "multi");
  const p = createProject(store, "user", { name: "Orion" });
  const q = createProject(store, "user", { name: "Another" });
  for (let i = 0; i < 12; i++) await add(store, `unrelated ${i}`, q.id);
  const a = await add(store, "A", p.id, "Security");
  const b = await add(store, "B", p.id, "Product");
  const c = await add(store, "C", p.id);
  const general = await add(store, "D");
  saveSessionSummary(store, "codex", { title: "Context", summary: "A", project: p.id });
  await drain({ store, handlers: { embed_memory: embedMemory } });
  const score = vi.fn(high);
  await compareMemory(store, a.id, "multi", score);
  expect(score).toHaveBeenCalledTimes(2);
  expect(reviewWarnings(store.db, [a.id]).flatMap((r) => [r.a, r.b])).toEqual(
    expect.arrayContaining([b.id, c.id]),
  );
  expect(reviewWarnings(store.db, [general.id])).toHaveLength(0);
  expect(getBriefing(store, "codex", { project: q.id })).not.toContain("Possible contradictions");
  expect(getBriefing(store, "codex", { project: p.id })).toContain("Possible contradictions");
  expect(reviewCounts(store)).toMatchObject({ alerts: 0, total: 2 });
  updateMemory(store, "user", { id: a.id, project: q.id });
  expect(reviewCounts(store).total).toBe(0);
});
it("exposes asynchronous warnings once per result and captures an explicit agent decision", async () => {
  const { store, a, b } = await pair();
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
    await Promise.all([
      compareMemory(store, a.id, "multi", high),
      compareMemory(store, b.id, "multi", high),
    ]);
    expect(reviewCounts(store)).toMatchObject({ alerts: 1, total: 1 });
    const result = await call("memory_get", { id: b.id });
    expect(result.instruction).toMatch(/before relying/);
    expect(
      (await call("memory_search", { query: "Backups" })).filter(
        (x: { reviews?: unknown }) => x.reviews,
      ),
    ).toHaveLength(1);
    expect((await call("memory_list", {})).reviews).toHaveLength(1);
    expect(getBriefing(store, "codex")).toContain("before relying");
    await call("memory_review", {
      id: result.reviews[0].id,
      expected: "possible",
      action: "context",
      reason: "Separate environments",
    });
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
it("discards scores and actions if a competing edit wins, even when timestamps coincide", async () => {
  const { store, a, b } = await pair();
  await compareMemory(store, a.id, "multi", async () => {
    updateMemory(store, "user", { id: b.id, body: "Updated during inference" });
    return [0.999, 0.999];
  });
  expect(reviewCounts(store).total).toBe(0);
  const p = await detected();
  updateMemory(p.store, "user", { id: p.a.id, body: "Now different" });
  expect(() => reviewConflict(p.store, "codex", { ...p.decision, action: "dismiss" })).toThrow(
    /changed/,
  );
  expect(reviewCounts(p.store).total).toBe(0);
});
it("does not reissue false alarms or let agents bypass review via merge, supersession or archive", async () => {
  const { store, a, b, decision } = await detected();
  expect(() => reviewConflict(store, "summarizer", { ...decision, action: "dismiss" })).toThrow();
  expect(() =>
    reviewConflict(store, "user", { ...decision, reason: " ", action: "dismiss" }),
  ).toThrow();
  expect(() => mergeMemories(store, "codex", { keep: a.id, other: b.id })).toThrow(/conflict/);
  expect(() => forgetMemory(store, "codex", { id: b.id })).toThrow(/conflict/);
  await expect(
    saveMemory(store, "summarizer", {
      title: "Coffee",
      body: "C",
      links: [{ to: a.id, kind: "supersedes" }],
    }),
  ).rejects.toThrow(/conflict/);
  reviewConflict(store, "user", { ...decision, action: "dismiss" });
  await compareMemory(store, b.id, "multi", high);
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
  configureDetector(store, "off");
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
it("skips pinned superseded claims, archives and stale model results", async () => {
  const { store, a, b } = await pair();
  linkMemories(store, "user", { from: b.id, to: a.id, kind: "supersedes" });
  const score = vi.fn(high);
  await compareMemory(store, a.id, "multi", score);
  await compareMemory(store, b.id, "multi", score);
  forgetMemory(store, "user", { id: b.id });
  await compareMemory(store, a.id, "multi", score);
  expect(score).not.toHaveBeenCalled();
  restoreMemory(store, "user", { id: b.id });
  unlinkMemories(store, "user", { from: b.id, to: a.id, kind: "supersedes" });
  await compareMemory(store, b.id, "multi", async () => {
    configureDetector(store, "off");
    return [0.99, 0.99];
  });
  expect(reviewCounts(store).total).toBe(0);
});
it("separates uncertainty, agent warnings and strong notifications", () => {
  expect(policy("multi", [0.1, 0.1], 1).warn).toBe(false);
  expect(policy("multi", [0.7, 0.8], 1)).toMatchObject({ warn: true, strong: false });
  expect(policy("multi", [0.99, 0.99], 0.3).strong).toBe(false);
  expect(policy("small", [0.99, 0.94], 1).warn).toBe(false);
});
it("does not run English NLI on accented Vietnamese and avoids warnings for neutral pairs", async () => {
  const { store, a, b } = await pair();
  updateMemory(store, "user", { id: b.id, body: "Bản sao lưu được mã hóa." });
  await embedMemory(store, { memoryId: b.id });
  configureDetector(store, "small");
  const score = vi.fn(high);
  await compareMemory(store, a.id, "small", score);
  expect(score).not.toHaveBeenCalled();
  configureDetector(store, "multi");
  const neutral = vi.fn<Score>(async () => [0.01, 0.02]);
  await compareMemory(store, a.id, "multi", neutral);
  expect(neutral).toHaveBeenCalledTimes(1);
  expect(reviewCounts(store).total).toBe(0);
});
it("missing models pause inference without network fallback or blocking writes", async () => {
  const { store, a } = await pair();
  const network = vi.fn().mockRejectedValue(Error("offline"));
  vi.stubGlobal("fetch", network);
  expect(await checkConflicts(store, { memoryId: a.id })).toBe("wait");
  expect(network).not.toHaveBeenCalled();
  expect(detectorStatus(store).failed).toBe(true);
  await add(store, "Still works");
  await expect(selectDetector(store, { model: "multi" })).rejects.toThrow(/search model/);
  configureDetector(store, "off");
  expect(await checkConflicts(store, { memoryId: a.id })).toBe("done");
  expect((await add(store, "Off")).title).toBe("Off");
});
it.skipIf(!process.env.KEPLER_TEST_NLI_CACHE)(
  "runs both pinned local graphs with no network",
  async () => {
    const dir = process.env.KEPLER_TEST_NLI_CACHE as string;
    const network = vi.fn().mockRejectedValue(Error("offline"));
    vi.stubGlobal("fetch", network);
    try {
      for (const choice of ["small", "multi"] as const) {
        const score = await scorer(dir, choice);
        const results = await score("The app uses SQLite.", "The app does not use SQLite.");
        expect(results?.[0]).toBeGreaterThan(0.8);
        expect(await score("One ".repeat(1000), "Two")).toBeNull();
      }
      expect(network).not.toHaveBeenCalled();
    } finally {
      await releaseModel();
    }
  },
  120000,
);

it("keeps the same decision on pin changes and updates alert importance without rescoring", async () => {
  const { store, row, a, decision } = await detected();
  updateMemory(store, "user", { id: a.id, pinned: false });
  expect(reviewCounts(store).alerts).toBe(0);
  updateMemory(store, "codex", { id: a.id, pinned: true });
  expect(reviewCounts(store).alerts).toBe(1);
  expect(() => updateMemory(store, "codex", { id: a.id, body: "overwrite" })).toThrow(/conflict/);
  expect(() =>
    linkMemories(store, "codex", { from: row.a, to: row.b, kind: "conflicts_with" }),
  ).toThrow(/review/);
  reviewConflict(store, "user", { ...decision, action: "confirm" });
  configureDetector(store, "off");
  updateMemory(store, "user", { id: a.id, pinned: false });
  expect(reviewPage(store, { offset: 0 })?.row).toMatchObject({ id: row.id, state: "confirmed" });
  reviewConflict(store, "user", { ...decision, expected: "confirmed", action: "dismiss" });
  configureDetector(store, "multi");
  updateMemory(store, "user", { id: a.id, pinned: true });
  const score = vi.fn(high);
  await compareMemory(store, a.id, "multi", score);
  expect(score).not.toHaveBeenCalled();
});
it.each(["replace", "merge"] as const)(
  "allows an approved %s in a three-way dispute",
  async (action) => {
    const { store, a, b, decision } = await detected();
    const c = await add(store, "Third claim");
    await embedMemory(store, { memoryId: c.id });
    await compareMemory(store, c.id, "multi", high);
    expect(reviewCounts(store).total).toBe(3);
    expect(() =>
      reviewConflict(store, "codex", { ...decision, keep: a.id, action: "merge" }),
    ).toThrow(/combined/);
    reviewConflict(store, "codex", {
      ...decision,
      action,
      keep: a.id,
      ...(action === "merge" ? { body: "Merged text" } : {}),
    });
    expect(reviewWarnings(store.db, [b.id])).toHaveLength(0);
    if (action === "replace") {
      expect(reviewCounts(store).total).toBe(1);
      unlinkMemories(store, "user", { from: a.id, to: b.id, kind: "supersedes" });
      await compareMemory(store, b.id, "multi", high);
      expect(reviewCounts(store).total).toBe(3);
      expect(reviewHistory(store.db, b.id)).toHaveLength(1);
    }
  },
);
it("recovers when an embed fails, coalesces rapid edits and avoids stale vectors", async () => {
  const { store, a, b } = await pair();
  for (let i = 0; i < 15; i++) updateMemory(store, "user", { id: a.id, body: `Change ${i}` });
  expect(detectorStatus(store).queued).toBe(2);
  const score = vi.fn(high);
  setEmbedderForTests(async () => {
    throw Error("transient");
  });
  await expect(embedMemory(store, { memoryId: a.id })).rejects.toThrow();
  await drain({
    store,
    handlers: {
      check_conflicts: async (s, p) => {
        await compareMemory(s, (p as { memoryId: string }).memoryId, "multi", score);
        return "done";
      },
    },
  });
  expect(score).not.toHaveBeenCalled();
  setEmbedderForTests(conceptEmbedder);
  await embedMemory(store, { memoryId: a.id });
  expect(detectorStatus(store).queued).toBe(1);
  await compareMemory(store, b.id, "multi", score);
  expect(score).toHaveBeenCalledTimes(1);
});
it("marks every disputed claim even when details are capped, including decisions in a briefing", async () => {
  const store = freshStore();
  setEmbedderForTests(conceptEmbedder);
  configureDetector(store, "multi");
  const project = createProject(store, "user", { name: "Library" }).id;
  const ids: string[] = [];
  for (let i = 0; i < 8; i++) {
    const hit = saved(
      await saveMemory(store, "user", {
        title: `Memory ${i}`,
        body: "Backups",
        kind: "decision",
        project,
        pinned: i % 2 === 0,
        force: true,
      }),
    );
    ids.push(hit.id);
  }
  await drain({ store, handlers: { embed_memory: embedMemory } });
  for (const id of ids) await compareMemory(store, id, "multi", high);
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
  await compareMemory(store, a.id, "multi", high);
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
it("cancels verification and recovers from failed downloads without switching models", async () => {
  const store = freshStore();
  const network = vi.fn().mockRejectedValue(Error("offline"));
  vi.stubGlobal("fetch", network);
  const downloading = download(store.dataDir, "small");
  cancelDownload(store.dataDir);
  await expect(downloading).rejects.toThrow(/cancelled/);
  expect(network).not.toHaveBeenCalled();
  await expect(download(store.dataDir, "multi")).rejects.toThrow(/verify/);
  expect(detectorStatus(store)).toMatchObject({ running: false, model: "off" });
  expect((await add(store, "Normal save")).title).toBe("Normal save");
});

// Optional, offline timing probe. A second connection writes during real bidirectional CPU scoring.
it.skipIf(!process.env.KEPLER_NLI_TIMINGS)(
  "measures ordinary saves during a populated background scan",
  async () => {
    const cache = process.env.KEPLER_TEST_NLI_CACHE as string;
    const store = freshStore();
    setEmbedderForTests(conceptEmbedder);
    const ids: string[] = [];
    for (let i = 0; i < 512; i++)
      ids.push((await add(store, `Release ${i} allows offline use.`)).id);
    await drain({ store, handlers: { embed_memory: embedMemory } });
    const writer = openStore({ dataDir: store.dataDir });
    const measure = async (prefix: string) => {
      const ms = [];
      for (let i = 0; i < 40; i++) {
        const start = performance.now();
        saved(
          await saveMemory(
            writer,
            "user",
            { title: `${prefix} ${i}`, body: "Ordinary note" },
            { vectorCheck: false },
          ),
        );
        ms.push(performance.now() - start);
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      ms.sort((a, b) => a - b);
      return { median: ms[19], p95: ms[37] };
    };
    try {
      const off = await measure("Before");
      configureDetector(store, "multi");
      const run = await scorer(cache, "multi");
      let comparisons = 0;
      const scan = async () => {
        for (const id of ids.slice(0, 4))
          await compareMemory(store, id, "multi", async (a, b) => {
            comparisons++;
            return run(a, b);
          });
      };
      const start = performance.now();
      const [, on] = await Promise.all([scan(), measure("During")]);
      const result = JSON.stringify({ off, on, comparisons, elapsed: performance.now() - start });
      console.log(result);
      expect(comparisons).toBeGreaterThan(0);
    } finally {
      writer.close();
      await releaseModel();
    }
  },
  180000,
);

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
  configureDetector(store, "multi");
  await drain({ store, handlers: { embed_memory: embedMemory } });
  await compareMemory(store, a.id, "multi", high);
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
  const score = vi.fn(high);
  await compareMemory(store, a.id, "multi", score);
  expect(score).not.toHaveBeenCalled();
  expect(reviewCounts(store).total).toBe(0);
});

it("names a failed approach as one among possible contradictions", async () => {
  const { store, a, b } = await pair();
  updateMemory(store, "user", { id: b.id, failed: { why: "The keys leaked." } });
  await drain({ store, handlers: { embed_memory: embedMemory } });
  await compareMemory(store, a.id, "multi", high);
  expect(getBriefing(store, "codex", {})).toContain("Failed approach: Backups are not encrypted.");
});
