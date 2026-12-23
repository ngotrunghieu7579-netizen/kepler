// Full-text queries over memory_fts and doc_chunk_fts. Plain reads, no zod, no ops.
import type { Db } from "../db/connection.js";
import { notSuperseded } from "../db/supersedes.js";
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
  /** Also memories replaced by a live memory through a `supersedes` link (db/supersedes.ts). */
  includeSuperseded?: boolean;
  /** Set: memories of this project or general, documents of this project only. */
  projectId?: string;
  section?: string;
  kinds?: readonly MemoryKind[];
  /** Only memories marked as failed approaches, in exactly this project (null: general memory). */
  failedIn?: string | null;
}

/** Scope before ranking so unrelated projects or sections cannot crowd out a body match. */
export function memoryScope(
  f: SearchFilter,
  where: string[],
  args: (string | number | Buffer | null)[],
) {
  if (f.failedIn !== undefined) {
    where.push("m.failed_why is not null", "m.project_id is ?");
    args.push(f.failedIn);
  }
  if (f.section) {
    if (f.projectId === undefined) where.push("m.project_id is null");
    else {
      where.push("m.project_id=?");
      args.push(f.projectId);
    }
    if (f.section === "unfiled")
      where.push(
        "m.kind!='session_summary' and not exists(select 1 from topic_member tm where tm.memory_id=m.id)",
      );
    else if (f.section !== "all") {
      where.push(`m.id in (with recursive included(id) as (
       select id from topic where id=? union select t.id from topic t join included i on t.parent_id=i.id
     ) select memory_id from topic_member where topic_id in included
       union select memory_id from topic_ref where topic_id in included)`);
      args.push(f.section);
    }
  } else if (f.projectId !== undefined) {
    where.push("(m.project_id = ? or m.project_id is null)");
    args.push(f.projectId);
  }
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

/** Up to 50 memories matching the expression, best first (title weighs double; body and why it failed the same). */
export function ftsMemories(db: Db, match: string, f: SearchFilter): MemoryCandidate[] {
  const where = ["memory_fts match ?"];
  const args: (string | number | null)[] = [match];
  if (!f.includeArchived) {
    where.push("m.archived = 0", "coalesce(p.archived, 0) = 0", "coalesce(s.archived, 0) = 0");
  }
  if (!f.includeSuperseded) where.push(notSuperseded("m"));
  memoryScope(f, where, args);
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
       order by bm25(memory_fts, 2.0, 1.0, 1.0)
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

/** Han, kana and Hangul: scripts written without spaces, where the tokenizer sees a whole run as one word. */
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/**
 * The words to look for inside text when the query has CJK characters, or null when it has none.
 * unicode61 makes "東京で寿司を食べた" one token, so "寿司" only matches as a prefix of a run (B-18):
 * these words are then found anywhere with LIKE, in `likeMemories` and `likeChunks`.
 */
export function cjkTerms(text: string): string[] | null {
  if (!CJK.test(text)) return null;
  const terms = (text.normalize("NFC").match(/[\p{L}\p{N}]+/gu) ?? []).slice(0, MAX_TOKENS);
  return terms.length ? terms : null;
}

/** The text around the first term, with it marked as FTS5's snippet marks a match. */
function snippetAround(text: string, term: string): string {
  const at = text.indexOf(term);
  if (at < 0) return text.length > 60 ? `${text.slice(0, 60)}…` : text;
  const start = Math.max(0, at - 24);
  const end = Math.min(text.length, at + term.length + 24);
  return `${start > 0 ? "…" : ""}${text.slice(start, at)}[${term}]${text.slice(at + term.length, end)}${end < text.length ? "…" : ""}`;
}

/** `?` bound once per term; terms are letters and digits only, so they hold no LIKE wildcard. */
const likeEvery = (terms: string[], columns: string[]): string =>
  terms
    .map(() => `(${columns.map((c) => `${c} like '%' || ? || '%'`).join(" or ")})`)
    .join(" and ");

/**
 * Memories whose title, body or failure reason holds every term anywhere, newest first: the CJK fallback (B-18).
 * Same filters as ftsMemories, at most `limit` rows, and none of `skip`.
 */
export function likeMemories(
  db: Db,
  terms: string[],
  f: SearchFilter,
  limit: number,
  skip: ReadonlySet<string>,
): MemoryCandidate[] {
  const where = [likeEvery(terms, ["m.title", "m.body", "m.failed_why"])];
  const args: (string | number | null)[] = terms.flatMap((t) => [t, t, t]);
  if (!f.includeArchived) {
    where.push("m.archived = 0", "coalesce(p.archived, 0) = 0", "coalesce(s.archived, 0) = 0");
  }
  if (!f.includeSuperseded) where.push(notSuperseded("m"));
  memoryScope(f, where, args);
  if (f.kinds) {
    where.push(`m.kind in (${f.kinds.map(() => "?").join(", ")})`);
    args.push(...f.kinds);
  }
  const rows = db
    .prepare(
      `select m.id, m.title, m.body, m.failed_why, m.kind, m.project_id, p.name as project_name,
              s.id as session_id, m.pinned, m.updated_at
       from memory m
       left join project p on p.id = m.project_id
       left join session s on s.summary_memory_id = m.id
       where ${where.join(" and ")}
       order by m.updated_at desc
       limit ${Math.min(CANDIDATES, limit + skip.size)}`,
    )
    .all(...args) as {
    id: string;
    title: string;
    body: string;
    failed_why: string | null;
    kind: MemoryKind;
    project_id: string | null;
    project_name: string | null;
    session_id: string | null;
    pinned: number;
    updated_at: string;
  }[];
  const first = terms[0] as string;
  return rows
    .filter((r) => !skip.has(r.id))
    .slice(0, limit)
    .map((r) => ({
      id: r.id,
      title: r.title,
      kind: r.kind,
      projectId: r.project_id,
      projectName: r.project_name,
      sessionId: r.kind === "session_summary" ? r.session_id : null,
      pinned: r.pinned === 1,
      updatedAt: r.updated_at,
      snippet: snippetAround(
        [r.body, r.title, r.failed_why].find((text) => text?.includes(first)) ?? r.title,
        first,
      ),
    }));
}

/** Documents with a chunk holding every term anywhere, newest first: the CJK fallback (B-18). */
export function likeChunks(
  db: Db,
  terms: string[],
  f: SearchFilter,
  limit: number,
  skip: ReadonlySet<string>,
): ChunkCandidate[] {
  const where = [likeEvery(terms, ["c.heading", "c.text"])];
  const args: (string | number)[] = terms.flatMap((t) => [t, t]);
  if (!f.includeArchived) where.push("d.recycled = 0", "p.archived = 0");
  if (f.projectId !== undefined) {
    where.push("d.project_id = ?");
    args.push(f.projectId);
  }
  const rows = db
    .prepare(
      `select d.id as doc_id, d.path, d.title, d.project_id, p.name as project_name, d.updated_at,
              c.text
       from doc_chunk c
       join document d on d.id = c.doc_id
       join project p on p.id = d.project_id
       where ${where.join(" and ")}
       order by d.updated_at desc, c.seq
       limit ${CANDIDATES}`,
    )
    .all(...args) as {
    doc_id: string;
    path: string;
    title: string;
    project_id: string;
    project_name: string;
    updated_at: string;
    text: string;
  }[];
  const first = terms[0] as string;
  const out: ChunkCandidate[] = [];
  const seen = new Set(skip);
  for (const r of rows) {
    if (seen.has(r.doc_id) || out.length >= limit) continue;
    seen.add(r.doc_id);
    out.push({
      docId: r.doc_id,
      path: r.path,
      title: r.title,
      projectId: r.project_id,
      projectName: r.project_name,
      updatedAt: r.updated_at,
      snippet: snippetAround(r.text, first),
    });
  }
  return out;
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
