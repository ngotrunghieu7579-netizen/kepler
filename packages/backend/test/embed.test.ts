import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { replaceChunks } from "../src/db/doc-rows.js";
import { writeTx } from "../src/db/open.js";
import { embedHandlers, requeueIfModelChanged } from "../src/embed/handlers.js";
import { MODEL_ID, modelDir, setEmbedderForTests } from "../src/embed/model.js";
import { acquireLease } from "../src/jobs/lease.js";
import { enqueue, hasRunnableJobs } from "../src/jobs/queue.js";
import { drain } from "../src/jobs/worker.js";
import { saveMemory } from "../src/ops/memory.js";
import { freshStore, saved } from "./helpers.js";

const fake = async (_d: string, texts: string[]) =>
  texts.map((t) => Float32Array.from({ length: 384 }, (_, i) => (i === t.length % 384 ? 1 : 0)));

afterEach(() => setEmbedderForTests(null));

const count = (store: ReturnType<typeof freshStore>, table: string) =>
  (store.db.prepare(`select count(*) as n from ${table}`).get() as { n: number }).n;

async function save(store: ReturnType<typeof freshStore>, title: string) {
  return saved(
    await saveMemory(store, "user", { title, body: `${title} body`, kind: "note" } as never),
  );
}

describe("embed jobs", () => {
  it("with no model, embed jobs wait", async () => {
    const store = freshStore();
    await save(store, "one");
    const result = await drain({ store, handlers: embedHandlers });
    expect(result.waiting).toBeGreaterThan(0);
    expect(count(store, "memory_vec")).toBe(0);
    expect(store.db.prepare("select status from job").get()).toEqual({ status: "queued" });
    store.close();
  });

  it("with a model, drain fills memory_vec for each memory", async () => {
    setEmbedderForTests(fake);
    const store = freshStore();
    await save(store, "one");
    await save(store, "two");
    const result = await drain({ store, handlers: embedHandlers });
    expect(result.failed).toBe(0);
    expect(count(store, "memory_vec")).toBe(2);
    store.close();
  });

  it("an archived memory's vector is deleted", async () => {
    setEmbedderForTests(fake);
    const store = freshStore();
    const m = await save(store, "one");
    await drain({ store, handlers: embedHandlers });
    expect(count(store, "memory_vec")).toBe(1);
    writeTx(store, () => store.db.prepare("update memory set archived = 1 where id = ?").run(m.id));
    enqueue(store.db, "embed_memory", { memoryId: m.id });
    await drain({ store, handlers: embedHandlers });
    expect(count(store, "memory_vec")).toBe(0);
    store.close();
  });

  it("a changed model id requeues everything", async () => {
    setEmbedderForTests(fake);
    const store = freshStore();
    await save(store, "one");
    await drain({ store, handlers: embedHandlers });
    expect(requeueIfModelChanged(store)).toBe(true); // first run records the model
    await drain({ store, handlers: embedHandlers });
    expect(count(store, "memory_vec")).toBe(1);
    expect(requeueIfModelChanged(store)).toBe(false);

    writeTx(store, () =>
      store.db.prepare("update meta set value = 'old-model' where key = 'embed_model'").run(),
    );
    expect(requeueIfModelChanged(store)).toBe(true);
    expect(count(store, "memory_vec")).toBe(0);
    expect(store.db.prepare("select count(*) as n from job where status = 'queued'").get()).toEqual(
      {
        n: 1,
      },
    );
    expect(store.db.prepare("select value from meta where key = 'embed_model'").get()).toEqual({
      value: MODEL_ID,
    });
    store.close();
  });

  it("re-writing a document leaves no orphan doc_chunk_vec rows", () => {
    setEmbedderForTests(fake);
    const store = freshStore();
    writeTx(store, () => {
      replaceChunks(store.db, "d1", [
        { heading: "a", text: "x" },
        { heading: "b", text: "y" },
      ]);
    });
    const ids = (store.db.prepare("select id from doc_chunk").all() as { id: number }[]).map(
      (r) => r.id,
    );
    writeTx(store, () => {
      for (const id of ids) {
        store.db
          .prepare("insert into doc_chunk_vec (rowid, embedding) values (?, ?)")
          .run(BigInt(id), Buffer.from(new Float32Array(384).buffer));
      }
    });
    expect(count(store, "doc_chunk_vec")).toBe(2);
    writeTx(store, () => replaceChunks(store.db, "d1", [{ heading: "c", text: "z" }]));
    expect(count(store, "doc_chunk_vec")).toBe(0);
    store.close();
  });

  it("embed_doc embeds every chunk of a document", async () => {
    setEmbedderForTests(fake);
    const store = freshStore();
    const now = new Date().toISOString();
    writeTx(store, () => {
      store.db
        .prepare(
          "insert into document (id, project_id, path, title, hash, recycled, created_at, updated_at) values ('d1','p','a.md','A','h',0,?,?)",
        )
        .run(now, now);
      replaceChunks(store.db, "d1", [
        { heading: "a", text: "x" },
        { heading: "b", text: "y" },
      ]);
      enqueue(store.db, "embed_doc", { docId: "d1" });
    });
    await drain({ store, handlers: embedHandlers });
    expect(count(store, "doc_chunk_vec")).toBe(2);
    store.close();
  });
});

