// The model nominates a pair. Only mechanically verifiable changes may run unattended.
import { z } from "zod";
import { readAiChoice } from "../config.js";
import type { Db } from "../db/connection.js";
import { recordRemovals } from "../db/link-events.js";
import { recordOutcome, replacementEvidence } from "../db/maintenance-evidence.js";
import { type Store, writeTx } from "../db/open.js";
import { eligible, revision, upkeepOn } from "../db/reviews.js";
import { KeplerError } from "../errors.js";
import { insertLink } from "../references/link-write.js";

interface Pair {
  id: string;
  a: string;
  b: string;
  av: number;
  bv: number;
  state: string;
  model: string;
  newer: string | null;
  verdict: string | null;
  point: string | null;
  leftTitle: string;
  rightTitle: string;
  leftBody: string;
  rightBody: string;
  sameScope: number;
  selectable: number;
  project: string | null;
  safe: number;
  live: number;
  ax: number;
  bx: number;
}
const version = (alias: string) =>
  `(select max(version) from memory_version where memory_id=${alias}.id)`;
// SQLite's unary + prevents using the low-selectivity state index for q.
// For each r, probe review_first and review_second by memory ID instead.
const query = `select r.id,r.a,r.b,r.av,r.bv,r.state,r.model,r.newer,r.verdict,r.point,
 (x.project_id is y.project_id) sameScope, (select name from project where id=x.project_id) project,
 (x.pinned=0 and y.pinned=0
 and not exists(select 1 from conflict_review q where (+q.state='confirmed' or (q.model='checkout' and +q.state='possible'))
 and (q.a in (r.a,r.b) or q.b in (r.a,r.b)))
 and not exists(select 1 from link l where l.kind in ('supersedes','conflicts_with')
 and (l.to_id in (r.a,r.b) or (l.kind='conflicts_with' and l.from_id in (r.a,r.b)) or l.from_id=case when r.newer=r.a then r.b else r.a end))) selectable,
 x.title leftTitle,y.title rightTitle,x.body leftBody,y.body rightBody,
 ${version("x")} ax,${version("y")} bx,
 (${eligible("x")} and ${eligible("y")} and ${revision("x")}=r.av and ${revision("y")}=r.bv) live,
 (x.project_id is y.project_id and x.pinned=0 and y.pinned=0 and x.kind='fact' and y.kind='fact'
 and x.source!='user' and y.source!='user'
 -- Replacing either side of these would hide why an approach failed.
 and x.failed_why is null and y.failed_why is null
 and not exists(select 1 from memory_version v where v.memory_id in (r.a,r.b) and v.changed_by='user')
 and not exists(select 1 from maintenance_change c where c.review=r.id)
 and not exists(select 1 from conflict_action h where h.review=r.id)
 and not exists(select 1 from conflict_review q where q.id!=r.id and (q.a in (r.a,r.b) or q.b in (r.a,r.b))
 and (+q.state in ('possible','confirmed','context','dismissed')))
 and not exists(select 1 from link l where l.kind in ('supersedes','conflicts_with','depends_on')
 and (l.from_id in (r.a,r.b) or l.to_id in (r.a,r.b)))) safe
 from conflict_review r join memory x on x.id=r.a join memory y on y.id=r.b
 where r.state in ('possible','confirmed')`;
function proposal(r: Pair) {
  if (
    !r.live ||
    !r.safe ||
    r.model !== "ai" ||
    r.state !== "possible" ||
    !r.point ||
    r.leftTitle !== r.rightTitle
  )
    return null;
  if (r.verdict === "same" && r.leftBody === r.rightBody)
    return {
      keep: r.a,
      other: r.b,
      reason: "Identical fact and title in the same scope. Both originals are preserved.",
    };
  // Only an explicit, whole-fact transition. Never infer currency from write order or from a larger number.
  if (r.verdict !== "replaced" || !r.newer || ![r.a, r.b].includes(r.newer)) return null;
  const [before, after] = r.newer === r.b ? [r.leftBody, r.rightBody] : [r.rightBody, r.leftBody];
  const old = /^([\w .-]{1,60}) version is (v?\d+(?:\.\d+){1,3})\.?$/i.exec(before);
  const next =
    /^([\w .-]{1,60}) version changed from (v?\d+(?:\.\d+){1,3}) to (v?\d+(?:\.\d+){1,3})\.?$/i.exec(
      after,
    );
  if (!old || !next || old[1] !== next[1] || old[2] !== next[2] || next[2] === next[3]) return null;
  return {
    keep: r.newer,
    other: r.newer === r.a ? r.b : r.a,
    reason: `${old[1]} explicitly changed from ${old[2]} to ${next[3]}.`,
  };
}
const changed = () =>
  new KeplerError(
    "changed_elsewhere",
    "The evidence or permissions changed. Refresh the library before continuing.",
  );
