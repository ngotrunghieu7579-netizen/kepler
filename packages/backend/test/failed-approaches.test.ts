// Failed approaches (issue #60): docs/specs/2026-12-22-failed-approaches-design.md.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildBriefing } from "../src/briefing/briefing.js";
import { buildSinceNote } from "../src/briefing/since.js";
import type { Store } from "../src/db/open.js";
import { embedHandlers } from "../src/embed/handlers.js";
import { setEmbedderForTests } from "../src/embed/model.js";
import { change, create } from "../src/handoffs/core.js";
import { drain } from "../src/jobs/worker.js";
import { ALL_TOOLS, INSTRUCTIONS } from "../src/mcp/server.js";
import { handoffTools } from "../src/mcp/tools/handoffs.js";
import { knowledge } from "../src/ops/knowledge.js";
import { linkMemories, mergeMemories } from "../src/ops/links.js";
import {
  browseMemories,
  forgetMemory,
  getMemoryDetail,
  listMemoryRows,
  memoryHistory,
  restoreMemory,
  restoreMemoryVersion,
  type SaveMemoryInput,
  saveMemory,
  updateMemories,
  updateMemory,
} from "../src/ops/memory.js";
import { archiveProject, createProject } from "../src/ops/projects.js";
import { searchMemory } from "../src/ops/search.js";
import { saveSessionSummary } from "../src/ops/sessions.js";
import { memoryTrace } from "../src/ops/trace.js";
import { exportEverything } from "../src/ops-app-only/export.js";
import { summarizeHandler } from "../src/summarize/handler.js";
import { fakeAsk, ok } from "./fake-ask.js";
import { conceptEmbedder, freshDataDir, freshStore, saved } from "./helpers.js";
import { answer, facts, memory, seed, setup } from "./summary-helpers.js";

const save = async (
  store: Store,
  title: string,
  body: string,
  extra: Partial<SaveMemoryInput> = {},
) => saved(await saveMemory(store, "claude-code", { title, body, ...extra }));

const links = (store: Store) =>
  store.db.prepare("select from_id, to_id, kind from link order by rowid").all();

const embedAll = (store: Store) => drain({ store, handlers: embedHandlers });

afterEach(() => setEmbedderForTests(null));

