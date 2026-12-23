import type { Db } from "../db/connection.js";
import { type Store, writeTx } from "../db/open.js";
import { revision } from "../db/reviews.js";
import { enqueue } from "../jobs/queue.js";
import type { JobHandler } from "../jobs/worker.js";
import { appendLog } from "../logs.js";
import { embed, embedderAvailable, MODEL_DIMENSIONS, MODEL_DTYPE, MODEL_ID } from "./model.js";

export const GENERATION = [MODEL_ID, MODEL_DTYPE, MODEL_DIMENSIONS, "sentence-v1"].join(":");

export function passageMode(path: "search" | "maintenance") {
  const value =
    path === "search" ? process.env.KEPLER_FACT_SEARCH : process.env.KEPLER_FACT_MAINTENANCE;
  return value === "1" ? "on" : value === "shadow" ? "shadow" : "off";
}

function enabled() {
  return passageMode("search") !== "off" || passageMode("maintenance") !== "off";
}

export interface Passage {
  start: number;
  end: number;
  text: string;
}
// Same boundaries as the judge, but never merge the tail of a long list.
// Offsets are UTF-16 indices into the original body. Keep qualifiers in the source.
export function passages(body: string): Passage[] {
  const rows: Passage[] = [];
  let start = 0;
  function add(end: number) {
    while (start < end) {
      while (start < end && /\s/u.test(body.charAt(start))) start++;
      if (start === end) break;
      let stop = Math.min(end, start + 480);
      if (stop < end) {
        const space = body.lastIndexOf(" ", stop);
        if (space > start + 240) stop = space;
        else if (/[\uDC00-\uDFFF]/u.test(body.charAt(stop))) stop--;
      }
      const text = body.slice(start, stop).trimEnd();
      if (text) rows.push({ start, end: start + text.length, text });
      start = stop;
    }
  }
  for (const m of body.matchAll(/(?:\r?\n)+|(?<=[.!?;。！？])\s+/gu)) {
    add(m.index);
    start = m.index + m[0].length;
  }
  add(body.length);
  return rows;
}

export async function embedPassages(dir: string, body: string) {
  const spans = passages(body);
  // Repeated lines share one embedding. Rank each note only once.
  const unique = new Map<string, Passage>();
  for (const span of spans) if (!unique.has(span.text)) unique.set(span.text, span);
  const parts = [...unique.values()];
  if (!parts.length) return [];
  const vectors = await embed(
    dir,
    parts.map((p) => p.text),
    "passage",
  );
  return parts.map((p, i) => {
    const v = vectors[i];
    if (!v || v.length !== MODEL_DIMENSIONS) throw Error("Incomplete local passage embeddings");
    return { ...p, vector: Buffer.from(v.buffer, v.byteOffset, v.byteLength) };
  });
}

export function queuePassages(db: Db, memoryId: string) {
  if (enabled()) enqueue(db, "embed_passages", { memoryId });
}

// Match JS trim() so a whitespace-only legacy note cannot keep requeuing a full batch.
const missing = `select m.id from memory m where m.archived=0 and m.kind!='session_summary'
 and trim(m.body, char(9,10,11,12,13,32,160,5760,8192,8193,8194,8195,8196,8197,
 8198,8199,8200,8201,8202,8232,8233,8239,8287,12288,65279))!=''
 and not exists(select 1 from memory_passage f where f.memory_id=m.id and f.generation=?)
 order by m.rowid limit 8`;

// Separate low-priority work: never enqueue embed_memory, sorting or conflict checks.
export function startPassageBackfill(store: Store) {
  if (store.readOnly || !enabled()) return;
  try {
    if (store.db.prepare(missing).get(GENERATION))
      writeTx(store, () => enqueue(store.db, "embed_passages", {}, { priority: 1 }));
  } catch {
    appendLog(
      store.dataDir,
      "retrieval.log",
      "Passage backfill unavailable. Retry on next startup.",
    );
  }
}

type Source = { id: string; body: string; version: number };
async function indexNote(store: Store, id: string) {
  const db = store.db;
  const read = db.prepare(`select m.id,m.body,${revision("m")} version from memory m
 where m.id=? and m.archived=0 and m.kind!='session_summary'`);
  const source = read.get(id) as Source | undefined;
  const model = db.prepare("select value from meta where key='embed_model'").pluck();
  const originalModel = model.get();
  if (
    !source ||
    db
      .prepare("select 1 from memory_passage where memory_id=? and revision=? and generation=?")
      .get(id, source.version, GENERATION)
  )
    return;
  const parts = await embedPassages(store.dataDir, source.body);
  if (!enabled()) return;
  writeTx(store, () => {
    const now = read.get(id) as Source | undefined;
    if (
      !now ||
      now.version !== source.version ||
      now.body !== source.body ||
      model.get() !== originalModel
    )
      return;
    db.prepare("delete from memory_passage where memory_id=?").run(id);
    const insert = db.prepare(
      "insert into memory_passage(memory_id,revision,generation,start_offset,end_offset,embedding) values(?,?,?,?,?,?)",
    );
    for (const p of parts) insert.run(id, source.version, GENERATION, p.start, p.end, p.vector);
  });
}

export const embedPassageJob: JobHandler = async (store, payload) => {
  if (!enabled()) return "done";
  if (!embedderAvailable(store.dataDir)) return "wait";
  const { memoryId } = payload as { memoryId?: string };
  if (memoryId) await indexNote(store, memoryId);
  else {
    const batch = store.db.prepare(missing).pluck().all(GENERATION) as string[];
    for (const id of batch) await indexNote(store, id);
    if (batch.length === 8) startPassageBackfill(store);
  }
  return "done";
};
