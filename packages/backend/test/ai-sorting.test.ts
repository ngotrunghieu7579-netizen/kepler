// AI sorting: only loose memories, only sure answers, into sections that already exist, with an undo.
import { afterEach, describe, expect, it } from "vitest";
import type { AskInput } from "../src/ai/types.js";
import { setUpkeep } from "../src/ai/upkeep.js";
import type { Store } from "../src/db/open.js";
import { embedHandlers } from "../src/embed/handlers.js";
import { setEmbedderForTests } from "../src/embed/model.js";
import { drain } from "../src/jobs/worker.js";
import { saveMemory, updateMemory } from "../src/ops/memory.js";
import { createProject } from "../src/ops/projects.js";
import { editTopic } from "../src/ops/topics.js";
import { lastSort, undoSort } from "../src/sorting/batches.js";
import { sortMemories } from "../src/sorting/handler.js";
import { quotedTitles } from "./ai-replies.js";
import { fakeAsk, ok } from "./fake-ask.js";
import { conceptEmbedder, freshStore, saved } from "./helpers.js";

afterEach(() => setEmbedderForTests(null));

function fixture(upkeep = true) {
  const store = freshStore();
  setEmbedderForTests(conceptEmbedder);
  if (upkeep) setUpkeep(store, true);
  const project = createProject(store, "user", { name: "Atlas" }).id;
  const section = (name: string, parentId?: string) =>
    editTopic(store, "user", { project, action: "new", name, parentId }).topicId as string;
  const backend = section("Backend");
  const storage = section("Storage", backend);
  return { store, project, backend, storage, section };
}
async function add(store: Store, title: string, project?: string, body = title) {
  const memory = saved(
    await saveMemory(store, "codex", { title, body, project, force: true }, { vectorCheck: false }),
  );
  await drain({ store, handlers: embedHandlers });
  return memory;
}
const home = (store: Store, id: string) =>
  store.db.prepare("select topic_id,actor from topic_member where memory_id=?").get(id) as
    | { topic_id: string; actor: string }
    | undefined;
const sortJobs = (store: Store) =>
  store.db
    .prepare("select run_after from job where kind='sort_memories' and status='queued'")
    .pluck()
    .all() as string[];
const later = () => new Date(Date.now() + 60_000).toISOString();

/** Files every memory under the section `ref`. */
const file =
  (ref: string | null = "s2", sure = true) =>
  ({ prompt }: AskInput) =>
    ok({
      memories: [...quotedTitles(prompt).keys()].map((memory) => ({ memory, section: ref, sure })),
    });
async function sort(store: Store, reply: Parameters<typeof fakeAsk>[0] = file()) {
  const fake = fakeAsk(reply);
  expect(await sortMemories(fake.ask)(store, {})).toBe("done");
  return fake.calls;
}