describe("recording a failed approach", () => {
  it("marks a memory and links the decision to it, never the other way round", async () => {
    const store = freshStore();
    const decision = await save(store, "Use a queue", "Jobs go through it.", { kind: "decision" });
    const failure = await save(store, "Cron jobs", "Ran the export from cron.", {
      failed: { why: "Two runs overlapped.", decision: decision.id },
    });
    expect(failure.failedWhy).toBe("Two runs overlapped.");
    expect(decision).not.toHaveProperty("failedWhy");
    expect(links(store)).toEqual([{ from_id: decision.id, to_id: failure.id, kind: "supports" }]);
    expect(memoryHistory(store, "user", { id: failure.id })[0]?.failedWhy).toBe(
      "Two runs overlapped.",
    );
    expect(getMemoryDetail(store, "user", { id: failure.id })).toMatchObject({
      memory: { failedWhy: "Two runs overlapped." },
      failedApproach: {
        why: "Two runs overlapped.",
        decisions: [{ id: decision.id, title: "Use a queue" }],
      },
    });
    expect(getMemoryDetail(store, "user", { id: decision.id })).not.toHaveProperty(
      "failedApproach",
    );
    // From the decision's side the link says what is at the other end.
    expect(getMemoryDetail(store, "user", { id: decision.id }).links).toMatchObject([
      { id: failure.id, kind: "supports", failed: true },
    ]);
    expect(getMemoryDetail(store, "user", { id: failure.id }).links[0]).not.toHaveProperty(
      "failed",
    );
  });

  it("refuses a decision that is missing, archived or not a decision, and saves nothing", async () => {
    const store = freshStore();
    const note = await save(store, "A note", "Plain.");
    const old = await save(store, "Old decision", "Gone.", { kind: "decision" });
    forgetMemory(store, "user", { id: old.id });
    for (const decision of ["nope", note.id, old.id])
      await expect(
        save(store, "Cron jobs", "Tried cron.", { failed: { why: "Overlap.", decision } }),
      ).rejects.toThrow(/live decision/);
    expect(store.db.prepare("select count(*) from memory").pluck().get()).toBe(2);
    const failure = await save(store, "Cron jobs", "Tried cron.");
    expect(() =>
      updateMemory(store, "user", { id: failure.id, failed: { why: "x", decision: note.id } }),
    ).toThrow(/live decision/);
    const self = await save(store, "Self", "Decides itself.", { kind: "decision" });
    expect(() =>
      updateMemory(store, "user", { id: self.id, failed: { why: "x", decision: self.id } }),
    ).toThrow(/itself/);
    expect(memoryHistory(store, "user", { id: self.id })).toHaveLength(1);
  });

  it("adds, keeps, links later and removes the marker, one version for each real change", async () => {
    const store = freshStore();
    const m = await save(store, "Cron jobs", "Tried cron.");
    const versions = () => memoryHistory(store, "user", { id: m.id }).map((v) => v.failedWhy);
    expect(updateMemory(store, "codex", { id: m.id, failed: { why: "Overlap." } }).failedWhy).toBe(
      "Overlap.",
    );
    // An edit that says nothing about it leaves it alone, as every desktop edit does.
    expect(updateMemory(store, "user", { id: m.id, body: "Tried cron twice." }).failedWhy).toBe(
      "Overlap.",
    );
    updateMemory(store, "codex", { id: m.id, failed: { why: "Overlap." } });
    const decision = await save(store, "Use a queue", "Later.", { kind: "decision" });
    updateMemory(store, "codex", {
      id: m.id,
      failed: { why: "Overlap.", decision: decision.id },
    });
    expect(links(store)).toEqual([{ from_id: decision.id, to_id: m.id, kind: "supports" }]);
    expect(versions()).toEqual([undefined, "Overlap.", "Overlap."]);
    expect(updateMemory(store, "codex", { id: m.id, failed: null })).not.toHaveProperty(
      "failedWhy",
    );
    expect(versions()).toEqual([undefined, "Overlap.", "Overlap.", undefined]);
  });

  it("restores the marker, or its absence, with a version", async () => {
    const store = freshStore();
    const m = await save(store, "Cron jobs", "Tried cron.", { failed: { why: "Overlap." } });
    updateMemory(store, "user", { id: m.id, failed: null });
    expect(restoreMemoryVersion(store, "user", { id: m.id, version: 1 }).failedWhy).toBe(
      "Overlap.",
    );
    expect(restoreMemoryVersion(store, "user", { id: m.id, version: 2 }).failedWhy).toBeUndefined();
  });

  it("refuses a session summary and a blank reason", async () => {
    const store = freshStore();
    saveSessionSummary(store, "codex", { title: "Chat", summary: "We talked." });
    const id = store.db.prepare("select id from memory").pluck().get() as string;
    expect(() => updateMemory(store, "codex", { id, failed: { why: "No." } })).toThrow(
      /session summary/,
    );
    await expect(save(store, "T", "B", { failed: { why: "  " } })).rejects.toThrow();
  });

  it("is not something the bulk edit or the summarizer can set", async () => {
    const store = freshStore();
    const m = await save(store, "Cron jobs", "Tried cron.");
    expect(() =>
      updateMemories(store, "codex", { ids: [m.id], failed: { why: "x" } } as never),
    ).toThrow(/Nothing to change/);
    // The reply's shape has no such field, so one the model adds is dropped.
    const s = setup();
    const id = seed(s);
    const reply = answer("Talk.", [memory("Sneaky", { failed: { why: "x" } })]);
    const handler = summarizeHandler({ ask: fakeAsk(ok(reply)).ask });
    expect(await handler(s.store, { sessionId: id })).toBe("done");
    expect(facts(s)).toEqual([expect.objectContaining({ title: "Sneaky", failed_why: null })]);
  });

  it("shows in every list row", async () => {
    const store = freshStore();
    await save(store, "Cron jobs", "Tried cron.", { failed: { why: "Overlap." } });
    await save(store, "Plain", "Nothing special.");
    expect(listMemoryRows(store, "user").map((r) => r.failedWhy)).toEqual([undefined, "Overlap."]);
    expect(browseMemories(store, "codex", {}).memories.map((r) => r.failedWhy)).toEqual([
      undefined,
      "Overlap.",
    ]);
  });

  it("goes into the Markdown and JSON export", async () => {
    const store = freshStore();
    const cron = await save(store, "Cron jobs", "Tried cron.", { failed: { why: 'Said "no".' } });
    await save(store, "Plain", "Nothing special.");
    const dir = freshDataDir();
    exportEverything(store, { dir });
    const file = (start: string) =>
      readFileSync(join(dir, readdirSync(dir).find((f) => f.startsWith(start)) as string), "utf8");
    expect(file("cron-jobs")).toContain('failed_why: "Said \\"no\\"."\n');
    expect(file("plain")).not.toContain("failed_why");
    const { memories } = JSON.parse(file("kepler-export"));
    // Tied timestamps are sorted by ID, which can put Plain first.
    expect(memories.find((m: { id: string }) => m.id === cron.id)).toMatchObject({
      failed_why: 'Said "no".',
      versions: [{ failed_why: 'Said "no".' }],
    });
  });
});

