// The conflict job compares up to twelve claims and verifies the flagged pairs together.

import { ask as realAsk } from "../ai/ask.js";
import { waitOrThrow } from "../ai/outcome.js";
import type { Ask } from "../ai/types.js";
import type { Db } from "../db/connection.js";
import { writeTx } from "../db/open.js";
import { eligible, revision, upkeepOn } from "../db/reviews.js";
import { storedVector } from "../db/topics.js";
import { enqueue } from "../jobs/queue.js";
import type { JobHandler } from "../jobs/worker.js";
import { autoMaintain } from "../maintenance/library.js";
import { type Candidate, candidates, recordJudgements } from "./candidates.js";
import { comparisonGuard } from "./guard.js";
import { buildRequest, type Group, judge, MAX_GROUPS } from "./judge.js";
import { blameContent, doubtful, halves, unusable, usableReply } from "./unusable.js";

/** How many waiting jobs are looked at to fill one call. */
const SCAN = 128;

interface Loaded {
  group: Group & { claim: { version: number }; neighbours: Candidate[] };
  pairs: string[];
}
const key = (a: string, b: string) => (a < b ? `${a}\n${b}` : `${b}\n${a}`);

/** Ahead of ordinary checks, so the cause is found before others pay for it too. */
const NARROW_PRIORITY = 5;

/**
 * Refused whole, in both halves and in all four quarters: the memory itself is the cause. With up
 * to three bad neighbours at least one quarter is clean, so an innocent memory is not blamed.
 */
const BLAME_AFTER = 7;

/** Two made-up memories for the check that the model still answers (doubtful). */
const SAMPLE: Group[] = [
  {
    claim: {
      id: "sample-1",
      title: "Tea is served at four",
      body: "Tea is served at four.",
      kind: "fact",
      createdAt: "2026-01-01",
    },
    neighbours: [
      {
        id: "sample-2",
        title: "The garden has a pond",
        body: "The garden has a pond.",
        kind: "fact",
        createdAt: "2026-01-02",
      },
    ],
  },
];

/** What a model that turns out to be broken wrote off is taken back, and queued to be asked again. */
function takeBack(db: Db, since: string, current: string): void {
  const ids = db
    .prepare(
      `select memory_id from conflict_unanswerable where at>=@since
 union select a from conflict_judged where verdict='skipped' and at>=@since
 union select b from conflict_judged where verdict='skipped' and at>=@since
 union select memory_id from conflict_narrow`,
    )
    .pluck()
    .all({ since }) as string[];
  // The running job queues itself again.
  for (const memoryId of ids)
    if (memoryId !== current) enqueue(db, "check_conflicts", { memoryId });
  db.prepare("delete from conflict_unanswerable where at>=?").run(since);
  db.prepare("delete from conflict_judged where verdict='skipped' and at>=?").run(since);
  db.prepare("delete from conflict_narrow").run();
}

/** A memory whose call came back unusable: it is asked alone, its neighbours in ever smaller parts. */
interface Narrow {
  /** Parts still to ask, each a list of neighbour ids, widest first. */
  queue: string[][];
  failures: number;
  /** Some part was answered, so the memory itself is not the cause. */
  cleared: boolean;
}

function readNarrow(db: Db, id: string, version: number): Narrow | null {
  const state = db
    .prepare("select state from conflict_narrow where memory_id=? and version=?")
    .pluck()
    .get(id, version) as string | undefined;
  return state ? (JSON.parse(state) as Narrow) : null;
}

/** A memory can be deleted while the call about it runs. */
const exists = (db: Db, id: string) =>
  db.prepare("select 1 from memory where id=?").get(id) !== undefined;

/** Keeps what is left to ask, and queues the next call as its own job: no try is used up. */
function saveNarrow(db: Db, id: string, version: number, narrow: Narrow | null): void {
  if (narrow?.queue.length && exists(db, id))
    db.prepare("insert or replace into conflict_narrow(memory_id,version,state) values(?,?,?)").run(
      id,
      version,
      JSON.stringify(narrow),
    );
  else db.prepare("delete from conflict_narrow where memory_id=?").run(id);
}
const again = (db: Db, memoryId: string) =>
  enqueue(db, "check_conflicts", { memoryId }, { priority: NARROW_PRIORITY });

/** A memory's first smaller try: by itself, all its neighbours at once. */
const alone = (group: Loaded["group"]): Narrow => ({
  queue: [group.neighbours.map((n) => n.id)],
  failures: 0,
  cleared: false,
});

function leaveOut(db: Db, id: string, version: number): void {
  // The cause is found: memories still waiting to be asked by themselves can share calls again.
  db.prepare("delete from conflict_narrow where json_extract(state,'$.failures')=0").run();
  db.prepare(
    "insert or replace into conflict_unanswerable(memory_id,version,at) values(?,?,?)",
  ).run(id, version, new Date().toISOString());
}