function enabled(store: Store, grant?: string) {
  const { ai, unreadable } = readAiChoice(store.dataDir);
  return (
    !unreadable &&
    ai.upkeep === ai.provider &&
    ai.autonomous &&
    !!grant &&
    grant === ai.consentId &&
    upkeepOn(store.db)
  );
}
function lastEvent(db: Db, keep: string, other: string) {
  return db
    .prepare("select max(id) from link_event where from_id=? and to_id=? and kind='supersedes'")
    .pluck()
    .get(keep, other);
}
function selectedUpdate(r: Pair, keep: string) {
  if (
    !r.live ||
    !r.sameScope ||
    !r.selectable ||
    r.state !== "possible" ||
    r.model !== "ai" ||
    r.verdict !== "replaced" ||
    r.newer !== keep ||
    ![r.a, r.b].includes(keep)
  )
    throw changed();
  return {
    keep,
    other: r.a === keep ? r.b : r.a,
    reason: "I reviewed the full notes and selected this replacement.",
  };
}
function apply(db: Db, r: Pair, actor: "system" | "user", keep?: string) {
  const p = actor === "user" && keep ? selectedUpdate(r, keep) : proposal(r);
  if (!p) throw changed();
  const at = new Date().toISOString();
  insertLink(db, actor, p.keep, p.other, "supersedes", false, { reason: p.reason });
  db.prepare(
    "insert into maintenance_change(review,at,actor,keep_id,other_id,keep_version,other_version,reason,event_id) values(?,?,?,?,?,?,?,?,?)",
  ).run(
    r.id,
    at,
    actor,
    p.keep,
    p.other,
    p.keep === r.a ? r.ax : r.bx,
    p.other === r.a ? r.ax : r.bx,
    p.reason,
    lastEvent(db, p.keep, p.other),
  );
  db.prepare("insert into conflict_action(review,action,caller,reason,at) values(?,?,?,?,?)").run(
    r.id,
    `replace into ${p.keep}`,
    actor,
    p.reason,
    at,
  );
  db.prepare("update conflict_review set state='replaced' where id=?").run(r.id);
  recordOutcome(db, r.id, "replaced", at);
}
/** Only the rows this evaluation created. An opt-in never sweeps old suggestions. Caller owns the transaction. */
export function autoMaintain(store: Store, ids: string[], grant?: string) {
  if (!ids.length || !enabled(store, grant)) return;
  const find = store.db.prepare(`${query} and r.id=?`);
  for (const id of ids) {
    const r = find.get(id) as Pair | undefined;
    if (r && proposal(r)) apply(store.db, r, "system");
  }
}
// A previous decision can hide other comparisons. Show all the evidence and require
// a separate disposition for those pairs. The receipt expires if a source changes.
function alternatives(db: Db) {
  // Look up actual replacement links before their sources. Without this join
  // order, every comparison can visit every other memory in the same project.
  return db
    .prepare(`select r.id,r.point,x.title oldTitle,x.body oldBody,y.title otherTitle,y.body otherBody,
 n.title currentTitle,n.body currentBody,
 json_array(r.id,x.id,${version("x")},y.id,${version("y")},n.id,${version("n")},
 (select max(id) from link_event where from_id=n.id and to_id=x.id and kind='supersedes')) token
 from maintenance_item i join conflict_review r on r.id=i.review
 join memory x on x.id in (r.a,r.b) join memory y on y.id=case when x.id=r.a then r.b else r.a end
 join link l on l.to_id=x.id and l.kind='supersedes' cross join memory n on n.id=l.from_id
 where r.model='ai' and r.state='possible' and x.archived=0 and x.pinned=0
 and x.project_id is y.project_id and n.project_id is y.project_id and y.id!=n.id
 and ${eligible("n")} and ${eligible("y")}
 and not exists(select 1 from link alt where alt.kind='supersedes' and alt.to_id=x.id and alt.from_id!=n.id)`)
    .all() as {
    id: string;
    point: string | null;
    oldTitle: string;
    oldBody: string;
    otherTitle: string;
    otherBody: string;
    currentTitle: string;
    currentBody: string;
    token: string;
  }[];
}
export function maintenanceReport({ db }: Store) {
  const rows = db.prepare(`${query} order by r.created desc,r.id`).all() as Pair[];
  const items = db
    .prepare(`select i.review,i.outcome,i.resolved,i.evidence,r.state,
 case when i.outcome in ('replaced','merged') then coalesce(i.evidence=(${replacementEvidence}),0) else 1 end valid
 from maintenance_item i left join conflict_review r on r.id=i.review`)
    .all() as {
    review: string;
    evidence: string | null;
    outcome: string | null;
    state: string | null;
    valid: number;
  }[];
  const captured = new Set(items.map((i) => i.review));
  const visible = new Set(rows.filter((r) => r.live).map((r) => r.id));
  const hidden = alternatives(db);
  const receipts = new Set(hidden.map((a) => a.token));
  const remaining = items.filter((i) =>
    i.outcome === "verified"
      ? !i.evidence || !receipts.has(i.evidence)
      : !i.valid || !i.outcome || i.outcome !== i.state,
  );
  const outstanding = new Set(remaining.map((i) => i.review));
  const updates = new Map<
    string,
    {
      keep: string;
      title: string;
      body: string;
      project: string;
      choices: { id: string; title: string; body: string; point: string; ax: number; bx: number }[];
    }
  >();
  const groups = new Map<string, { title: string; point: string; kind: string; ids: string[] }>();
  const ready: { id: string; reason: string; title: string; ax: number; bx: number }[] = [];
  for (const r of rows) {
    if (!r.live) continue;
    const p = proposal(r);
    if (p && captured.has(r.id))
      ready.push({ id: r.id, reason: p.reason, title: r.leftTitle, ax: r.ax, bx: r.bx });
    if (
      captured.has(r.id) &&
      r.sameScope &&
      r.selectable &&
      r.model === "ai" &&
      r.verdict === "replaced" &&
      r.state === "possible" &&
      r.newer &&
      (r.newer === r.a || r.newer === r.b)
    ) {
      const left = r.newer === r.a;
      const group = updates.get(r.newer) ?? {
        keep: r.newer,
        title: left ? r.leftTitle : r.rightTitle,
        body: left ? r.leftBody : r.rightBody,
        project: r.project ?? "General",
        choices: [],
      };
      group.choices.push({
        id: r.id,
        title: left ? r.rightTitle : r.leftTitle,
        body: left ? r.rightBody : r.leftBody,
        point: r.point ?? "",
        ax: r.ax,
        bx: r.bx,
      });
      updates.set(r.newer, group);
    }
    const kind =
      r.state === "confirmed" || r.model === "checkout" || r.verdict === "conflict"
        ? "question"
        : "suggestion";
    // Same answer and same stated difference. A shared endpoint alone proves nothing.
    const key =
      r.verdict === "replaced" && r.newer && r.point
        ? JSON.stringify([r.newer, r.point, kind])
        : r.id;
    const group = groups.get(key) ?? {
      title: r.newer === r.b ? r.rightTitle : r.leftTitle,
      point: r.point ?? "Compare the original instructions.",
      kind,
      ids: [],
    };
    group.ids.push(r.id);
    groups.set(key, group);
  }
  const history = db
    .prepare(
      `select c.id,c.at,c.actor,c.reason,c.undone,m.title from maintenance_change c left join memory m on m.id=c.keep_id order by c.id desc`,
    )
    .all() as {
    id: number;
    at: string;
    actor: string;
    reason: string;
    undone: string | null;
    title: string | null;
  }[];
  return {
    alternatives: hidden.filter((h) => outstanding.has(h.id)),
    updates: [...updates.values()]
      .filter((g) => g.choices.length > 1)
      .sort((a, b) => b.choices.length - a.choices.length),
    groups: [...groups.values()],
    ready,
    history,
    total: items.length,
    remaining: remaining.length,
    blocked: remaining.filter((i) => !visible.has(i.review)).map((i) => i.review),
    additional: rows.filter((r) => r.live && !captured.has(r.id)).length,
    open: visible.size,
  };
}
export function captureMaintenance(store: Store) {
  return writeTx(store, () => {
    const { db } = store;
    // Explicit capture only. Preserve membership when disabled, collapsed, or no longer eligible.
    if (!db.prepare("select 1 from maintenance_item limit 1").get())
      db.prepare(`insert into maintenance_item(review,a,b,av,bv,captured)
 select id,a,b,av,bv,? from conflict_review where state in ('possible','confirmed')`).run(
        new Date().toISOString(),
      );
    return maintenanceReport(store);
  });
}
const selection = z
  .array(z.object({ id: z.string(), ax: z.int(), bx: z.int() }))
  .min(1)
  .max(5);