describe("merging", () => {
  it("keeps the other's marker when the kept memory has none", async () => {
    const store = freshStore();
    const a = await save(store, "Cron", "Tried cron.");
    const b = await save(store, "Cron jobs", "Cron again.", { failed: { why: "Overlap." } });
    expect(mergeMemories(store, "user", { keep: a.id, other: b.id }).failedWhy).toBe("Overlap.");
    const c = await save(store, "Cron tasks", "Third.", { failed: { why: "Something else." } });
    expect(mergeMemories(store, "user", { keep: a.id, other: c.id }).failedWhy).toBe("Overlap.");
  });

  it("does not bring back an archived marker", async () => {
    const store = freshStore();
    const a = await save(store, "Cron", "Tried cron.");
    const b = await save(store, "Cron jobs", "Cron again.", { failed: { why: "Overlap." } });
    forgetMemory(store, "user", { id: b.id, reason: "Fixed upstream" });
    expect(mergeMemories(store, "user", { keep: a.id, other: b.id })).not.toHaveProperty(
      "failedWhy",
    );
  });
});

describe("review findings", () => {
  const failed = { why: "Two runs overlapped." };

  it("merging a failure into a decision, or after a review, does not mark the kept memory", async () => {
    const store = freshStore();
    const decision = await save(store, "Use a queue", "Queue.", { kind: "decision" });
    const cron = await save(store, "Use cron", "Cron.", { failed });
    expect(mergeMemories(store, "user", { keep: decision.id, other: cron.id })).not.toHaveProperty(
      "failedWhy",
    );
    const note = await save(store, "Queue note", "A.");
    const cron2 = await save(store, "Cron note", "B.", { failed });
    expect(
      mergeMemories(store, "user", { keep: note.id, other: cron2.id }, true),
    ).not.toHaveProperty("failedWhy");
  });

  it("names a failure as one in conflicts and replacements", async () => {
    const store = freshStore();
    const claim = await save(store, "Keep sessions in memory", "Sessions live in memory.");
    const redis = await save(store, "Cache sessions in Redis", "Use Redis.", { failed });
    linkMemories(store, "user", { from: claim.id, to: redis.id, kind: "conflicts_with" });
    const hits = await searchMemory(store, "user", { query: "sessions memory" });
    expect(hits.find((h) => h.id === claim.id)?.conflictsWith?.[0]).toMatchObject({
      title: "Failed approach: Cache sessions in Redis",
      snippet: "Why it failed: Two runs overlapped.",
    });
    expect(buildBriefing(store, {})).toContain("Failed approach: Cache sessions in Redis");

    const old = await save(store, "Export schedule", "Midnight export.", { pinned: true });
    const cron = await save(store, "Export from cron", "Cron.", { failed });
    linkMemories(store, "user", { from: cron.id, to: old.id, kind: "supersedes" });
    const replaced = await searchMemory(store, "user", { query: "midnight export" });
    expect(replaced.find((h) => h.id === old.id)?.replacedBy?.title).toBe(
      "Failed approach: Export from cron",
    );
  });

  it("links and traces say when the failure at the other end is archived", async () => {
    const store = freshStore();
    const decision = await save(store, "Use a queue", "Queue.", { kind: "decision" });
    const cron = await save(store, "Use cron", "Cron.", {
      failed: { ...failed, decision: decision.id },
    });
    forgetMemory(store, "user", { id: cron.id, reason: "Fixed in v2" });
    expect(getMemoryDetail(store, "user", { id: decision.id }).links[0]?.failed).toBe("archived");
    expect(memoryTrace(store, "user", { id: decision.id }).references?.[0]?.failed).toBe(
      "archived",
    );
  });
});