/** The part just asked brought nothing usable: split it, or record what it isolates. */
function narrowDown(db: Db, first: Loaded, narrow: Narrow, asked: string[]): void {
  const { id, version } = first.group.claim;
  narrow.queue.shift();
  narrow.failures++;
  if (!narrow.cleared && narrow.failures >= BLAME_AFTER) {
    leaveOut(db, id, version);
    saveNarrow(db, id, version, null);
    return;
  }
  if (asked.length > 1) narrow.queue.push(...halves(asked));
  else if (exists(db, asked[0] as string)) {
    const other = first.group.neighbours.find((n) => n.id === asked[0]) as Candidate;
    const [a, b, av, bv] =
      id < other.id
        ? [id, other.id, version, other.version]
        : [other.id, id, other.version, version];
    db.prepare(
      "insert or ignore into conflict_judged(a,b,av,bv,verdict,at) values(?,?,?,?,'skipped',?)",
    ).run(a, b, av, bv, new Date().toISOString());
    // The memory answers with others, so it is the neighbour: the rest can be asked as usual.
    if (narrow.cleared) {
      leaveOut(db, other.id, other.version);
      narrow.queue = [];
    }
  }
  saveNarrow(db, id, version, narrow);
  again(db, id);
}

/** A memory with its neighbours, or null when it cannot be compared (gone, hidden, no vector). */
function load(db: Db, id: string, dataDir: string): Loaded | null {
  const claim = db
    .prepare(
      `select m.id,m.title,m.body,m.kind,m.created_at as createdAt,m.project_id as projectId,
 ${revision("m")} as version from memory m where m.id=? and ${eligible("m")}
 and not exists(select 1 from conflict_unanswerable u where u.memory_id=m.id and u.version=${revision("m")})`,
    )
    .get(id) as (Loaded["group"]["claim"] & { projectId: string | null }) | undefined;
  const vector = claim && storedVector(db, id);
  if (!claim || !vector) return null;
  const neighbours = candidates(db, claim, vector, true, { dataDir });
  return { group: { claim, neighbours }, pairs: neighbours.map((n) => key(claim.id, n.id)) };
}