export function repairMaintenance(
  store: Store,
  raw: { items: z.input<typeof selection>; keep?: string } | { verify: string; reason: string },
) {
  if ("verify" in raw) {
    const reason = z.string().trim().min(1).max(500).parse(raw.reason);
    return writeTx(store, () => {
      const entry = maintenanceReport(store).alternatives.find((a) => a.token === raw.verify);
      if (!entry) throw changed();
      const at = new Date().toISOString();
      store.db
        .prepare(
          "update maintenance_item set outcome='verified',resolved=?,evidence=? where review=?",
        )
        .run(at, entry.token, entry.id);
      store.db
        .prepare(
          "insert into conflict_action(review,action,caller,reason,at) values(?,'verified','user',?,?)",
        )
        .run(entry.id, reason, at);
      return maintenanceReport(store);
    });
  }
  const items = selection.parse(raw.items);
  const keep = z.string().min(1).optional().parse(raw.keep);
  return writeTx(store, () => {
    const find = store.db.prepare(
      query +
        " and r.id=? and exists(select 1 from maintenance_item i where i.review=r.id and i.outcome is null)",
    );
    for (const item of items) {
      const r = find.get(item.id) as Pair | undefined;
      if (!r || r.ax !== item.ax || r.bx !== item.bx) throw changed();
      apply(store.db, r, "user", keep);
    }
    return maintenanceReport(store);
  });
}
export function undoMaintenance(store: Store, raw: { id: number }) {
  const id = z.int().positive().parse(raw.id);
  return writeTx(store, () => {
    const { db } = store;
    const c = db
      .prepare(`select c.review,c.keep_id k,c.other_id o,c.event_id event from maintenance_change c
 join memory x on x.id=c.keep_id join memory y on y.id=c.other_id
 join conflict_review r on r.id=c.review and r.state='replaced'
 join link l on l.from_id=x.id and l.to_id=y.id and l.kind='supersedes'
 where c.id=? and c.undone is null and ${version("x")}=c.keep_version and ${version("y")}=c.other_version
 and not exists(select 1 from conflict_review q where q.a=r.a and q.b=r.b and q.id!=r.id and q.state in ('possible','confirmed','context','dismissed'))`)
      .get(id) as { review: string; k: string; o: string; event: number } | undefined;
    if (!c || lastEvent(db, c.k, c.o) !== c.event) throw changed();
    const at = new Date().toISOString();
    recordRemovals(
      db,
      [{ from_id: c.k, to_id: c.o, to_type: "memory", kind: "supersedes" }],
      "user",
      "Undo maintenance",
    );
    db.prepare("delete from link where from_id=? and to_id=? and kind='supersedes'").run(c.k, c.o);
    db.prepare("update maintenance_change set undone=? where id=?").run(at, id);
    db.prepare("update maintenance_item set outcome=null,resolved=null where review=?").run(
      c.review,
    );
    db.prepare("update conflict_review set state='possible' where id=?").run(c.review);
    db.prepare(
      "insert into conflict_action(review,action,caller,reason,at) values(?,'undo','user','Undo maintenance',?)",
    ).run(c.review, at);
    return maintenanceReport(store);
  });
}