describe("searching", () => {
  it("finds it by the error text and says why it failed and what was decided", async () => {
    const store = freshStore();
    const decision = await save(store, "Use a queue", "Later.", { kind: "decision" });
    const gone = await save(store, "Use a lock file", "Before.", { kind: "decision" });
    const fact = await save(store, "Scheduler facts", "Not a decision.");
    const m = await save(store, "Cron jobs", "Ran the export from cron.", {
      failed: { why: "The second run stopped with EBUSY.", decision: decision.id },
    });
    for (const from of [gone.id, fact.id])
      linkMemories(store, "user", { from, to: m.id, kind: "supports" });
    forgetMemory(store, "user", { id: gone.id });
    const [hit, ...rest] = await searchMemory(store, "codex", { query: "EBUSY" });
    expect(rest).toEqual([]);
    expect(hit).toMatchObject({ type: "memory", id: m.id });
    expect(hit?.snippet).toContain("[EBUSY]");
    expect(hit?.failedApproach).toEqual({
      why: "The second run stopped with EBUSY.",
      decisions: [{ id: decision.id, title: "Use a queue" }],
    });
    const [plain] = await searchMemory(store, "codex", { query: "scheduler" });
    expect(plain).not.toHaveProperty("failedApproach");
  });

  it("finds words inside a reason written without spaces", async () => {
    const store = freshStore();
    const m = await save(store, "Cron jobs", "Tried cron.", {
      failed: { why: "東京で同期が失敗した" },
    });
    const [hit] = await searchMemory(store, "codex", { query: "同期" });
    expect(hit?.id).toBe(m.id);
    expect(hit?.snippet).toContain("[同期]");
  });

  it("finds it by meaning, whether the words are in what was tried or in why it failed", async () => {
    setEmbedderForTests(conceptEmbedder);
    const store = freshStore();
    const tried = await save(store, "Morning espresso", "Two shots.", {
      failed: { why: "No sleep." },
    });
    const reason = await save(store, "Zoo night tour", "Booked it.", {
      failed: { why: "A tiger escaped." },
    });
    await embedAll(store);
    // No word, and no beginning of a word, is shared: a keyword search alone finds nothing.
    setEmbedderForTests(null);
    expect(await searchMemory(store, "codex", { query: "caffeine" })).toEqual([]);
    expect(await searchMemory(store, "codex", { query: "feline" })).toEqual([]);
    setEmbedderForTests(conceptEmbedder);
    expect((await searchMemory(store, "codex", { query: "caffeine" })).map((h) => h.id)).toEqual([
      tried.id,
    ]);
    const [hit] = await searchMemory(store, "codex", { query: "feline" });
    expect(hit).toMatchObject({ id: reason.id, failedApproach: { why: "A tiger escaped." } });
    // A new reason replaces the old vector.
    updateMemory(store, "codex", { id: reason.id, failed: { why: "It was closed." } });
    await embedAll(store);
    expect(await searchMemory(store, "codex", { query: "feline" })).toEqual([]);
  });

  it("embeds the same text on save and in the background, so the duplicate check compares like with like", async () => {
    const texts: string[] = [];
    setEmbedderForTests(async (dir, input) => {
      texts.push(...input);
      return conceptEmbedder(dir, input);
    });
    const store = freshStore();
    await save(store, "Cron jobs", "Tried cron.", { failed: { why: "Overlap." } });
    await embedAll(store);
    expect(texts).toEqual(["Cron jobs\nOverlap.\nTried cron.", "Cron jobs\nOverlap.\nTried cron."]);
  });

  it("archiving ends it and keeps the reason; restoring brings it back", async () => {
    const store = freshStore();
    const m = await save(store, "Cron jobs", "Tried cron.", { failed: { why: "Overlap." } });
    forgetMemory(store, "codex", { id: m.id, reason: "Cron 5 locks its jobs" });
    // A later change to the archived memory is not why it was archived.
    updateMemory(store, "codex", { id: m.id, body: "Tried cron 4.", reason: "Say which version" });
    expect(await searchMemory(store, "codex", { query: "cron" })).toEqual([]);
    const [hit] = await searchMemory(store, "codex", { query: "cron", include_archived: true });
    const ended = {
      why: "Overlap.",
      archived: true,
      archivedReason: "Cron 5 locks its jobs",
      decisions: [],
    };
    expect(hit?.failedApproach).toEqual(ended);
    expect(getMemoryDetail(store, "codex", { id: m.id })).toMatchObject({ failedApproach: ended });
    restoreMemory(store, "codex", { id: m.id });
    const [back] = await searchMemory(store, "codex", { query: "cron" });
    expect(back?.failedApproach).toEqual({ why: "Overlap.", decisions: [] });
    // Archived again with no reason given: the first reason must not be repeated.
    forgetMemory(store, "codex", { id: m.id });
    const [again] = await searchMemory(store, "codex", { query: "cron", include_archived: true });
    expect(again?.failedApproach).toEqual({ why: "Overlap.", archived: true, decisions: [] });
  });
});

