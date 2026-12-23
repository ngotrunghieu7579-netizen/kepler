import type { Db } from "../db/connection.js";
import { revision } from "../db/reviews.js";
import type { Connection } from "./evidence.js";
import { citation, type Source, terms } from "./synthesis.js";

type Change = { id: string; oldId: string; version: number; oldTitle: string; old: string };
const windowSize = 32;
const termBudget = 128;
const resultLimit = 8;
// Keyboard shortcuts, environment variables and ubiquitous host/product labels alone
// are weak signals. Prefer identifiers, mixed-case names and uncommon acronyms.
const generic =
  /^(?:cli|home|github|https?|ctrl\+?\w*|alt\+?\w*|cmd\+?\w*|shift\+?\w*|api|url|www|app|json|utf-?8|windows|macos|linux|readme|userprofile|localappdata|appdata|desktop|re-checked|first-run)$/i;
function removed(change: Change, m: Source) {
  const now = new Set(terms(`${m.title} ${m.body}`).map((s) => s.toLowerCase()));
  const found = new Map<string, string>();
  for (const term of terms(`${change.oldTitle} ${change.old}`)) {
    const key = term.toLowerCase();
    if (
      now.has(key) ||
      found.has(key) ||
      generic.test(term) ||
      !/[A-Z].*[A-Z]|\w+[-_]\w+|\d/.test(term)
    )
      continue;
    found.set(key, term);
  }
  const priority = (term: string) =>
    Number(/[a-z][A-Z]|[A-Z]{2}[a-z]/.test(term)) * 2 + Number(term.length >= 5);
  return [...found.values()].sort((a, b) => priority(b) - priority(a));
}

// Search recent evolutions and replacements round-robin, including repeated terms for
// different sources. The cursor is local to each change, never shared across projects.
export function mentions(
  db: Db,
  scope: string | null,
  all: Map<string, Source>,
  readWork: boolean,
) {
  const changes = db
    .prepare(`select m.id,m.id oldId,p.version,p.body old,p.title oldTitle from memory m
 join memory_version v on v.memory_id=m.id and v.change='evolution'
 join memory_version p on p.memory_id=v.memory_id and p.version=v.version-1
 where m.project_id is ? and p.project_id is m.project_id and v.project_id is m.project_id
 and m.archived=0 and m.kind!='session_summary' order by v.rowid desc limit ?`)
    .all(scope, windowSize + 1) as Change[];
  const pairs = db
    .prepare(`select a.id,b.id oldId,b.title oldTitle,b.body old,
 ${revision("b")} version
 from memory a join link l on l.from_id=a.id join memory b on b.id=l.to_id where l.kind='supersedes'
 and a.project_id is ? and a.project_id is b.project_id and a.archived=0 and a.kind!='session_summary' and b.kind!='session_summary' and not (b.archived=1 and b.failed_why is not null)
 order by l.rowid desc limit ?`)
    .all(scope, windowSize + 1) as Change[];
  const queue = [];
  for (let i = 0; i < windowSize; i++) {
    for (const change of [changes[i], pairs[i]]) {
      if (!change) continue;
      const m = all.get(change.id);
      if (!m || m.status === "superseded") continue;
      const pending = removed(change, m);
      if (pending.length)
        queue.push({ m, change, pending, index: 0, targets: new Map<string, Connection>() });
    }
  }
  // What the user already confirmed for these exact versions. Filtered before the limit, so the
  // matches behind it still surface.
  const unconfirmed = (type: string, id: string, version: string) =>
    `not exists(select 1 from impact_dismissal i where i.source_id=? and i.source_version=?
 and i.previous_id=? and i.previous_version=? and i.target_type='${type}' and i.target_id=${id}
 and i.target_version=cast(${version} as text))`;
  const docVersion = "(select max(version) from doc_version where doc_id=d.id)";
  // Pinning a memory does not change what it says, so it does not undo an answer.
  const memoryVersion = revision("m");
  const doc =
    db.prepare(`select distinct d.id,d.title,d.path,${docVersion} confirm from doc_chunk_fts f join doc_chunk c on c.id=f.rowid
 join document d on d.id=c.doc_id where doc_chunk_fts match ? and d.project_id is ? and d.recycled=0
 and ${unconfirmed("document", "d.id", docVersion)} order by d.id limit ?`);
  const records =
    db.prepare(`select m.id,m.title,${memoryVersion} confirm from memory_fts join memory m on m.rowid=memory_fts.rowid
 where memory_fts match ? and m.project_id is ? and m.id!=? and m.archived=0 and m.kind!='session_summary'
 and m.failed_why is null
 and ${unconfirmed("memory", "m.id", memoryVersion)}
 order by bm25(memory_fts,2.0,1.0),m.id limit ?`);
  const handoffs = db.prepare(
    `select h.id,h.title,h.revision confirm from handoff h where h.project_id is ? and h.status in ('open','in_progress','draft')
 and instr(lower(h.search_text),lower(?))>0 and ${unconfirmed("handoff", "h.id", "h.revision")} order by h.id limit ?`,
  );
  let tested = 0,
    trimmed = 0;
  const candidates = queue.reduce((n, q) => n + q.pending.length, 0);
  while (tested < Math.min(termBudget, candidates)) {
    for (const q of queue) {
      if (tested >= termBudget) break;
      const term = q.pending[q.index];
      if (!term) continue;
      q.index++;
      tested++;
      const add = (type: "document" | "handoff" | "memory", rows: unknown[]) => {
        if (rows.length > resultLimit) trimmed++;
        for (const row of rows.slice(0, resultLimit) as {
          id: string;
          title: string;
          path?: string;
          confirm: number;
        }[]) {
          const { confirm, ...item } = row;
          if (type === "memory" && all.get(row.id)?.status !== "current") continue;
          const key = `${type}:${row.id}`;
          const edge: Connection = q.targets.get(key) ?? {
            source: citation(q.m),
            target: { ...item, type },
            relation: "possible_impact",
            review: null,
            previous: { id: q.change.oldId, title: q.change.oldTitle, version: q.change.version },
            matches: [],
            confirm: String(confirm),
          };
          edge.matches?.push(term);
          edge.review =
            "Still mentions " +
            edge.matches?.map((t) => `“${t}”`).join(", ") +
            " from a previous approach";
          q.targets.set(key, edge);
        }
      };
      const query = `"${term}"`;
      const seen = [q.m.id, q.m.revised, q.change.oldId, q.change.version];
      add("document", doc.all(query, scope, ...seen, resultLimit + 1));
      add("memory", records.all(query, scope, q.m.id, ...seen, resultLimit + 1));
      if (readWork) add("handoff", handoffs.all(scope, term, ...seen, resultLimit + 1));
    }
  }
  return {
    items: queue.flatMap((q) => [...q.targets.values()]),
    scan: {
      evolutions: Math.min(windowSize, changes.length),
      replacements: Math.min(windowSize, pairs.length),
      olderChanges: changes.length > windowSize || pairs.length > windowSize,
      tested,
      candidates,
      trimmed,
      resultLimit,
      partial:
        changes.length > windowSize ||
        pairs.length > windowSize ||
        tested < candidates ||
        trimmed > 0,
    },
  };
}
