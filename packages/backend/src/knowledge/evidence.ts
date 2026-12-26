import type { Db } from "../db/connection.js";
import { changedDependencies } from "../db/dependencies.js";
import { fileState, fileTitle, memoryFiles } from "../db/memory-files.js";
import { disputes as openDisputes } from "../db/reviews.js";
import { hasLiveReplacer } from "../db/supersedes.js";
import { callScope } from "../provenance/scope.js";
import { type Citation, citation, type Source } from "./synthesis.js";

type Destination = "memory" | "document" | "handoff" | "session" | "skill" | "file";
export type Connection = {
  source: Citation;
  target: {
    id: string;
    title: string;
    type: Destination;
    version?: number;
    path?: string;
    /** The target is a failed approach: the source was decided because of it, not on its strength. */
    failedWhy?: string;
  };
  relation: string;
  via?: string;
  reviewId?: string;
  previous?: Citation;
  matches?: string[];
  review: string | null;
  /** The version of the target memory this link was recorded at. */
  since?: number;
  /** The target's version, when "Still true" for that version can clear this check. */
  confirm?: string;
};
type Edge = {
  fromId: string;
  toId: string;
  kind: string;
  type: Destination;
  stamp: number | string | null;
};
type Resource = {
  id: string;
  title: string;
  version: number | string | null;
  path?: string;
  missing: number;
};
function resources(db: Db, scope: string | null, readWork: boolean) {
  const result = new Map<string, Resource>();
  const include = (sql: string) => {
    for (const r of db.prepare(sql).all(scope) as Resource[]) result.set(r.id, r);
  };
  include(
    `select id,title,path,recycled as missing,(select max(version) from doc_version where doc_id=d.id) version from document d where project_id is ?`,
  );
  include(
    "select id,display_title as title,archived as missing,null version from session_display where project_id is ?",
  );
  include(`select s.id,s.name title,s.content_hash version,(s.archived or s.removed_at is not null) missing from skill s
    where exists(select 1 from skill_install i where i.skill_id=s.id and (i.scope!='project' or i.project_id is ?))`);
  if (readWork)
    include(
      "select id,title,status='archived' as missing,revision version from handoff where project_id is ?",
    );
  return result;
}

