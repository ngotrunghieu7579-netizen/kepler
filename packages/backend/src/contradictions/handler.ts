import { randomUUID } from "node:crypto";
import type { Db } from "../db/connection.js";
import { type Store, writeTx } from "../db/open.js";
import { eligible, revision, selectedModel } from "../db/reviews.js";
import type { JobHandler } from "../jobs/worker.js";
import { type Detector, releaseModel, type Score, scorer } from "./model.js";

interface Claim {
  id: string;
  version: number;
  title: string;
  body: string;
  pinned: number;
  kind: string;
  project_id: string | null;
}
interface Neighbor extends Claim {
  similarity: number;
}
const fields = `m.id,m.title,m.body,m.pinned,m.kind,m.project_id,${revision("m")} as version`;
const current = (db: Db, id: string) =>
  db.prepare(`select ${fields} from memory m where m.id=? and ${eligible("m")}`).get(id) as
    | Claim
    | undefined;

const ledTo = (db: Db, a: Claim, b: Claim) =>
  db
    .prepare(`select 1 from link l join memory f on f.id=l.to_id
 where l.kind='supports' and f.failed_why is not null and l.from_id in (?,?) and l.to_id in (?,?) limit 1`)
    .get(a.id, b.id, a.id, b.id);

const text = (m: Claim) => (m.title === m.body ? m.body : `${m.title}\n${m.body}`);
const alreadyReviewed = (db: Db, a: Claim, b: Claim) =>
  db
    .prepare(`select 1 from conflict_review
 where a=? and b=? and av=? and bv=? and state in ('possible','confirmed','dismissed','context') union all select 1 from link where from_id=? and to_id=? and kind='conflicts_with' limit 1`)
    .get(a.id, b.id, a.version, b.version, a.id, b.id);

// Rank *after* isolating the exact project. A missing topic is just another memory.
function neighbors(db: Db, claim: Claim, model: Detector) {
  return db
    .prepare(`select ${fields},1-vec_distance_cosine(v.embedding,source.embedding) as similarity
 from memory s cross join memory_vec source on source.rowid=s.rowid
 join memory m on m.project_id is s.project_id and m.id!=s.id
 cross join memory_vec v on v.rowid=m.rowid
 where s.id=? and ${eligible("m")} and similarity>=?
 order by similarity desc,m.id limit 8`)
    .all(claim.id, model === "small" ? 0.4 : 0.25) as Neighbor[];
}
export function policy(model: Detector, [forward, reverse]: [number, number], similarity: number) {
  const min = Math.min(forward, reverse);
  const score = model === "small" ? min : (forward + reverse) / 2;
  const strong =
    model === "small" ? min >= 0.99 && similarity >= 0.75 : min >= 0.95 && similarity >= 0.4;
  return { warn: score >= (model === "small" ? 0.95 : 0.6), score, strong };
}

export async function compareMemory(store: Store, memoryId: string, model: Detector, score: Score) {
  const { db } = store;
  const source = current(db, memoryId);
  if (!source) return;
  for (const other of neighbors(db, source, model)) {
    const [a, b] = source.id < other.id ? [source, other] : [other, source];
    if (selectedModel(db) !== model) return;
    if (alreadyReviewed(db, a, b)) continue;
    // What was decided because an approach failed is not a claim against it.
    if (ledTo(db, a, b)) continue;
    const left = text(a),
      right = text(b);
    if (model === "small" && /[^a-zA-Z\P{L}]/u.test(left + right)) continue;
    const scores = await score(left, right);
    if (!scores) continue;
    const evidence = policy(model, scores, other.similarity);
    if (!evidence.warn) continue;
    writeTx(store, () => {
      if (
        selectedModel(db) !== model ||
        current(db, a.id)?.version !== a.version ||
        current(db, b.id)?.version !== b.version ||
        alreadyReviewed(db, a, b)
      )
        return;
      db.prepare(`insert into conflict_review(id,a,b,av,bv,model,score,similarity,strong,created)
 values(?,?,?,?,?,?,?,?,?,?)`).run(
        randomUUID(),
        a.id,
        b.id,
        a.version,
        b.version,
        model,
        evidence.score,
        other.similarity,
        Number(evidence.strong),
        new Date().toISOString(),
      );
      db.prepare(
        "insert into change_log(tbl,row_id,op) values ('memory',?,'update'),('memory',?,'update')",
      ).run(a.id, b.id);
    });
  }
}
export const checkConflicts: JobHandler = async (store, payload) => {
  const model = selectedModel(store.db);
  if (model === "off") {
    await releaseModel();
    return "done";
  }
  try {
    const { memoryId } = payload as { memoryId: string };
    await compareMemory(store, memoryId, model, async (a, b) =>
      (await scorer(store.dataDir, model))(a, b),
    );
    return "done";
  } catch {
    await releaseModel();
    // Pause the detector alone. Never send a claim or an inference exception to the logs.
    writeTx(store, () => {
      if (selectedModel(store.db) === model) {
        store.db
          .prepare("insert or replace into meta(key,value) values('conflict_error','1')")
          .run();
      }
    });
    return "wait";
  }
};
