// Nearest-neighbour queries over memory_vec and doc_chunk_vec (sqlite-vec, cosine distance).
// They apply the same visibility rules as keyword search, so a vector hit never shows what a
// keyword hit would hide. Plain reads, no zod, no ops.
import type { Db } from "../db/connection.js";
import { revision } from "../db/reviews.js";
import { notSuperseded } from "../db/supersedes.js";
import { GENERATION } from "../embed/passages.js";
import type { MemoryKind } from "../types.js";
import {
  CANDIDATES,
  type ChunkCandidate,
  type MemoryCandidate,
  memoryScope,
  type SearchFilter,
} from "./fts.js";

/**
 * A new memory this close (cosine similarity) to an existing one in the same scope is a duplicate.
 * Measured with the real model (scripts/embed-pairs.ts): paraphrases 0.77 to 0.95, the same topic
 * with a different fact 0.85, different topics up to 0.33. 0.92 caught only 3 of 8 paraphrases.
 */
export const DUPLICATE_SIMILARITY = 0.88;
/**
 * Vector hits below this similarity are not returned: KNN always answers, even for nonsense.
 * Short queries against sample notes: matches 0.31 to 0.65, non-matches mostly under 0.21.
 */
export const MIN_SIMILARITY = 0.25;
/** KNN runs before the visibility filters, so ask for more than we keep. */
const OVERFETCH = 4;
export const SNIPPET_CHARS = 160;

const vec = (v: Float32Array): Buffer => Buffer.from(v.buffer, v.byteOffset, v.byteLength);
const snippetOf = (text: string): string => text.slice(0, SNIPPET_CHARS);

interface MemoryVecRow {
  id: string;
  title: string;
  body: string;
  kind: MemoryKind;
  project_id: string | null;
  project_name: string | null;
  session_id: string | null;
  pinned: number;
  updated_at: string;
  distance: number;
}

/** `among` narrows the rows KNN looks at, for a filter its overfetch could otherwise miss. */
const memorySelect = (among = "") => `
  select m.id, m.title, m.body, m.kind, m.project_id, p.name as project_name, s.id as session_id,
         m.pinned, m.updated_at, v.distance
  from (select rowid, distance from memory_vec where embedding match ? and k = ?${among}) v
  join memory m on m.rowid = v.rowid
  left join project p on p.id = m.project_id
  left join session s on s.summary_memory_id = m.id`;

function toCandidate(r: MemoryVecRow): MemoryCandidate {
  return {
    id: r.id,
    title: r.title,
    kind: r.kind,
    projectId: r.project_id,
    projectName: r.project_name,
    sessionId: r.kind === "session_summary" ? r.session_id : null,
    pinned: r.pinned === 1,
    updatedAt: r.updated_at,
    snippet: snippetOf(r.body),
  };
}

/** Up to k memories close in meaning to the query vector, nearest first. */
export function vectorMemories(
  db: Db,
  queryVec: Float32Array,
  f: SearchFilter,
  k = CANDIDATES,
  minSimilarity = MIN_SIMILARITY,
): MemoryCandidate[] {
  const where = [`v.distance <= ${1 - minSimilarity}`];
  const args: (string | number | Buffer | null)[] = [vec(queryVec), k * OVERFETCH];
  // Failed approaches are few: every closer memory would be ahead of them in the overfetch.
  const among =
    f.failedIn === undefined
      ? ""
      : " and rowid in (select rowid from memory where failed_why is not null and project_id is ?)";
  if (f.failedIn !== undefined) args.push(f.failedIn);
  filterMemories(f, where, args);
  const rows = db
    .prepare(`${memorySelect(among)} where ${where.join(" and ")} order by v.distance limit ${k}`)
    .all(...args) as MemoryVecRow[];
  return rows.map(toCandidate);
}

function filterMemories(
  f: SearchFilter,
  where: string[],
  args: (string | number | Buffer | null)[],
) {
  if (!f.includeArchived) {
    where.push("m.archived = 0", "coalesce(p.archived, 0) = 0", "coalesce(s.archived, 0) = 0");
  }
  if (!f.includeSuperseded) where.push(notSuperseded("m"));
  memoryScope(f, where, args);
  if (f.kinds) {
    where.push(`m.kind in (${f.kinds.map(() => "?").join(", ")})`);
    args.push(...f.kinds);
  }
}