// Build a project-local graph inside the same read snapshot as the synthesis. An outside
// claim can invalidate a local one but never supplies a title, identifier or excerpt here.
export function evidence(
  db: Db,
  scope: string | null,
  all: Map<string, Source>,
  readWork: boolean,
) {
  const edges = db
    .prepare(`select l.from_id fromId,l.to_id toId,l.to_type type,l.kind,
 (select coalesce(json_extract(e.stamp,'$.version'), json_extract(e.stamp,'$.revision'),json_extract(e.stamp,'$.contentHash'))
 from link_event e where e.from_id=l.from_id and e.to_id=l.to_id and e.kind=l.kind and e.event='added'
 order by e.id desc limit 1) stamp
 from memory m join link l on l.from_id=m.id
 where m.project_id is ? and l.to_type in ('memory','document','session','handoff','skill')
 and not exists(select 1 from memory f where f.id=l.to_id and f.archived=1 and f.failed_why is not null)`)
    .all(scope) as Edge[];
  const connections: Connection[] = [];
  const dependents = new Map<string, Source[]>();
  const flag = (source: Source, reason: string, conflict = false) => {
    if (source.status === "current" || (conflict && source.status === "review")) {
      source.status = conflict ? "conflicting" : "review";
      source.reason = reason;
    }
  };
  const disputed = new Set<string>();
  const conflicts = db
    .prepare(`select a.id a,b.id b from link l join memory a on a.id=l.from_id
 join memory b on b.id=l.to_id left join project pa on pa.id=a.project_id left join project pb on pb.id=b.project_id
 where l.kind='conflicts_with' and (a.project_id is ? or b.project_id is ?) and a.archived=0 and b.archived=0
 and coalesce(pa.archived,0)=0 and coalesce(pb.archived,0)=0 and not ${hasLiveReplacer("a")} and not ${hasLiveReplacer("b")}`)
    .all(scope, scope) as { a: string; b: string }[];
  for (const { a, b } of conflicts) {
    for (const id of [a, b]) {
      disputed.add(id);
      const source = all.get(id);
      if (source) flag(source, "Conflicts with another active memory", true);
    }
  }
  const disputes = db
    .prepare(
      `select r.id,r.a,r.b,r.model,r.state ${openDisputes} and x.project_id is ? order by (r.model='checkout') desc,r.created desc,r.id`,
    )
    .all(scope) as { id: string; a: string; b: string; model: string; state: string }[];
  const reviewIds = new Map<string, string>();
  for (const { id, a, b, model, state } of disputes) {
    const left = all.get(a),
      right = all.get(b);
    if (!left || !right) continue;
    const reason =
      model === "checkout"
        ? "Conflicting checkout paths. Compare both instructions before choosing a folder."
        : "Possible conflict awaiting a decision";
    disputed.add(a).add(b);
    flag(left, reason);
    flag(right, reason);
    reviewIds.set(JSON.stringify([a, b]), id);
    if (state === "possible")
      edges.push({ fromId: a, toId: b, type: "memory", kind: "possible_conflict", stamp: null });
  }
  const changed = new Set(
    changedDependencies(db, [...all.keys()]).map((d) => JSON.stringify([d.id, d.target])),
  );
  const external = resources(db, scope, readWork);
  const supporting = new Set(["depends_on", "supports", "derived_from"]);
  for (const edge of edges) {
    const source = all.get(edge.fromId);
    if (!source || (edge.type === "handoff" && !readWork)) continue;
    const dest = all.get(edge.toId);
    const other = edge.type === "memory" ? dest : external.get(edge.toId);
    let review: string | null = null;
    let confirm: string | undefined;
    if (supporting.has(edge.kind)) {
      if (dest) {
        let list = dependents.get(dest.id);
        if (!list) {
          list = [];
          dependents.set(dest.id, list);
        }
        list.push(source);
      }
      if (changed.has(JSON.stringify([edge.fromId, edge.toId]))) {
        review = "Dependency evolved since it was checked";
        if (dest?.status !== "superseded" && dest?.status !== "archived")
          confirm = String(dest?.version);
      } else if (dest && (dest.status === "superseded" || dest.status === "archived"))
        review = `Supporting memory is ${dest.status}`;
      else if (other && "missing" in other && other.missing)
        review = "Supporting source is archived or recycled";
      else if (
        edge.kind !== "depends_on" &&
        edge.stamp != null &&
        other?.version != null &&
        (dest ? !(dest.revised <= Number(edge.stamp)) : other.version !== edge.stamp)
      ) {
        review =
          edge.type === "skill"
            ? "Supporting skill changed since it was recorded"
            : `Supporting ${edge.type} changed from v${edge.stamp} to v${other.version}`;
        confirm = String(other.version);
      }
      // Saying the link still holds cannot settle a memory that is disputed itself.
      if (disputed.has(edge.toId)) confirm = undefined;
      if (review) flag(source, review);
    }
    if (!other) continue;
    connections.push({
      source: citation(source),
      target: {
        id: other.id,
        title: other.title,
        type: edge.type,
        ...(dest ? { version: dest.version } : {}),
        ...(dest?.failedWhy ? { failedWhy: dest.failedWhy } : {}),
        ...("path" in other ? { path: other.path } : {}),
      },
      relation: edge.kind,
      ...(edge.kind === "possible_conflict" || edge.kind === "conflicts_with"
        ? { reviewId: reviewIds.get(JSON.stringify([edge.fromId, edge.toId])) }
        : {}),
      review,
      ...(dest && typeof edge.stamp === "number" ? { since: edge.stamp } : {}),
      ...(confirm ? { confirm } : {}),
    });
  }
  for (const f of memoryFiles(db, [...all.keys()])) {
    const source = all.get(f.memoryId);
    if (!source) continue;
    const review = f.changed
      ? f.found === "missing"
        ? "A file it relies on is missing"
        : "A file it relies on changed since it was checked"
      : null;
    if (review) flag(source, review);
    // The file itself is shown only to a connection that may read it.
    if (!callScope().localAccess(scope, f.path)) continue;
    connections.push({
      source: citation(source),
      target: { id: f.path, title: fileTitle(f.path), type: "file", path: f.path },
      relation: "depends_on",
      review: review ?? (f.blocked ? fileState(f).text : null),
      ...(f.changed && f.found && !disputed.has(source.id) ? { confirm: f.found } : {}),
    });
  }
  // A changed source can affect a decision which in turn informs another section.
  // Every node enters the work queue at most once, even for cyclic dependencies.
  const queue = [...all.values()].filter((m) => m.status !== "current");
  for (const m of queue) {
    for (const dependent of dependents.get(m.id) ?? []) {
      if (dependent.status !== "current") continue;
      flag(dependent, "Relies on a memory that needs review");
      queue.push(dependent);
    }
  }
  for (const edge of connections) {
    if (
      edge.target.type === "memory" &&
      supporting.has(edge.relation) &&
      all.get(edge.target.id)?.status !== "current"
    )
      edge.review ??= "Check the supporting memory";
  }
  if (readWork) {
    const work = db
      .prepare(`select h.id,h.title,json_extract(j.value,'$.id') memoryId,json_extract(j.value,'$.stamp') stamp
     from handoff h join handoff_revision r on r.handoff_id=h.id and r.revision=h.revision,
     json_each(r.snapshot,'$.resources') j where h.project_id is ? and h.status in ('open','draft','in_progress')
     and json_extract(j.value,'$.type')='memory'`)
      .all(scope) as { id: string; title: string; memoryId: string; stamp: string }[];
    for (const { id, title, memoryId, stamp } of work) {
      const m = all.get(memoryId);
      if (!m) continue;
      connections.push({
        source: citation(m),
        target: { id, title, type: "handoff" },
        relation: "used_by",
        review:
          m.status !== "current" || !(m.revised <= Number(stamp))
            ? "Handoff relies on a changed memory"
            : null,
      });
    }
  }
  // Discover shared evidence without persisting an invented link. Grouping by target
  // and connecting each further claim to its first peer keeps high fan-out linear.
  const first = new Map<string, Source>();
  const linked = new Set(
    connections
      .filter((e) => e.target.type === "memory")
      .map((e) => JSON.stringify([e.source.id, e.target.id].sort())),
  );
  const pairs = new Set<string>();
  const inferred: Connection[] = [];
  for (const e of connections) {
    if (!supporting.has(e.relation) || e.review || e.target.type === "file") continue;
    const source = all.get(e.source.id);
    if (source?.status !== "current") continue;
    const peer = first.get(e.target.id);
    if (!peer) {
      first.set(e.target.id, source);
      continue;
    }
    const key = JSON.stringify([source.id, peer.id].sort());
    if (peer === source || pairs.has(key) || linked.has(key)) continue;
    pairs.add(key);
    inferred.push({
      source: e.source,
      target: { type: "memory", ...citation(peer) },
      relation: "shared_evidence",
      via: e.target.title,
      review: null,
    });
  }
  return connections.concat(inferred);
}
