// Hook-safe reads. No model, SDK or ops on the session-start path.

import { KeplerError } from "../errors.js";
import type { Db } from "./connection.js";
import { shownTitle } from "./failures.js";
import { hasLiveReplacer } from "./supersedes.js";
/** Whether AI upkeep is on. The mirror of config.json's ai.upkeep that SQL can read (ai/upkeep.ts). */
export function upkeepOn(db: Db): boolean {
  return db.prepare("select value from meta where key='conflict_model'").pluck().get() === "ai";
}
export function sortingOn(db: Db): boolean {
  return (
    upkeepOn(db) &&
    db.prepare("select value from meta where key='ai_sorting'").pluck().get() === "on"
  );
}
const activeClaim = (m: string) => `${m}.kind!='session_summary' and ${m}.archived=0
 and not ${hasLiveReplacer(m)}`;
const visibleProject = (m: string) =>
  `not exists(select 1 from project p where p.id=${m}.project_id and p.archived=1)`;
export const eligible = (m: string) => `${activeClaim(m)} and ${visibleProject(m)}`;
export const revision = (m: string) =>
  `coalesce((select v.version from memory_version v where v.memory_id=${m}.id and not exists(
 select 1 from memory_version prev where prev.memory_id=v.memory_id and prev.version=v.version-1
 and prev.title=v.title and prev.body=v.body and prev.kind=v.kind and prev.project_id is v.project_id
 and prev.archived=v.archived) order by v.version desc limit 1),0)`;
// Hiding a project pauses alerts. It must never give an agent permission to edit a disputed claim.
const pending = `from conflict_review r join memory x on x.id=r.a join memory y on y.id=r.b
 where (x.project_id is y.project_id or r.model='ai') and ${activeClaim("x")} and ${activeClaim("y")}
 and r.state in ('possible','confirmed')`;
export const manualReviews = `${pending} and ${visibleProject("x")} and ${visibleProject("y")} and (r.state='confirmed' or r.model in ('ai','checkout'))`;
const unresolved = `${pending} and (r.state='confirmed' or r.model='checkout' or r.model=(select value from meta where key='conflict_model'))`;
/** Everything the user can decide in the app: disputes, and what the AI only suggests. */
export const openReviews = `${unresolved} and ${visibleProject("x")} and ${visibleProject("y")}`;
/**
 * An AI suggestion is a guess until the user confirms it. It must not mark a memory disputed, block
 * an edit, change a knowledge page or reach an agent: those read `disputes`, never openReviews.
 */
const notSuggested = "not (r.state='possible' and r.model='ai')";
export const disputes = `${openReviews} and ${notSuggested}`;
/**
 * What the review window lists. One outdated memory can lose to many newer ones: only the newest of
 * them is shown, and answering it settles the others, whose older side is then replaced.
 */
export const listedReviews = `${openReviews} and not (r.model='ai' and r.state='possible' and r.verdict='replaced'
 and exists(select 1 from conflict_review q join memory n on n.id=q.newer join memory rn on rn.id=r.newer
  where q.id!=r.id and q.model='ai' and q.state='possible' and q.verdict='replaced' and ${eligible("n")}
  and q.newer not in (r.a,r.b) and (case when r.newer=r.a then r.b else r.a end) in (q.a,q.b)
  and (n.created_at,n.id)>(rn.created_at,rn.id)))`;
export type OpenReview = {
  id: string;
  a: string;
  b: string;
  av: number;
  bv: number;
  state: "possible" | "confirmed";
  model: string;
  score: number;
  similarity: number;
  strong: number;
  created: string;
  /** What the AI found; null for a review it did not make. */
  verdict: "same" | "replaced" | "conflict" | null;
  /** For `replaced`: the memory it takes for the newer one. */
  newer: string | null;
  point: string | null;
};
export const instruction =
  "Read disputed claims with memory_get. Show both claims to the user before relying on either. Ask what to do, and keep going with work that doesn't depend on the answer. Only use memory_review with their explicit decision and reason.";
export function reviewWarnings(db: Db, ids: string[]) {
  if (!ids.length) return [];
  const marks = ids.map(() => "?").join(",");
  const rows = db
    .prepare(`select r.id,r.a,r.b,r.state,x.title as first,y.title as second
 ${disputes} and (r.a in (${marks}) or r.b in (${marks}))
 order by r.strong desc,r.created desc`)
    .all(...ids, ...ids) as {
    id: string;
    a: string;
    b: string;
    state: string;
    first: string;
    second: string;
  }[];
  return rows;
}
export function withWarnings(db: Db, items: { id: string }[]) {
  const reviews = reviewWarnings(
    db,
    items.map((m) => m.id),
  );
  if (!reviews.length) return {};
  const disputed = new Set(reviews.flatMap((r) => [r.a, r.b]));
  for (const item of items) if (disputed.has(item.id)) Object.assign(item, { disputed: true });
  return { reviews: reviews.slice(0, 3), instruction };
}
export function possiblePairs(db: Db, project: string | null, limit: number) {
  if (limit <= 0) return [];
  return db
    .prepare(`select r.id,${shownTitle("x")} as first,${shownTitle("y")} as second,r.a,r.b ${disputes}
 and r.state='possible' and (x.project_id is null or x.project_id is ?) order by r.strong desc,r.created desc limit ?`)
    .all(project, limit) as { id: string; first: string; second: string; a: string; b: string }[];
}
export function reviewHistory(db: Db, id: string) {
  return db
    .prepare(`select h.id as event,r.id,r.a,r.b,r.av,r.bv,r.state,h.action,h.reason,h.at,h.caller,coalesce(x.title,r.a) as first,coalesce(y.title,r.b) as second
 from conflict_review r join conflict_action h on h.review=r.id left join memory_version x on x.memory_id=r.a and x.version=r.av left join memory_version y on y.memory_id=r.b and y.version=r.bv
 where r.a=? or r.b=? order by h.id desc limit 10`)
    .all(id, id) as {
    event: number;
    id: string;
    a: string;
    b: string;
    av: number;
    bv: number;
    state: string;
    action: string;
    reason: string;
    at: string;
    caller: string;
    first: string;
    second: string;
  }[];
}
export function protectDispute(db: Db, id: string) {
  if (
    db
      .prepare(`select 1 ${unresolved} and ${notSuggested} and (r.a=? or r.b=?) limit 1`)
      .get(id, id)
  )
    throw new KeplerError(
      "invalid",
      "This memory has an open conflict. Show both claims and use memory_review with the user's decision before replacing, merging or archiving it.",
    );
}