/** SQLite's single min() returns the offsets from the same row as the winning distance. */
export function passageMemories(db: Db, query: Float32Array, f: SearchFilter): MemoryCandidate[] {
  const where = ["f.generation=?", `f.revision=${revision("m")}`];
  const args: (string | number | Buffer)[] = [vec(query), GENERATION];
  filterMemories(f, where, args);
  const rows = db
    .prepare(`select m.id,m.title,m.body,m.kind,m.project_id,p.name project_name,
  s.id session_id,m.pinned,m.updated_at,f.start_offset,f.end_offset,
  min(vec_distance_cosine(f.embedding,?)) distance
  from memory_passage f join memory m on m.id=f.memory_id
  left join project p on p.id=m.project_id left join session s on s.summary_memory_id=m.id
  where ${where.join(" and ")} group by f.memory_id
  having distance<=? order by distance,m.id limit ?`)
    .all(...args, 1 - MIN_SIMILARITY, CANDIDATES) as (MemoryVecRow & {
    start_offset: number;
    end_offset: number;
  })[];
  return rows.map((row) => {
    const hit = toCandidate(row);
    const start = Math.max(0, row.start_offset - 60);
    const end = Math.min(row.body.length, row.end_offset + 60);
    if (end - start <= SNIPPET_CHARS * 2)
      hit.snippet =
        (start ? "…" : "") + row.body.slice(start, end) + (end < row.body.length ? "…" : "");
    return hit;
  });
}

/**
 * The nearest unarchived memory in a scope (a project, or general when null) and its similarity.
 * Session summaries are skipped: they can't be updated by memory_update. Only memories that
 * already have a vector count, so near-duplicates saved in quick succession slip through until
 * embed_memory has run.
 */
export function nearestMemory(
  db: Db,
  queryVec: Float32Array,
  projectId: string | null,
): { id: string; similarity: number } | undefined {
  const row = db
    .prepare(
      `select m.id, v.distance
       from (select rowid, distance from memory_vec where embedding match ? and k = ?) v
       join memory m on m.rowid = v.rowid
       where m.archived = 0 and m.kind != 'session_summary' and m.project_id is ?
       order by v.distance limit 1`,
    )
    .get(vec(queryVec), CANDIDATES * OVERFETCH, projectId) as
    | { id: string; distance: number }
    | undefined;
  return row ? { id: row.id, similarity: 1 - row.distance } : undefined;
}

/**
 * The k stored vectors nearest to the query (cosine), nearest first, as memory rowids with their
 * similarity. No visibility rules here: the caller maps rowids to memories and drops the rest.
 */
export function nearestVectors(
  db: Db,
  queryVec: Float32Array,
  k: number,
): { rowid: number; similarity: number }[] {
  const rows = db
    .prepare("select rowid, distance from memory_vec where embedding match ? and k = ?")
    .all(vec(queryVec), k) as { rowid: number | bigint; distance: number }[];
  return rows.map((r) => ({ rowid: Number(r.rowid), similarity: 1 - r.distance }));
}

/** Up to k documents whose chunks are close in meaning to the query vector, one entry per document. */
export function vectorChunks(
  db: Db,
  queryVec: Float32Array,
  f: SearchFilter,
  k = CANDIDATES,
): ChunkCandidate[] {
  const where = [`v.distance <= ${1 - MIN_SIMILARITY}`];
  const args: (string | number | Buffer)[] = [vec(queryVec), k * OVERFETCH];
  // Same rule as keyword search; also covers vectors that linger until embed_doc runs again.
  if (!f.includeArchived) where.push("d.recycled = 0", "p.archived = 0");
  if (f.projectId !== undefined) {
    where.push("d.project_id = ?");
    args.push(f.projectId);
  }
  const rows = db
    .prepare(
      `select d.id as doc_id, d.path, d.title, d.project_id, p.name as project_name, d.updated_at,
              c.heading, c.text
       from (select rowid, distance from doc_chunk_vec where embedding match ? and k = ?) v
       join doc_chunk c on c.id = v.rowid
       join document d on d.id = c.doc_id
       join project p on p.id = d.project_id
       where ${where.join(" and ")}
       order by v.distance`,
    )
    .all(...args) as {
    doc_id: string;
    path: string;
    title: string;
    project_id: string;
    project_name: string;
    updated_at: string;
    heading: string;
    text: string;
  }[];
  const seen = new Set<string>();
  const out: ChunkCandidate[] = [];
  for (const r of rows) {
    if (seen.has(r.doc_id)) continue;
    seen.add(r.doc_id);
    out.push({
      docId: r.doc_id,
      path: r.path,
      title: r.title,
      projectId: r.project_id,
      projectName: r.project_name,
      updatedAt: r.updated_at,
      snippet: snippetOf(r.text),
    });
    if (out.length === k) break;
  }
  return out;
}
