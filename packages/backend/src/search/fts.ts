// Full-text queries over memory_fts and doc_chunk_fts. Plain reads, no zod, no ops.
import type { Db } from "../db/connection.js";
import type { MemoryKind } from "../types.js";

const MAX_TOKENS = 12;
export const CANDIDATES = 50;

/** FTS5 match expressions for the text: every token (and) or any token (or). Null when no tokens. */
export function ftsQuery(text: string): { and: string; or: string } | null {
  const tokens = (text.normalize("NFC").match(/[\p{L}\p{N}]+/gu) ?? []).slice(0, MAX_TOKENS);
  if (tokens.length === 0) return null;
  const quoted = tokens.map((t) => `"${t}"*`);
  return { and: quoted.join(" "), or: quoted.join(" OR ") };
}

export interface SearchFilter {
  includeArchived: boolean;
  /** Set: memories of this project or general, documents of this project only. */
  projectId?: string;
  kinds?: readonly MemoryKind[];
}

export interface MemoryCandidate {
  id: string;
  title: string;
  kind: MemoryKind;
  projectId: string | null;
  projectName: string | null;
  sessionId: string | null;
  pinned: boolean;
  updatedAt: string;
  snippet: string;
}

export interface ChunkCandidate {
  docId: string;
  path: string;
  title: string;
  projectId: string;
  projectName: string;
  updatedAt: string;
  snippet: string;
}

/** Up to 50 memories matching the expression, best first (title weighs double). */
export function ftsMemories(db: Db, match: string, f: SearchFilter): MemoryCandidate[] {
  const where = ["memory_fts match ?"];
  const args: (string | number)[] = [match];
  if (!f.includeArchived) {
    where.push("m.archived = 0", "coalesce(p.archived, 0) = 0", "coalesce(s.archived, 0) = 0");
  }
  if (f.projectId !== undefined) {
    where.push("(m.project_id = ? or m.project_id is null)");
    args.push(f.projectId);
  }
  if (f.kinds) {
    where.push(`m.kind in (${f.kinds.map(() => "?").join(", ")})`);
    args.push(...f.kinds);
  }
  const rows = db
    .prepare(
      `select m.id, m.title, m.kind, m.project_id, p.name as project_name, s.id as session_id,
              m.pinned, m.updated_at, snippet(memory_fts, -1, '[', ']', '…', 12) as snip
       from memory_fts
       join memory m on m.rowid = memory_fts.rowid
       left join project p on p.id = m.project_id
       left join session s on s.summary_memory_id = m.id
       where ${where.join(" and ")}
       order by bm25(memory_fts, 2.0, 1.0)
       limit ${CANDIDATES}`,
    )
    .all(...args) as {
    id: string;
    title: string;
    kind: MemoryKind;
    project_id: string | null;
    project_name: string | null;
    session_id: string | null;
    pinned: number;
    updated_at: string;
    snip: string;
  }[];
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    kind: r.kind,
    projectId: r.project_id,
    projectName: r.project_name,
    sessionId: r.kind === "session_summary" ? r.session_id : null,
    pinned: r.pinned === 1,
    updatedAt: r.updated_at,
    snippet: r.snip,
  }));
}

/** Up to 50 document chunks matching the expression, best first, then one entry per document. */
export function ftsChunks(db: Db, match: string, f: SearchFilter): ChunkCandidate[] {
  const where = ["doc_chunk_fts match ?"];
  const args: (string | number)[] = [match];
  if (!f.includeArchived) where.push("d.recycled = 0", "p.archived = 0");
  if (f.projectId !== undefined) {
    where.push("d.project_id = ?");
    args.push(f.projectId);
  }
  const rows = db
    .prepare(
      `select d.id as doc_id, d.path, d.title, d.project_id, p.name as project_name, d.updated_at,
              snippet(doc_chunk_fts, -1, '[', ']', '…', 12) as snip
       from doc_chunk_fts
       join doc_chunk c on c.id = doc_chunk_fts.rowid
       join document d on d.id = c.doc_id
       join project p on p.id = d.project_id
       where ${where.join(" and ")}
       order by bm25(doc_chunk_fts)
       limit ${CANDIDATES}`,
    )
    .all(...args) as {
    doc_id: string;
    path: string;
    title: string;
    project_id: string;
    project_name: string;
    updated_at: string;
    snip: string;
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
      snippet: r.snip,
    });
  }
  return out;
}
