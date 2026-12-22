// Home's reads, and answering its question: the other note is archived and Undo puts everything back.
import { afterEach, expect, it } from "vitest";
import { setUpkeep } from "../src/ai/upkeep.js";
import { checkConflicts } from "../src/contradictions/handler.js";
import type { Verdict } from "../src/contradictions/judge.js";
import { getMemory } from "../src/db/memory-rows.js";
import type { Store } from "../src/db/open.js";
import { embedMemory } from "../src/embed/handlers.js";
import { setEmbedderForTests } from "../src/embed/model.js";
import { drain } from "../src/jobs/worker.js";
import { linkMemories } from "../src/ops/links.js";
import { forgetMemory, restoreMemory, saveMemory } from "../src/ops/memory.js";
import { archiveProject, createProject } from "../src/ops/projects.js";
import { reviewConflict, reviewCounts } from "../src/ops/reviews.js";
import { saveSessionSummary } from "../src/ops/sessions.js";
import { answerQuestion, homeFeed, homeQuestion, undoAnswer } from "../src/ops-app-only/home.js";
import { verdicts } from "./ai-replies.js";
import { fakeAsk } from "./fake-ask.js";
import { conceptEmbedder, freshStore, saved } from "./helpers.js";

afterEach(() => setEmbedderForTests(null));

const add = async (store: Store, title: string, project?: string) =>
  saved(
    await saveMemory(
      store,
      "codex",
      { title, body: `${title}\nMore about it.`, project, force: true },
      { vectorCheck: false },
    ),
  );
const reviews = (store: Store) =>
  store.db.prepare("select id,state from conflict_review order by id").all();
const links = (store: Store) =>
  store.db.prepare("select from_id,to_id,kind from link order by kind,from_id,to_id").all();

/** Three notes that all disagree, checked by a stand-in for the AI. */
async function disagreeing(verdict: Verdict = "conflict") {
  const store = freshStore();
  setEmbedderForTests(conceptEmbedder);
  setUpkeep(store, true);
  const a = await add(store, "Backups are encrypted.");
  const b = await add(store, "Backups are not encrypted.");
  const c = await add(store, "Backups are encrypted twice.");
  const fake = fakeAsk(verdicts(verdict));
  const work = () =>
    drain({
      store,
      handlers: { embed_memory: embedMemory, check_conflicts: checkConflicts(fake.ask) },
    });
  await work();
  return { store, a, b, c, work, fake };
}

it("sends notes only, newest first, and counts exactly those", async () => {
  const store = freshStore();
  const p = createProject(store, "user", { name: "Orion" });
  const hidden = createProject(store, "user", { name: "Hidden" });
  const first = await add(store, "First", p.id);
  const old = await add(store, "Old");
  const latest = await add(store, "Latest");
  forgetMemory(store, "user", { id: (await add(store, "Archived")).id });
  await add(store, "In a hidden project", hidden.id);
  archiveProject(store, "user", { project: hidden.id });
  saveSessionSummary(store, "codex", { title: "Session", summary: "A session." });
  linkMemories(store, "user", { from: latest.id, to: old.id, kind: "supersedes" });

  const feed = homeFeed(store, { since: "2020-01-01T00:00:00.000Z" });
  expect(feed.recent.map((m) => m.title)).toEqual(["Latest", "First"]);
  expect(feed.recent[1]).toMatchObject({ id: first.id, projectId: p.id, snippet: "First" });
  expect(feed.saved).toHaveLength(2);
  expect(homeFeed(store, { since: "2999-01-01T00:00:00.000Z" }).saved).toEqual([]);
});

it("asks one real disagreement, and skips what was put off", async () => {
  const { store } = await disagreeing();
  const asked: string[] = [];
  for (let page = homeQuestion(store, {}); page; page = homeQuestion(store, { skip: asked }))
    asked.push(page.row.id);
  expect(asked).toHaveLength(3);
  expect(new Set(asked).size).toBe(3);
});

it.each(["same", "replaced"] as const)("does not ask about notes that are only %s", async (v) => {
  const { store } = await disagreeing(v);
  expect(reviewCounts(store).total).toBeGreaterThan(0);
  expect(homeQuestion(store, {})).toBeNull();
});

it("archives the other note, and Undo brings back the note, the links and every question", async () => {
  const { store, work, fake } = await disagreeing();
  const page = homeQuestion(store, {});
  if (!page) throw Error("no question");
  const { a: keep, b: other } = page.row;
  // One question is confirmed, one about the same note is not, so both states must come back.
  reviewConflict(store, "user", { id: page.row.id, expected: "possible", action: "confirm" });
  const before = { reviews: reviews(store), links: links(store) };
  expect(before.reviews).toHaveLength(3);

  const undo = answerQuestion(store, { id: page.row.id, expected: "confirmed", keep });
  expect(undo.archived).toBe(other);
  expect(getMemory(store.db, other)?.archived).toBe(true);
  expect(getMemory(store.db, keep)?.archived).toBe(false);
  expect(links(store)).toEqual([{ from_id: keep, to_id: other, kind: "supersedes" }]);
  expect(reviewCounts(store).total).toBe(1);

  undoAnswer(store, undo);
  const calls = fake.calls.length;
  for (const settle of [async () => 0, work]) {
    await settle();
    expect(getMemory(store.db, other)?.archived).toBe(false);
    expect(reviews(store)).toEqual(before.reviews);
    expect(links(store)).toEqual(before.links);
  }
  // Nothing was sent to the AI again.
  expect(fake.calls.length).toBe(calls);
  // It can be answered again.
  expect(
    answerQuestion(store, { id: page.row.id, expected: "confirmed", keep: other }).archived,
  ).toBe(keep);
});

it("undoes an answer after the background work has run", async () => {
  const { store, work } = await disagreeing();
  const page = homeQuestion(store, {});
  if (!page) throw Error("no question");
  const before = reviews(store);
  const undo = answerQuestion(store, { id: page.row.id, expected: "possible", keep: page.row.b });
  await work();
  undoAnswer(store, undo);
  await work();
  expect(reviews(store)).toEqual(before);
});

it("keeps both notes when both are true, and asks again after Undo", async () => {
  const { store } = await disagreeing();
  const page = homeQuestion(store, {});
  if (!page) throw Error("no question");
  const { id, a, b } = page.row;
  const undo = answerQuestion(store, { id, expected: "possible", keep: null });
  expect(undo.archived).toBeNull();
  for (const note of [a, b]) expect(getMemory(store.db, note)?.archived).toBe(false);
  expect(homeQuestion(store, {})?.row.id).not.toBe(id);
  undoAnswer(store, undo);
  expect(reviewCounts(store).total).toBe(3);
});

it("refuses a stale answer and a stale Undo, and changes nothing", async () => {
  const { store } = await disagreeing();
  const page = homeQuestion(store, {});
  if (!page) throw Error("no question");
  const { id, a, b } = page.row;
  expect(() => answerQuestion(store, { id, expected: "confirmed", keep: a })).toThrow(/changed/);
  expect(() => answerQuestion(store, { id, expected: "possible", keep: "other" })).toThrow();
  expect(getMemory(store.db, b)?.archived).toBe(false);
  const undo = answerQuestion(store, { id, expected: "possible", keep: a });
  restoreMemory(store, "user", { id: b });
  expect(() => undoAnswer(store, undo)).toThrow(/changed again/);
});