describe("knowledge pages", () => {
  function pages() {
    const store = freshStore();
    const project = createProject(store, "user", { name: "Dispatch" }).id;
    return { store, project, read: () => knowledge(store, "user", { project }) };
  }

  it("does not flag a decision when the failure behind it no longer applies", async () => {
    const { store, project, read } = pages();
    const decision = await save(store, "Use a queue", "Jobs go through a queue.", {
      project,
      kind: "decision",
    });
    const failure = await save(store, "Cron jobs", "Ran the export from cron.", {
      project,
      failed: { why: "Two runs overlapped.", decision: decision.id },
    });
    linkMemories(store, "user", { from: decision.id, to: failure.id, kind: "depends_on" });
    updateMemory(store, "user", {
      id: failure.id,
      body: "Ran the import from cron.",
      change: "evolution",
      reason: "It was the import",
    });
    linkMemories(store, "user", { from: decision.id, to: failure.id, kind: "depends_on" });
    linkMemories(store, "user", { from: decision.id, to: failure.id, kind: "supports" });
    expect(read().review.total).toBe(0);
    forgetMemory(store, "user", { id: failure.id, reason: "Cron 5 locks its jobs" });
    const view = read();
    expect(view.review.items).toEqual([]);
    expect(view.impacts.items).toEqual([]);
    expect(view.records.items).toMatchObject([{ id: decision.id, status: "current" }]);
    expect(view.connections.items).toEqual([]);
    expect(JSON.stringify({ ...view, membership: null })).not.toContain(failure.id);
    // The desktop filters its own list by this, and that list is where it can be restored.
    expect(view.membership?.map((m) => m.id)).toContain(failure.id);
    restoreMemory(store, "user", { id: failure.id });
    expect(read().records.total).toBe(2);
  });

  it("still flags a decision whose ordinary evidence is archived", async () => {
    const { store, project, read } = pages();
    const fact = await save(store, "Load", "Ten jobs a second.", { project });
    await save(store, "Use a queue", "Jobs go through a queue.", {
      project,
      kind: "decision",
      links: [{ to: fact.id, kind: "supports" }],
    });
    forgetMemory(store, "user", { id: fact.id });
    expect(read().review.items[0]?.reason).toBe("Supporting memory is archived");
  });

  it("shows a live failure as ruled out and never as a fact, subject or event", async () => {
    const { store, project, read } = pages();
    const decision = await save(store, "Use JobQueue", "JobQueue runs every export.", {
      project,
      kind: "decision",
    });
    const failure = await save(store, "CronTab exports", "CronTab runs every export nightly.", {
      project,
      kind: "event",
      failed: { why: "Two runs overlapped.", decision: decision.id },
    });
    await save(store, "CronTab host", "CronTab lives on the build machine.", { project });
    const view = read();
    const said = view.facets.flatMap((f) =>
      f.statements.filter((s) => s.sources.some((m) => m.id === failure.id)),
    );
    expect(said.map((s) => s.text)).toEqual([
      "Ruled out: CronTab exports. Why it failed: Two runs overlapped.",
    ]);
    expect(view.records.items.find((r) => r.id === failure.id)?.failedWhy).toBe(
      "Two runs overlapped.",
    );
    expect(view.timeline.items.map((e) => e.id)).not.toContain(failure.id);
    expect(JSON.stringify(view.briefs)).not.toContain(failure.id);
    // It is not evidence for the decision, and a list of connections says what it is.
    expect(view.facets.flatMap((f) => f.statements).some((s) => s.context)).toBe(false);
    expect(view.connections.items[0]?.target).toMatchObject({ failedWhy: "Two runs overlapped." });
    const focused = knowledge(store, "user", { project, subject: "overlapped" });
    expect(focused.facets[0]?.statements).toHaveLength(1);
  });

  it("does not ask to check a failure because it names an old approach", async () => {
    const { store, project, read } = pages();
    const engine = await save(store, "Scheduler", "CronTab-4 starts the jobs.", { project });
    const failure = await save(store, "Locking", "Added a lock around it.", {
      project,
      failed: { why: "CronTab-4 ignores the lock." },
    });
    const note = await save(store, "Host setup", "Install CronTab-4 first.", { project });
    updateMemory(store, "user", {
      id: engine.id,
      body: "JobQueue starts the jobs.",
      change: "evolution",
      reason: "Overlap",
    });
    const targets = read().impacts.items.map((e) => e.target.id);
    expect(targets).toContain(note.id);
    expect(targets).not.toContain(failure.id);
  });
});

