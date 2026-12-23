// Job handlers that fill the vector tables, and the model-change requeue.

import { embeddedText } from "../db/memory-rows.js";
import { type Store, writeTx } from "../db/open.js";
import { upkeepOn } from "../db/reviews.js";
import { placePending } from "../db/topics.js";
import { enqueue } from "../jobs/queue.js";
import type { JobHandler } from "../jobs/worker.js";
import { appendLog } from "../logs.js";
import { queueLoose } from "../sorting/queue.js";
import { embed, embedderAvailable, MODEL_ID } from "./model.js";
import { embedPassageJob, queuePassages } from "./passages.js";

const vec = (v: Float32Array): Buffer => Buffer.from(v.buffer, v.byteOffset, v.byteLength);

function setVector(
  store: Store,
  table: "memory_vec" | "doc_chunk_vec",
  rowid: number,
  v: Float32Array,
) {
  // vec0 takes rowids as BigInt, and has no reliable upsert: delete, then insert.
  store.db.prepare(`delete from ${table} where rowid = ?`).run(BigInt(rowid));
  store.db
    .prepare(`insert into ${table} (rowid, embedding) values (?, ?)`)
    .run(BigInt(rowid), vec(v));
}

interface MemoryRow {
  rowid: number;
  title: string;
  body: string;
  failedWhy: string | null;
  archived: number;
}

export const embedMemory: JobHandler = async (store, payload) => {
  const { memoryId } = payload as { memoryId: string };
  const row = store.db
    .prepare(
      "select rowid, title, body, failed_why as failedWhy, archived from memory where id = ?",
    )
    .get(memoryId) as MemoryRow | undefined;
  if (!row || row.archived === 1) {
    if (row)
      writeTx(store, () =>
        store.db.prepare("delete from memory_vec where rowid = ?").run(BigInt(row.rowid)),
      );
    return "done"; // a deleted memory's vector goes with it, by trigger
  }
  if (!embedderAvailable(store.dataDir)) return "wait";
  const [v] = await embed(store.dataDir, [embeddedText(row)], "passage");
  writeTx(store, () => {
    // The memory may have changed while embedding; a newer job is queued then, so only write if unchanged.
    const now = store.db
      .prepare("select title, body, failed_why as failedWhy, archived from memory where id = ?")
      .get(memoryId) as Omit<MemoryRow, "rowid"> | undefined;
    if (now && embeddedText(now) === embeddedText(row) && now.archived === 0) {
      setVector(store, "memory_vec", row.rowid, v as Float32Array);
      queuePassages(store.db, memoryId);
      if (
        upkeepOn(store.db) &&
        store.db
          .prepare("select 1 from memory where id=? and kind!='session_summary'")
          .get(memoryId)
      )
        enqueue(store.db, "check_conflicts", { memoryId });
      // A memory saved without a vector gets its one look at the topics now (topic governance).
      try {
        placePending(store.db, memoryId, v as Float32Array);
      } catch (error) {
        appendLog(store.dataDir, "topics.log", `placing ${memoryId} failed: ${String(error)}`);
      }
      // What local placement left loose goes to AI sorting, if that is on.
      queueLoose(store.db, memoryId);
    }
  });
  return "done";
};

interface ChunkRow {
  id: number;
  heading: string;
  text: string;
}

const chunkText = (c: ChunkRow): string => (c.heading ? `${c.heading}\n${c.text}` : c.text);

export const embedDoc: JobHandler = async (store, payload) => {
  const { docId } = payload as { docId: string };
  const doc = store.db.prepare("select recycled from document where id = ?").get(docId) as
    | { recycled: number }
    | undefined;
  const chunks = store.db
    .prepare("select id, heading, text from doc_chunk where doc_id = ? order by seq")
    .all(docId) as ChunkRow[];
  if (!doc || doc.recycled === 1) {
    writeTx(store, () => {
      for (const c of chunks)
        store.db.prepare("delete from doc_chunk_vec where rowid = ?").run(BigInt(c.id));
    });
    return "done";
  }
  if (!embedderAvailable(store.dataDir)) return "wait";
  const vectors = await embed(store.dataDir, chunks.map(chunkText), "passage");
  writeTx(store, () => {
    // Skip chunks that were replaced while embedding; the rewrite queued a newer job.
    const current = new Map(
      (
        store.db
          .prepare("select id, heading, text from doc_chunk where doc_id = ?")
          .all(docId) as ChunkRow[]
      ).map((c) => [c.id, c]),
    );
    chunks.forEach((c, i) => {
      const now = current.get(c.id);
      if (now && now.heading === c.heading && now.text === c.text) {
        setVector(store, "doc_chunk_vec", c.id, vectors[i] as Float32Array);
      }
    });
  });
  return "done";
};

export const embedHandlers = {
  embed_memory: embedMemory,
  embed_doc: embedDoc,
  embed_passages: embedPassageJob,
};

/**
 * When the vectors were made by another model, drops them all and queues every memory,
 * document and skill again, then records the model. Run by the worker before it drains.
 */
export function requeueIfModelChanged(store: Store): boolean {
  const recorded = () =>
    (
      store.db.prepare("select value from meta where key = 'embed_model'").get() as
        | { value: string }
        | undefined
    )?.value;
  if (recorded() === MODEL_ID) return false;
  return writeTx(store, () => {
    // Look again inside the transaction: another worker may have done this since the check above.
    if (recorded() === MODEL_ID) return false;
    store.db.prepare("delete from memory_vec").run();
    store.db.prepare("delete from doc_chunk_vec").run();
    store.db.prepare("delete from skill_vec").run();
    for (const m of store.db.prepare("select id from memory").all() as { id: string }[]) {
      enqueue(store.db, "embed_memory", { memoryId: m.id });
    }
    for (const d of store.db.prepare("select id from document where recycled = 0").all() as {
      id: string;
    }[]) {
      enqueue(store.db, "embed_doc", { docId: d.id });
    }
    // Skills too. A Haiku or user category stays: the embed job never overwrites a higher source.
    for (const s of store.db.prepare("select id from skill").all() as { id: string }[]) {
      enqueue(store.db, "embed_skill", { skillId: s.id });
    }
    store.db
      .prepare(
        "insert into meta (key, value) values ('embed_model', ?) on conflict(key) do update set value = excluded.value",
      )
      .run(MODEL_ID);
    return true;
  });
}