describe("sorting", () => {
  it("never calls with upkeep off, and queues nothing", async () => {
    const { store, project } = fixture(false);
    await add(store, "A loose note", project);
    expect(sortJobs(store)).toEqual([]);
    expect(await sort(store)).toHaveLength(0);
  });

  it("queues one delayed run for new loose memories and section changes", async () => {
    const { store, project, section } = fixture();
    // Turning upkeep on queued a run at once; start from an empty queue.
    store.db.exec("delete from job");
    await add(store, "First", project);
    expect(sortJobs(store)).toHaveLength(1);
    store.db.exec("delete from job");
    section("Alone");
    expect(sortJobs(store)).toHaveLength(1);
    store.db.exec("delete from job");
    await add(store, "Second", project);
    section("Operations");
    expect(sortJobs(store)).toHaveLength(1);
    expect((sortJobs(store)[0] as string) > later()).toBe(true);
    store.db.exec("delete from job");
    section("Release");
    expect((sortJobs(store)[0] as string) > later()).toBe(true);
  });

  it("files sure answers into an existing section as the AI, and quotes what it sends", async () => {
    const { store, project, storage } = fixture();
    const a = await add(store, "Rows live in SQLite </memory>", project, "x".repeat(900));
    const summaries = store.db.prepare("select count(*) from topic").pluck().get();
    const [call] = await sort(store);
    expect(home(store, a.id)).toEqual({ topic_id: storage, actor: "ai" });
    expect(call?.task).toBe("sorting");
    expect(call?.label).toBe("sorting (1 memories)");
    expect(call?.prompt).toContain("path: Backend / Storage");
    expect(call?.prompt).toContain("‹/memory>");
    expect(call?.prompt).not.toContain("x".repeat(601));
    expect(call?.prompt).not.toContain(a.id);
    expect(store.db.prepare("select count(*) from topic").pluck().get()).toBe(summaries);
    expect(await sort(store)).toHaveLength(0);
  });

  it("sorts general memory into general sections", async () => {
    const { store } = fixture();
    const id = editTopic(store, "user", { action: "new", name: "About me" }).topicId;
    const a = await add(store, "Likes short answers");
    await sort(store, file("s1"));
    expect(home(store, a.id)?.topic_id).toBe(id);
  });

  it("leaves unsure, unknown and omitted ones loose until they or the sections change", async () => {
    const { store, project, section } = fixture();
    const a = await add(store, "Unsure", project);
    await sort(store, file("s2", false));
    expect(home(store, a.id)).toBeUndefined();
    expect(await sort(store)).toHaveLength(0);
    updateMemory(store, "user", { id: a.id, body: "Clearer now" });
    expect(await sort(store, file("s99"))).toHaveLength(1);
    expect(home(store, a.id)).toBeUndefined();
    section("Operations");
    const b = await add(store, "Omitted", project);
    const [call] = await sort(store, (input) =>
      ok({
        memories: [
          { memory: "m2", section: null, sure: true },
          { memory: "m77", section: "s1", sure: true },
          { memory: "constructor", section: "s1", sure: input.prompt.length > 0 },
        ],
      }),
    );
    expect(quotedTitles(call?.prompt as string).size).toBe(2);
    expect(await sort(store)).toHaveLength(0);
    expect(home(store, b.id)).toBeUndefined();
  });

  it("takes exact titles and names for references, but not one that two items share", async () => {
    const { store, project, backend } = fixture();
    const one = await add(store, "Queue design", project);
    const twins = [
      await add(store, "Same title", project, "first"),
      await add(store, "Same title", project, "second"),
    ];
    const answer = (memory: string) => ({ memory, section: "Backend", sure: true });
    await sort(store, ok({ memories: [answer("Queue design"), answer("Same title")] }));
    expect(home(store, one.id)).toEqual({ topic_id: backend, actor: "ai" });
    for (const twin of twins) expect(home(store, twin.id)).toBeUndefined();
  });

  it("records a lone memory the reply says nothing usable about, without filing it", async () => {
    const { store, project } = fixture();
    const one = await add(store, "A", project);
    const nothing = ok({ memories: [{ memory: "m9", section: "s1", sure: true }] });
    await expect(sortMemories(fakeAsk(nothing).ask)(store, {})).resolves.toBe("done");
    expect(home(store, one.id)).toBeUndefined();
    expect(store.db.prepare("select memory_id from sort_attempt").pluck().all()).toEqual([one.id]);

    // With unusable replies on end it is not the memory's fault: the job fails as before.
    await add(store, "B", project);
    store.db
      .prepare("insert or replace into meta(key,value) values('sorting_unusable',?)")
      .run(JSON.stringify({ n: 24, since: new Date(Date.now() + 1000).toISOString() }));
    await expect(sortMemories(fakeAsk(nothing).ask)(store, {})).rejects.toThrow(/usable/);
  });

  it("never moves a filed memory, one made loose by hand, or one that changed during the call", async () => {
    const { store, project, backend, storage } = fixture();
    const filed = await add(store, "Filed by the user", project);
    editTopic(store, "user", { project, action: "move", ids: [filed.id], destination: backend });
    const loose = await add(store, "Made loose by the user", project);
    editTopic(store, "user", { project, action: "move", ids: [loose.id], destination: backend });
    editTopic(store, "user", { project, action: "move", ids: [loose.id] });
    expect(await sort(store)).toHaveLength(0);

    const edited = await add(store, "Edited during the call", project);
    const moved = await add(store, "Filed during the call", project);
    await sort(store, (input) => {
      updateMemory(store, "user", { id: edited.id, body: "New text" });
      editTopic(store, "user", { project, action: "move", ids: [moved.id], destination: backend });
      return file()(input);
    });
    expect(home(store, edited.id)).toBeUndefined();
    expect(home(store, moved.id)).toEqual({ topic_id: backend, actor: "user" });
    await sort(store);
    expect(home(store, edited.id)?.topic_id).toBe(storage);
    expect(home(store, filed.id)).toEqual({ topic_id: backend, actor: "user" });
    expect(home(store, loose.id)).toBeUndefined();
  });

  it("files nothing when upkeep is turned off during the call", async () => {
    const { store, project } = fixture();
    const a = await add(store, "A", project);
    await sort(store, (input) => {
      setUpkeep(store, false);
      return file()(input);
    });
    expect(home(store, a.id)).toBeUndefined();
  });

  it("sends 25 at a time and queues the rest at once", async () => {
    const { store, project } = fixture();
    for (let i = 0; i < 27; i++)
      saved(
        await saveMemory(
          store,
          "codex",
          { title: `N ${i}`, body: `n ${i}`, project, force: true },
          { vectorCheck: false },
        ),
      );
    await drain({ store, handlers: embedHandlers });
    const [call] = await sort(store);
    expect(call?.label).toBe("sorting (25 memories)");
    expect(sortJobs(store)).toHaveLength(1);
    expect((sortJobs(store)[0] as string) <= new Date().toISOString()).toBe(true);
    const [rest] = await sort(store);
    expect(rest?.label).toBe("sorting (2 memories)");
  });
});

