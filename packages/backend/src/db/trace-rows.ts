// The one hint line memory_get adds when a memory has more to trace (enhanced memory). Nothing to
// add: undefined, so a plain memory reads exactly as before. No zod: db/ helpers stay light.
import type { Db } from "./connection.js";
import { dependencyChanged } from "./dependencies.js";

const REASON_CHARS = 80;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function cut(text: string): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length <= REASON_CHARS ? one : `${one.slice(0, REASON_CHARS - 1).trimEnd()}…`;
}

export function traceHint(db: Db, id: string): string | undefined {
  const parts: string[] = [];
  const evo = db
    .prepare(
      `select count(*) as n,
              (select created_at from memory_version where memory_id = ? and change = 'evolution' order by version desc limit 1) as at,
              (select reason from memory_version where memory_id = ? and change = 'evolution' order by version desc limit 1) as reason
         from memory_version where memory_id = ? and change = 'evolution'`,
    )
    .get(id, id, id) as { n: number; at: string | null; reason: string | null };
  if (evo.n > 0) {
    const last = evo.at ? `, last ${evo.at.slice(0, 10)}` : "";
    const why = evo.reason?.trim() ? `: ${cut(evo.reason)}` : "";
    parts.push(`${plural(evo.n, "evolution")}${last}${why}`);
  }
  // The links memory_get already lists (memories, sessions, documents) are not counted again.
  const refs = db
    .prepare(
      `select count(*) as n from link
        where from_id = ?
          and (kind in ('supports', 'depends_on') or to_type in ('attachment', 'skill', 'handoff'))`,
    )
    .get(id) as { n: number };
  if (refs.n > 0) parts.push(plural(refs.n, "reference"));
  if (dependencyChanged(db, [id]).has(id)) parts.push("dependency changed");
  return parts.length ? `${parts.join("; ")}. Read memory_trace for the details.` : undefined;
}
