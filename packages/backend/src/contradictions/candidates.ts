// Finds, locally, the saved memories worth comparing with a claim. Sends nothing anywhere.
import { randomUUID } from "node:crypto";
import type { Db } from "../db/connection.js";
import { eligible, revision } from "../db/reviews.js";
import type { Claim, Judgement } from "./judge.js";

export interface Candidate extends Claim {
  version: number;
  similarity: number;
  /** The memory's project name, and the claim's; null for general memory. */
  project: string | null;
  claimProject: string | null;
}

const MIN_SIMILARITY = 0.3;
const NEAREST = 20;
/** Other projects and general memory: only what is clearly close. */
const CROSS_SIMILARITY = 0.55;
const CROSS = 4;
const MOST = 28;
/** A word in this many eligible memories of the project, or fewer, ties them together. */
const RARE = 5;
const WORDS = 30;
/** The states that keep a pair closed at these revisions. 'replaced' is not one: see 0026. */
const HELD = "('possible','confirmed','dismissed','context')";

/** Paths, versions, file names, numbers and other identifiers. */
const IDENTIFIER = /\p{N}|[\p{L}\p{N}][._/\\-]+[\p{L}\p{N}]/u;
const words = (text: string) =>
  text
    .split(/[\s,;:!?()[\]{}<>"'`]+/u)
    .map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""))
    .filter((w) => w.length > 1);

/** The words that can tie two memories: identifiers anywhere, names (capitalised) from the title. */
function specific(title: string, body: string) {
  const identifiers = [...new Set(words(`${title}\n${body}`).filter((w) => IDENTIFIER.test(w)))];
  const names = words(title).filter((w) => !IDENTIFIER.test(w) && /\p{Lu}/u.test(w));
  return { identifiers: identifiers.slice(0, WORDS), names: [...new Set(names)].slice(0, WORDS) };
}

/**
 * Up to 28 eligible memories: the nearest in the claim's own project (null: general memory), with
 * `elsewhere` a few very close ones from other projects, and those of its project that share a rare
 * word. Pairs already answered are dropped after the limits, so a rerun never digs further down.
 * `elsewhere` stays off before a save: 'same' as another project's memory must not stop one.
 */
export function candidates(
  db: Db,
  claim: { id?: string; title: string; body: string; projectId: string | null },
  vector: Float32Array,
  elsewhere = false,
): Candidate[] {
  const id = claim.id ?? "";
  const home = db.prepare("select name,archived from project where id=?").get(claim.projectId) as
    | { name: string; archived: number }
    | undefined;
  // Nothing of a hidden project is sent, so its claims are compared with nothing.
  if (home?.archived) return [];
  // A claim that is not saved yet has no row: nothing below matches its temporary id.
  const own =
    (db
      .prepare(`select ${revision("m")} from memory m where m.id=?`)
      .pluck()
      .get(id) as number) ?? 0;
  const pair = (
    table: string,
  ) => `select 1 from ${table} j where j.a=min(m.id,@id) and j.b=max(m.id,@id)
 and j.av=case when m.id<@id then ${revision("m")} else @own end
 and j.bv=case when m.id<@id then @own else ${revision("m")} end`;
  const select = `select m.id,m.title,m.body,m.kind,m.created_at as createdAt,${revision("m")} as version,
 1-vec_distance_cosine(v.embedding,@vector) as similarity,
 (select p.name from project p where p.id=m.project_id) as project,@home as claimProject,
 (exists(select 1 from link l where l.kind in ('conflicts_with','supersedes')
   and ((l.from_id=@id and l.to_id=m.id) or (l.from_id=m.id and l.to_id=@id)))
  or exists(${pair("conflict_judged")})
  or exists(${pair("conflict_review")} and j.state in ${HELD})
  or exists(select 1 from conflict_unanswerable u where u.memory_id=m.id and u.version=${revision("m")})) as done
 from memory m cross join memory_vec v on v.rowid=m.rowid
 where m.id!=@id and ${eligible("m")}`;
  type Row = Candidate & { done: number };
  const open = (rows: Row[]): Candidate[] =>
    rows.filter((r) => !r.done).map(({ done: _, ...c }) => c);
  const args = {
    id,
    own,
    project: claim.projectId,
    home: home?.name ?? null,
    vector: Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength),
  };
  const nearest = (scope: string, min: number, limit: number) =>
    db
      .prepare(
        `select * from (${select} and m.project_id ${scope} @project) where similarity>=@min
 order by similarity desc,id limit ${limit}`,
      )
      .all({ ...args, min }) as Row[];
  const found = [
    ...nearest("is", MIN_SIMILARITY, NEAREST),
    ...(elsewhere ? nearest("is not", CROSS_SIMILARITY, CROSS) : []),
  ];

  const holders = db
    .prepare(
      `select m.id from memory_fts join memory m on m.rowid=memory_fts.rowid
 where memory_fts match ? and m.project_id is ? and m.id!=? and ${eligible("m")} limit ${RARE + 1}`,
    )
    .pluck();
  const shared = new Set<string>();
  const { identifiers, names } = specific(claim.title, claim.body);
  for (const word of [...identifiers, ...names]) {
    // Quoted and without *, so "handler.ts" is that phrase, not every word starting like it.
    const phrase = `"${word.replaceAll('"', '""')}"`;
    const all = holders.all(phrase, claim.projectId, id) as string[];
    // The saved claim holds its own word.
    if (all.length + (own ? 1 : 0) > RARE) continue;
    // An identifier counts wherever it stands, a name only when both titles hold it.
    const ids = IDENTIFIER.test(word)
      ? all
      : (holders.all(`title : ${phrase}`, claim.projectId, id) as string[]);
    for (const x of ids) shared.add(x);
  }
  for (const c of found) shared.delete(c.id);
  if (!shared.size) return open(found);
  const more = db
    .prepare(
      `select * from (${select} and m.id in (select value from json_each(@ids))) order by similarity desc,id limit ${MOST - found.length}`,
    )
    .all({ ...args, ids: JSON.stringify([...shared]) }) as Row[];
  return open([...found, ...more]);
}