describe("lease heartbeat", () => {
  it("renews the lease while a handler runs", async () => {
    const store = freshStore();
    enqueue(store.db, "embed_memory", { memoryId: "m" });
    const expiry = () =>
      (
        store.db.prepare("select expires_at from lease where name = 'worker'").get() as {
          expires_at: string;
        }
      ).expires_at;
    let before = "";
    let after = "";
    await drain({
      store,
      heartbeatMs: 10,
      handlers: {
        embed_memory: async () => {
          before = expiry();
          await new Promise((r) => setTimeout(r, 80));
          after = expiry();
          return "done";
        },
      },
    });
    expect(after > before).toBe(true);
    store.close();
  });
});

describe("kick check", () => {
  it("finds runnable jobs only, optionally excluding kinds", () => {
    const store = freshStore();
    expect(hasRunnableJobs(store.db)).toBe(false);
    enqueue(store.db, "embed_memory", { memoryId: "m" });
    expect(hasRunnableJobs(store.db)).toBe(true);
    expect(hasRunnableJobs(store.db, ["embed_memory"])).toBe(false);
    expect(hasRunnableJobs(store.db, [], new Date(0))).toBe(false);
    store.close();
  });

  it("counts a job left 'running' by a worker that died, until a live worker holds the lease (G-6)", () => {
    const store = freshStore();
    enqueue(store.db, "summarize_session", { sessionId: "s" });
    store.db.prepare("update job set status = 'running'").run();
    expect(hasRunnableJobs(store.db)).toBe(true);
    expect(hasRunnableJobs(store.db, ["summarize_session"])).toBe(false);
    const later = new Date(Date.now() + 60_000).toISOString();
    store.db
      .prepare("insert into lease (name, holder, expires_at) values ('worker', 'w', ?)")
      .run(later);
    expect(hasRunnableJobs(store.db)).toBe(false);
    store.close();
  });
});

describe("model presence", () => {
  it("modelDir is <dataDir>/models and an empty folder has no model", async () => {
    const store = freshStore();
    const { isModelPresent } = await import("../src/embed/model.js");
    expect(modelDir(store.dataDir)).toBe(join(store.dataDir, "models"));
    expect(isModelPresent(store.dataDir)).toBe(false);
    const base = join(modelDir(store.dataDir), ...MODEL_ID.split("/"));
    mkdirSync(join(base, "onnx"), { recursive: true });
    for (const f of ["config.json", "tokenizer.json", "onnx/model_quantized.onnx"]) {
      writeFileSync(join(base, f), "x");
    }
    expect(isModelPresent(store.dataDir)).toBe(true);
    void acquireLease;
    store.close();
  });
});