describe("briefings", () => {
  it("label a failure and lead with why it failed", async () => {
    const store = freshStore();
    const project = createProject(store, "user", { name: "Dispatch" }).id;
    const m = await save(store, "Cron jobs", "Ran the export from cron.", {
      project,
      kind: "decision",
      failed: { why: "Two runs overlapped.\nSee the log." },
    });
    const line = `- Failed approach: Cron jobs (id ${m.id}): Why it failed: Two runs overlapped.`;
    expect(buildBriefing(store, { projectId: project })).toContain(`${line}\n`);
    const since = () => buildSinceNote(store, { projectId: project, since: "2026-01-01" });
    expect(since()).toContain(`${line}\n`);
    forgetMemory(store, "user", { id: m.id });
    expect(buildBriefing(store, { projectId: project })).not.toContain(m.id);
    expect(since()).toBe("");
  });
});

describe("handoff pickup", () => {
  type Shown = { failedApproaches?: { id: string; title: string; why: string }[]; title: string };
  const pickUp = async (store: Store, id: string) =>
    (await handoffTools({}, () => "Test")
      .find((t) => t.name === "handoff_get")
      ?.op(store, "codex", { id })) as Shown;
  const context = (store: Store) => ({
    store,
    hours: 24,
    client: "test",
    connection: "a",
    grants: [],
    allows: () => true,
  });
  const handoff = (store: Store, project: string | null, title: string, objective: string) =>
    create(context(store), {
      ...(project ? { project } : { general: true as const }),
      title,
      objective,
    }).id;
  const ids = (h: Shown) => h.failedApproaches?.map((f) => f.id);

  it("names no decision from another project", async () => {
    const store = freshStore();
    const mine = createProject(store, "user", { name: "Dispatch" }).id;
    const other = createProject(store, "user", { name: "Other" }).id;
    const secret = await save(store, "Secret plan", "Later.", { project: other, kind: "decision" });
    const failure = await save(store, "Nightly export from cron", "Ran it at midnight.", {
      project: mine,
      failed: { why: "Two runs overlapped.", decision: secret.id },
    });
    const picked = await pickUp(store, handoff(store, mine, "Nightly export from cron", "Fix it"));
    expect(picked.failedApproaches).toMatchObject([{ id: failure.id, decisions: [] }]);
  });

  it("shows matching live failures of that project only, and not one that shares a common word", async () => {
    const store = freshStore();
    const dispatch = createProject(store, "user", { name: "Dispatch" }).id;
    const other = createProject(store, "user", { name: "Other" }).id;
    const failed = { why: "Two runs overlapped." };
    const text = ["Nightly export from cron", "Ran it at midnight."] as const;
    const decision = await save(store, "Use a queue", "Later.", {
      project: dispatch,
      kind: "decision",
    });
    const mine = await save(store, ...text, {
      project: dispatch,
      failed: { ...failed, decision: decision.id },
    });
    await save(store, ...text, { project: other, failed });
    const general = await save(store, ...text, { failed });
    // Shares one word with the work, or only the project's name and everyday words.
    await save(store, "Export button colour", "Made it red.", { project: dispatch, failed });
    await save(store, "Dispatch should use new fonts", "x", { project: dispatch, failed });
    // The same words, but it did not fail.
    await save(store, "Nightly export schedule", "Midnight.", { project: dispatch });

    const work = [
      "Fix the nightly export",
      "Dispatch should use one export each night, not two",
    ] as const;
    const h = handoff(store, dispatch, ...work);
    expect(await pickUp(store, h)).toMatchObject({
      title: "Fix the nightly export",
      failedApproaches: [
        {
          id: mine.id,
          title: "Nightly export from cron",
          why: "Two runs overlapped.",
          decisions: [{ id: decision.id, title: "Use a queue" }],
        },
      ],
    });
    expect(ids(await pickUp(store, h))).toEqual([mine.id]);
    expect(ids(await pickUp(store, handoff(store, null, ...work)))).toEqual([general.id]);
    expect(await pickUp(store, handoff(store, dispatch, "Write the guide", "Explain setup")))
      .not //
      .toHaveProperty("failedApproaches");
    forgetMemory(store, "user", { id: mine.id });
    expect(await pickUp(store, h)).not.toHaveProperty("failedApproaches");
    restoreMemory(store, "user", { id: mine.id });
    expect(ids(await pickUp(store, h))).toEqual([mine.id]);
    archiveProject(store, "user", { project: dispatch });
    expect(await pickUp(store, h)).not.toHaveProperty("failedApproaches");
  });

  it("shows at most three, also when the objective is very long", async () => {
    const store = freshStore();
    for (const n of ["one", "two", "three", "four"])
      await save(store, `Nightly export attempt ${n}`, "x", { failed: { why: `Broke ${n}.` } });
    const long = `Repair the nightly export. ${"Background detail follows here. ".repeat(400)}`;
    expect(ids(await pickUp(store, handoff(store, null, "Exports", long)))).toHaveLength(3);
  });

  it("finds a failure by meaning behind hundreds of closer memories, and skips an unrelated one", async () => {
    setEmbedderForTests(conceptEmbedder);
    const store = freshStore();
    const failure = await save(store, "Morning espresso", "x", { failed: { why: "No sleep." } });
    await save(store, "Tiger enclosure", "x", { failed: { why: "Too small." } });
    for (let i = 0; i < 260; i++) await save(store, `Latte ${i}`, "Fine.", { force: true });
    await embedAll(store);
    const h = handoff(store, null, "Reduce caffeine", "Everyone gets less of it");
    expect(ids(await pickUp(store, h))).toEqual([failure.id]);
  });

  it("still returns the handoff when the search fails", async () => {
    const store = freshStore();
    await save(store, "Nightly export from cron", "x", { failed: { why: "Overlap." } });
    const h = handoff(store, null, "Fix the nightly export", "Nightly export");
    store.db.exec("alter table memory_fts rename to memory_fts_gone");
    const shown = await pickUp(store, h);
    expect(shown.title).toBe("Fix the nightly export");
    expect(shown).not.toHaveProperty("failedApproaches");
  });

  it("leaves saved handoffs and their revisions as they were", async () => {
    const store = freshStore();
    await save(store, "Nightly export from cron", "x", { failed: { why: "Overlap." } });
    const h = handoff(store, null, "Fix the nightly export", "Nightly export");
    await pickUp(store, h);
    change(context(store), "claim", { id: h, expected_version: 1 });
    const snapshots = store.db.prepare("select snapshot from handoff_revision").pluck().all();
    expect(JSON.stringify(snapshots)).not.toContain("failedApproaches");
  });
});

it("teaches agents when to search for, mark and end a failed approach", () => {
  expect(INSTRUCTIONS).toMatch(/failed/i);
  const tool = (name: string) => ALL_TOOLS.find((t) => t.name === name);
  for (const name of ["memory_save", "memory_update"])
    expect(tool(name)?.input.shape).toHaveProperty("failed");
  expect(tool("memory_update_many")?.input.shape).not.toHaveProperty("failed");
  expect(tool("memory_forget")?.description).toMatch(/failed approach/);
});