/**
 * Stores what was judged, 'fine' included, and a suggestion for each of the others. Pairs whose
 * memories changed since `versions` was read are skipped. Call inside the caller's writeTx.
 */
export function recordJudgements(
  db: Db,
  judgements: Judgement[],
  versions: Map<string, number>,
  similarity: (a: string, b: string) => number,
): void {
  const current = db.prepare(
    `select ${revision("m")} from memory m where m.id=? and ${eligible("m")}`,
  );
  const linked = db.prepare(
    "select 1 from link where kind in ('conflicts_with','supersedes') and ((from_id=@a and to_id=@b) or (from_id=@b and to_id=@a))",
  );
  const judged = db.prepare(
    "insert or ignore into conflict_judged(a,b,av,bv,verdict,at) values(?,?,?,?,?,?)",
  );
  // pending_pair ignores a pair the user already decided at these revisions.
  const review =
    db.prepare(`insert or ignore into conflict_review(id,a,b,av,bv,model,score,similarity,strong,created,verdict,newer,point)
 values(?,?,?,?,?,'ai',1,?,?,?,?,?,?)`);
  const changed = db.prepare(
    "insert into change_log(tbl,row_id,op) values ('memory',?,'update'),('memory',?,'update')",
  );
  const at = new Date().toISOString();
  for (const j of judgements) {
    const [a, b] = j.claim < j.other ? [j.claim, j.other] : [j.other, j.claim];
    // A move between projects is a new revision, so the version check covers it.
    const x = current.pluck().get(a) as number | undefined;
    const y = current.pluck().get(b) as number | undefined;
    if (a === b || x === undefined || y === undefined) continue;
    if (x !== versions.get(a) || y !== versions.get(b)) continue;
    if (linked.get({ a, b })) continue;
    if (!judged.run(a, b, x, y, j.verdict, at).changes) continue;
    if (j.verdict === "fine") continue;
    const added = review.run(
      randomUUID(),
      a,
      b,
      x,
      y,
      similarity(a, b),
      Number(j.verdict === "conflict" || j.verdict === "replaced"),
      at,
      j.verdict,
      j.newer,
      j.point,
    ).changes;
    if (added) changed.run(a, b);
  }
}
