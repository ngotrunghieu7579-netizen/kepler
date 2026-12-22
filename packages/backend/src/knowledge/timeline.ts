import type { Db } from "../db/connection.js";
import type { Connection } from "./evidence.js";
import {
  type Citation,
  citation,
  difference,
  excerpt,
  facet,
  type Source,
  sentences,
} from "./synthesis.js";

export type TimelineEntry = Citation & { text: string; at: string; replaced: boolean };
type Revision = {
  id: string;
  version: number;
  title: string;
  body: string;
  change: string | null;
  at: string;
};
const length = 220;

/**
 * How a section got here: what was replaced and by what, answers that changed, and events. Dates
 * come from the record: when it was saved, or when its session ended if it was imported after that.
 * Never when the session started, which can be days earlier. A disputed memory is left out, because
 * the page must not present one side as what happened.
 */
export function timeline(
  db: Db,
  scope: string | null,
  selected: Source[],
  connections: Connection[],
  newest = 12,
): { items: TimelineEntry[]; total: number } {
  const shown = new Map(
    selected
      .filter((m) => m.status === "current" || m.status === "superseded")
      .map((m) => [m.id, m]),
  );
  if (!shown.size) return { items: [], total: 0 };
  const ids = JSON.stringify([...shown.keys()]);
  const saved = new Map(
    db
      .prepare(`select m.id,min(m.created_at,coalesce(s.ended_at,m.created_at)) at from memory m
       left join session s on s.id=m.session_id where m.id in (select value from json_each(?))`)
      .raw()
      .all(ids) as [string, string][],
  );
  // Only versions saved in this scope: a memory moved here must not bring its old project's text.
  const revisions = new Map<string, Revision[]>();
  for (const v of db
    .prepare(`select v.memory_id id,v.version,v.title,v.body,v.change,
       min(v.created_at,coalesce(s.ended_at,v.created_at)) at
     from memory_version v left join session s on s.id=v.session_id
     where v.memory_id in (select e.memory_id from memory_version e where e.change='evolution'
       and e.memory_id in (select value from json_each(?))) and v.project_id is ?
     order by v.memory_id,v.version`)
    .all(ids, scope) as Revision[]) {
    const list = revisions.get(v.id) ?? [];
    list.push(v);
    revisions.set(v.id, list);
  }
  const replacers = new Set(
    connections.filter((e) => e.relation === "supersedes").map((e) => e.source.id),
  );
  const entries: TimelineEntry[] = [];
  for (const m of shown.values()) {
    const at = saved.get(m.id) ?? m.updatedAt;
    const replaced = m.status === "superseded";
    let since = at;
    let evolved = false;
    let prior: Revision | undefined;
    let before: string | undefined;
    for (const v of revisions.get(m.id) ?? []) {
      if (v.change === "evolution" && prior) {
        entries.push({
          id: m.id,
          title: prior.title,
          version: prior.version,
          text: difference(prior.body, v.body, length),
          at: since,
          replaced: true,
        });
        // An imported session can be older than the wording it changed. The order still holds.
        if (v.at > since) since = v.at;
        before = prior.body;
        evolved = true;
      }
      prior = v;
    }
    const change = sentences(m.body).find((s) => facet(s, m.kind) === "changes");
    if (!replaced && !evolved && !replacers.has(m.id) && m.kind !== "event" && !change) continue;
    // A long record tells its change in one sentence. Everything else reads from the start.
    const whole = replaced || evolved || replacers.has(m.id) || m.kind === "event" || !change;
    entries.push({
      ...citation(m),
      text:
        before === undefined
          ? excerpt(whole ? m.body : change, length)
          : difference(m.body, before, length),
      at: since,
      replaced,
    });
  }
  entries.sort((a, b) => a.at.localeCompare(b.at) || Number(b.replaced) - Number(a.replaced));
  return { items: entries.slice(-newest), total: entries.length };
}