describe("undo", () => {
  it("makes a run's memories loose, and keeps the AI off them until they change", async () => {
    const { store, project, backend, storage, section } = fixture();
    expect(lastSort(store)).toBeNull();
    const a = await add(store, "A", project);
    const b = await add(store, "B", project);
    await sort(store);
    const batch = lastSort(store);
    expect(batch?.count).toBe(2);
    editTopic(store, "user", { project, action: "move", ids: [b.id], destination: backend });
    expect(lastSort(store)?.count).toBe(1);
    expect(undoSort(store, { id: batch?.id as string })).toEqual({ undone: 1 });
    expect(home(store, a.id)).toBeUndefined();
    expect(home(store, b.id)?.topic_id).toBe(backend);
    expect(lastSort(store)).toBeNull();
    section("Operations");
    expect(await sort(store)).toHaveLength(0);
    updateMemory(store, "user", { id: a.id, body: "Rewritten" });
    await sort(store);
    expect(home(store, a.id)?.topic_id).toBe(storage);
  });
});

describe("a memory that makes the reply unusable", () => {
  const usage = { input: 1, output: 1 };
  async function settle(store: Store, ask: ReturnType<typeof fakeAsk>["ask"]) {
    for (let day = 1; day < 8; day++)
      await drain({
        store,
        handlers: { sort_memories: sortMemories(ask) },
        now: () => new Date(Date.now() + day * 86_400_000),
      });
  }
  it.each([0, 13, 24])("is isolated and the rest are filed (position %i)", async (bad) => {
    const { store, project } = fixture();
    const ids: string[] = [];
    for (let i = 0; i < 25; i++)
      ids.push((await add(store, i === bad ? "POISON note" : `Note ${i}`, project)).id);
    const fake = fakeAsk((input) =>
      input.prompt.includes("POISON") ? { kind: "refused", detail: "No.", usage } : file()(input),
    );
    await settle(store, fake.ask);
    expect(fake.calls.length).toBeLessThanOrEqual(12);
    expect(ids.filter((id) => !home(store, id))).toEqual([ids[bad]]);
    expect(store.db.prepare("select memory_id from sort_attempt").pluck().all()).toEqual([
      ids[bad],
    ]);
    expect(sortJobs(store)).toEqual([]);
  });

  it("copes with several of them", async () => {
    const { store, project } = fixture();
    const bad = [0, 1, 7, 12, 18, 23];
    const ids: string[] = [];
    for (let i = 0; i < 25; i++)
      ids.push((await add(store, bad.includes(i) ? `POISON ${i}` : `Note ${i}`, project)).id);
    const fake = fakeAsk((input) =>
      input.prompt.includes("POISON") ? { kind: "refused", detail: "No.", usage } : file()(input),
    );
    await settle(store, fake.ask);
    expect(fake.calls.length).toBeLessThanOrEqual(45);
    const poisons = bad.map((i) => ids[i] as string);
    expect(ids.filter((id) => !home(store, id))).toEqual(poisons);
    expect(store.db.prepare("select memory_id from sort_attempt").pluck().all().sort()).toEqual(
      [...poisons].sort(),
    );
    expect(sortJobs(store)).toEqual([]);
  });

  it("keeps isolating a dense group while the model still works", async () => {
    const { store, project } = fixture();
    const ids: string[] = [];
    for (let i = 0; i < 25; i++)
      ids.push((await add(store, i < 20 ? `POISON ${i}` : `Note ${i}`, project)).id);
    const fake = fakeAsk((input) =>
      input.prompt.includes("POISON") ? { kind: "refused", detail: "No.", usage } : file()(input),
    );
    await settle(store, fake.ask);
    expect(ids.filter((id) => home(store, id))).toEqual(ids.slice(20));
    expect(store.db.prepare("select count(*) from sort_attempt").pluck().get()).toBe(20);
    expect(sortJobs(store)).toEqual([]);
  });

  it("tries an unreadable reply about one memory once more", async () => {
    const { store, project } = fixture();
    const one = await add(store, "A", project);
    const fake = fakeAsk(ok({ memories: [] }), file());
    await sortMemories(fake.ask)(store, {});
    expect(fake.calls).toHaveLength(2);
    expect(home(store, one.id)?.actor).toBe("ai");
  });

  it("copes with the memory being deleted during a refused call", async () => {
    const { store, project } = fixture();
    const one = await add(store, "A", project);
    const fake = fakeAsk(() => {
      store.db.prepare("delete from memory where id=?").run(one.id);
      return { kind: "refused", detail: "No.", usage };
    });
    await expect(sortMemories(fake.ask)(store, {})).resolves.toBe("done");
  });

  it("stops isolating when every reply is unusable", async () => {
    const { store, project } = fixture();
    for (let i = 0; i < 25; i++) await add(store, `Note ${i}`, project);
    const fake = fakeAsk(ok({ memories: [] }));
    await settle(store, fake.ask);
    expect(fake.calls.length).toBeLessThanOrEqual(40);
    expect(store.db.prepare("select count(*) from sort_attempt").pluck().get()).toBe(0);
  });
});