export function checkConflicts(ask: Ask = realAsk): JobHandler {
  return async (store, payload) => {
    const { db } = store;
    const { memoryId } = payload as { memoryId: string };
    if (!upkeepOn(db)) return "done";
    // No vector yet: the embed job queues another check once it has one.
    const first = load(db, memoryId, store.dataDir);
    if (!first?.pairs.length) return "done";
    const { claim } = first.group;

    // While narrowing, only the next part is asked, and no other memory joins.
    const narrow = readNarrow(db, memoryId, claim.version);
    const neighbours: Candidate[] = first.group.neighbours; // filter() would widen the type
    let part: Candidate[] = [];
    while (narrow?.queue.length && !part.length) {
      part = neighbours.filter((n) => narrow.queue[0]?.includes(n.id));
      if (!part.length) narrow.queue.shift();
    }
    const narrowing = part.length > 0;
    // Pack whole notes. A planned split must not burn a failed attempt, or
    // cache a "fine" answer about a prefix of a longer note.
    const pending = narrowing ? part : neighbours;
    const plan = buildRequest([{ claim, neighbours: pending }]);
    if (!plan.asked.size) throw new Error("No conflict pair fits the request.");
    part = pending.filter((n) => plan.asked.has(key(claim.id, n.id)));
    if (narrowing && narrow && plan.trimmed) {
      const rest = pending.filter((n) => !plan.asked.has(key(claim.id, n.id)));
      narrow.queue.splice(
        0,
        1,
        part.map((n) => n.id),
        rest.map((n) => n.id),
      );
    }
    const batch = [{ group: { claim, neighbours: part }, pairs: [...plan.asked.keys()] }];
    const extras: { job: number; loaded: Loaded }[] = [];
    const waiting = db
      .prepare(
        `select id,payload from job where kind='check_conflicts' and status='queued' and run_after<=?
 order by priority desc,run_after,id limit ${SCAN}`,
      )
      .all(new Date().toISOString()) as { id: number; payload: string }[];
    // Prefer neighbours of this claim. Their shared text is sent once in a batch.
    // Always process the queue head first, so unrelated jobs cannot starve.
    const nearby = new Set(neighbours.map((n) => n.id));
    // Rank cheap IDs first. Limit the expensive vector/FTS lookups as before.
    const ranked = narrowing
      ? []
      : waiting
          .map((job) => ({ job, id: JSON.parse(job.payload).memoryId as string }))
          .sort((a, b) => Number(nearby.has(b.id)) - Number(nearby.has(a.id)));
    for (const { job, id } of ranked.slice(0, 40)) {
      if (id === memoryId) continue;
      if (batch.length >= MAX_GROUPS) break;
      const loaded = load(db, id, store.dataDir);
      // Its own run ends it, or narrows it.
      if (!loaded || readNarrow(db, id, loaded.group.claim.version)) continue;
      if (loaded.pairs.length) {
        if (buildRequest([...batch, loaded].map((b) => b.group)).trimmed) continue;
        batch.push(loaded);
      }
      // Nothing left to compare is answered already, and costs nothing.
      extras.push({ job: job.id, loaded });
    }

    const groups = batch.map((b) => b.group);
    const versions = new Map<string, number>();
    const similarity = new Map<string, number>();
    for (const { group } of batch) {
      for (const c of [group.claim, ...group.neighbours])
        if (!versions.has(c.id)) versions.set(c.id, (c as { version: number }).version);
      for (const n of group.neighbours) similarity.set(key(group.claim.id, n.id), n.similarity);
    }
    const guard = comparisonGuard(store, ask, versions);
    let result = await judge(store, guard.ask, groups, "conflicts");
    // The next unusable reply writes something off. One that could not be read may be a slip.
    const final =
      batch.length === 1 &&
      ((batch[0] as Loaded).pairs.length === 1 ||
        (narrowing && !narrow?.cleared && (narrow?.failures ?? 0) + 1 >= BLAME_AFTER));
    if (result.kind === "invalid" && !result.verificationError && final)
      result = await judge(store, guard.ask, groups, "conflicts");
    if (!upkeepOn(db)) return "done";
    if (result.kind !== "ok") {
      if (result.verificationError) return waitOrThrow(result);
      // Bad citations are a model error. Do not mark an entire memory as
      // unanswerable, which would also suppress its other comparisons.
      if (result.kind === "invalid" && "evidenceError" in result) return waitOrThrow(result);
      if (!unusable(result)) return waitOrThrow(result);
      if (doubtful(db, "conflicts")) {
        const sample = await judge(store, ask, SAMPLE, "conflicts");
        if (sample.kind === "ok") writeTx(store, () => usableReply(db, "conflicts"));
        else if (!unusable(sample)) return waitOrThrow(sample);
      }
      const blamed = writeTx(store, () => {
        if (!upkeepOn(db)) return true;
        if (!blameContent(db, "conflicts", (since) => takeBack(db, since, memoryId))) return false;
        // A change during the call has queued its own check.
        const now = db.prepare(`select ${revision("m")} from memory m where m.id=?`).pluck();
        if (now.get(memoryId) !== claim.version) return true;
        const state = narrowing ? (narrow as Narrow) : alone(first.group);
        if (!narrowing && plan.trimmed) {
          state.queue = [
            part.map((n) => n.id),
            neighbours.filter((n) => !plan.asked.has(key(claim.id, n.id))).map((n) => n.id),
          ];
        }
        // A call for this memory alone already was the first part: splitting it is next.
        if (narrowing || batch.length === 1)
          narrowDown(
            db,
            first,
            state,
            part.map((n) => n.id),
          );
        else {
          // Any memory in the call may be the cause, so each of them is next asked by itself.
          for (const { loaded } of extras)
            saveNarrow(db, loaded.group.claim.id, loaded.group.claim.version, alone(loaded.group));
          saveNarrow(db, memoryId, claim.version, state);
          again(db, memoryId);
        }
        return true;
      });
      return blamed ? "done" : waitOrThrow(result);
    }

    if (!guard.current()) return { waitUntil: new Date(Date.now() + 5000) };
    const answered = new Set(result.judgements.map((j) => key(j.claim, j.other)));
    const missing = (batch[0] as Loaded).pairs.filter((p) => !answered.has(p)).length;
    writeTx(store, () => {
      if (!upkeepOn(db)) return;
      usableReply(db, "conflicts");
      const created = recordJudgements(
        db,
        result.judgements,
        versions,
        (a, b) => similarity.get(key(a, b)) ?? 0,
      );
      if (result.complete) autoMaintain(store, created, guard.grant);
      if (!missing && plan.trimmed && !narrowing && exists(db, memoryId)) again(db, memoryId);
      const now = db.prepare(`select ${revision("m")} from memory m where m.id=?`).pluck();
      const done = db.prepare("delete from job where id=? and status='queued'");
      for (const { job, loaded } of extras) {
        const { id, version } = loaded.group.claim;
        // A change during the call reuses this queued job (0011), so it must stay.
        if (loaded.pairs.every((p) => answered.has(p)) && now.get(id) === version) done.run(job);
      }
    });
    // Unanswered pairs are not 'fine'. The retry asks only for them; after five tries the job fails.
    // Extras keep their own jobs.
    if (missing) throw new Error(`AI call invalid: ${missing} pairs left unanswered.`);
    if (narrow) {
      writeTx(store, () => {
        narrow.queue.shift();
        narrow.cleared = true;
        saveNarrow(db, memoryId, claim.version, narrowing ? narrow : null);
        if (narrowing && narrow.queue.length) again(db, memoryId);
      });
    }
    return "done";
  };
}
