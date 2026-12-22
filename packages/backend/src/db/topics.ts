import { randomUUID } from "node:crypto";
import { KeplerError } from "../errors.js";
import { decide, scoreTopics, unit } from "../search/topic-score.js";
import type { Caller } from "../types.js";
import type { Db } from "./connection.js";
import { foldProjectName, oneLine } from "./fold.js";
import { topicTree } from "./topic-tree.js";

export interface Topic {
  id: string;
  projectId: string | null;
  name: string;
  slot: number;
  creator: string;
  /** Names the topic had before a rename or a merge. They still lead here. */
  aliases: string[];
  /**
   * The topic this one sits under, in the same scope (migration 0023). Left out for a top-level
   * topic, so a state read before 0023 (an undo snapshot) is the same top-level tree.
   */
  parentId?: string | null;
}
export interface Membership {
  memoryId: string;
  topicId: string;
  actor: string;
}

/** Where Kepler put a new memory, and why. Returned by memory_save. */
export type TopicPlacement =
  | {
      status: "assigned";
      topicId: string;
      name: string;
      /** name or alias: the topic hint matched it. meaning: close to its memories. created: the user named a new topic. */
      by: "name" | "alias" | "meaning" | "created";
      score?: number;
    }
  | {
      status: "unassigned";
      /**
       * no_topics: this scope has none. pending: no vector yet (the app, or no search model), so
       * it is judged by meaning once, when it is embedded. failed: placement hit an error; the
       * memory is saved anyway.
       */
      reason: UnassignedReason;
      note: string;
    };
/** Which secondary topics a save's also_topics hints led to, and why the others didn't (#29). */
export interface SecondaryPlacement {
  filed: { topicId: string; name: string; by: "name" | "alias" }[];
  skipped: { hint: string; reason: "no_match" | "home" | "no_home" | "limit" | "failed" }[];
}
export type UnassignedReason =
  | "no_topics"
  | "pending"
  | "no_match"
  | "ambiguous"
  | "too_few_members"
  | "failed";

export function topicRows(db: Db, projectId?: string | null) {
  const clause = projectId === undefined ? "" : " where t.project_id is ?";
  const args = projectId === undefined ? [] : [projectId];
  const aliases = new Map<string, string[]>();
  for (const a of db
    .prepare(
      "select a.topic_id as topicId,a.name from topic_alias a join topic t on t.id=a.topic_id" +
        clause +
        " order by a.rowid",
    )
    .all(...args) as { topicId: string; name: string }[])
    aliases.set(a.topicId, [...(aliases.get(a.topicId) ?? []), a.name]);
  const topics = (
    db
      .prepare(
        "select t.id,t.project_id as projectId,t.name,t.slot,t.creator,t.parent_id as parentId from topic t" +
          clause +
          " order by t.project_id,t.slot",
      )
      .all(...args) as (Omit<Topic, "aliases" | "parentId"> & { parentId: string | null })[]
  ).map(
    ({ parentId, ...t }): Topic => ({
      ...t,
      aliases: aliases.get(t.id) ?? [],
      ...(parentId ? { parentId } : {}),
    }),
  );
  const members = db
    .prepare(
      "select memory_id as memoryId,topic_id as topicId,actor from topic_member join topic t on t.id=topic_id" +
        clause +
        " order by memory_id",
    )
    .all(...args) as Membership[];
  // Secondary topics (issue #29): navigation only. A memory's home stays in members.
  const refs = db
    .prepare(
      "select memory_id as memoryId,topic_id as topicId,actor from topic_ref join topic t on t.id=topic_id" +
        clause +
        " order by memory_id,topic_id",
    )
    .all(...args) as Membership[];
  return { topics, members, refs };
}

/** The most secondary topics one memory may have (issue #29). */
export const MAX_SECONDARY = 3;

/**
 * Lists a memory in a secondary topic too. The 0012 triggers skip a memory with no home, or the
 * home itself, so this is true only when a new row was written.
 */
export function addRef(db: Db, memoryId: string, topicId: string, actor: string): boolean {
  return (
    db
      .prepare("insert or ignore into topic_ref(memory_id,topic_id,actor) values(?,?,?)")
      .run(memoryId, topicId, actor).changes > 0
  );
}

/**
 * The key two topic names share when they name the same subject: folded like project names, and
 * blind to spaces, hyphens and underscores ("Front-end", "front end", "frontend"). Everything else
 * stays: "C++" is not "C#", and "Release 1.2" is not "Release 12".
 */
export function topicKey(name: string): string {
  const folded = foldProjectName(name).normalize("NFKC");
  return folded.replace(/[\s\-_]/gu, "") || folded;
}

/**
 * The topic a name leads to in one scope: its exact name, then an old name, then a name that
 * differs only in separators. Two different topics on the loose key is no answer.
 */
export function matchTopicName(
  topics: readonly Topic[],
  name: string,
): { topic: Topic; by: "name" | "alias" } | undefined {
  const folded = foldProjectName(name);
  const exact = topics.find((t) => foldProjectName(t.name) === folded);
  if (exact) return { topic: exact, by: "name" };
  const alias = topics.filter((t) => t.aliases.some((a) => foldProjectName(a) === folded));
  if (alias.length === 1 && alias[0]) return { topic: alias[0], by: "alias" };
  const key = topicKey(name);
  const loose = topics.filter(
    (t) => topicKey(t.name) === key || t.aliases.some((a) => topicKey(a) === key),
  );
  const only = loose[0];
  if (loose.length !== 1 || !only) return undefined;
  return { topic: only, by: topicKey(only.name) === key ? "name" : "alias" };
}

export function findTopic(db: Db, projectId: string | null, name: string) {
  return db
    .prepare("select id from topic where project_id is ? and folded=?")
    .get(projectId, foldProjectName(name)) as { id: string } | undefined;
}

export function insertTopic(
  db: Db,
  projectId: string | null,
  name: string,
  creator: string,
  original?: Partial<Topic> & Pick<Topic, "id" | "slot">,
) {
  const folded = foldProjectName(name);
  if (!folded) throw new KeplerError("invalid", "Choose a name for the topic.");
  if (findTopic(db, projectId, name))
    throw new KeplerError("conflict", "There is already a topic with that name.");
  const id = original?.id ?? randomUUID();
  const slot =
    original?.slot ??
    (
      db
        .prepare("select coalesce(max(slot),-1)+1 as slot from topic where project_id is ?")
        .get(projectId) as { slot: number }
    ).slot;
  db.prepare("insert into topic(id,project_id,name,folded,slot,creator) values(?,?,?,?,?,?)").run(
    id,
    projectId,
    oneLine(name),
    folded,
    slot,
    creator,
  );
  // An undo puts the old names back too (a snapshot from before migration 0010 has none).
  if (original?.aliases?.length) setAliases(db, { id, name }, original.aliases);
  return id;
}

/** Sets a topic's old names, without its current name and without repeats. */
export function setAliases(db: Db, topic: Pick<Topic, "id" | "name">, aliases: string[]) {
  const seen = new Set([foldProjectName(topic.name)]);
  db.prepare("delete from topic_alias where topic_id=?").run(topic.id);
  const insert = db.prepare("insert into topic_alias(topic_id,name,folded) values(?,?,?)");
  for (const alias of aliases.map(oneLine)) {
    const folded = foldProjectName(alias);
    if (!folded || seen.has(folded)) continue;
    seen.add(folded);
    insert.run(topic.id, alias, folded);
  }
}

/** Embedded vectors of a scope's active topic members, unit length. */
function memberVectors(db: Db, projectId: string | null) {
  const rows = db
    .prepare(`
    select tm.topic_id as topicId, v.embedding from topic_member tm
    join topic t on t.id=tm.topic_id
    join memory m on m.id=tm.memory_id
    cross join memory_vec v on v.rowid=m.rowid
    where t.project_id is ? and m.archived=0 and m.kind!='session_summary'
  `)
    .all(projectId) as { topicId: string; embedding: Buffer }[];
  const out: { topicId: string; vector: Float32Array }[] = [];
  for (const r of rows) {
    const vector = unit(new Float32Array(new Uint8Array(r.embedding).buffer));
    if (vector) out.push({ topicId: r.topicId, vector });
  }
  return out;
}

/** A stored memory vector, unit length, or null when it isn't embedded yet. */
export function storedVector(db: Db, memoryId: string): Float32Array | null {
  const row = db
    .prepare(
      "select v.embedding from memory m cross join memory_vec v on v.rowid=m.rowid where m.id=?",
    )
    .get(memoryId) as { embedding: Buffer } | undefined;
  return row ? unit(new Float32Array(new Uint8Array(row.embedding).buffer)) : null;
}

/**
 * Judges which existing topic a memory clearly belongs to by meaning, compared with the stored
 * vectors of each topic's members in one scope (never another project's). The members are read
 * once, so one judge can weigh many memories. `except` leaves one topic out: the memory's own,
 * when asking whether it belongs somewhere else. See search/topic-score.ts.
 */
export function topicJudge(db: Db, projectId: string | null) {
  const members = memberVectors(db, projectId);
  return (vector: Float32Array, except?: string) => {
    const target = unit(vector);
    const pool = except ? members.filter((m) => m.topicId !== except) : members;
    return decide(target ? scoreTopics(target, pool) : []);
  };
}

// Both the proposal preview and the agent's write must reach the same placement decision.
// Reuse this snapshot's judge and score each source at most once across overlapping offers.
export function newTopicPlacement(db: Db, projectId: string | null, topics: readonly Topic[]) {
  const tree = topicTree(topics);
  const results = new Map<string, string | null>();
  let judge: ReturnType<typeof topicJudge> | undefined;
  return (id: string, home: string | undefined, parentId: string | null) => {
    if (!topics.length) return null;
    if (!results.has(id)) {
      const vector = storedVector(db, id);
      if (vector) judge ??= topicJudge(db, projectId);
      const placed = vector && judge ? judge(vector, home) : null;
      results.set(id, placed?.topicId ?? null);
    }
    const match = results.get(id);
    return match && match !== parentId && !(parentId && tree.ancestors(parentId).includes(match))
      ? match
      : null;
  };
}

/** The scope's topics with their old names, without reading memberships. */
function scopeTopics(db: Db, projectId: string | null): Topic[] {
  const topics = db
    .prepare(
      "select id,project_id as projectId,name,slot,creator,parent_id as parentId from topic where project_id is ? order by slot",
    )
    .all(projectId) as (Omit<Topic, "aliases" | "parentId"> & { parentId: string | null })[];
  const aliases = db.prepare("select name from topic_alias where topic_id=? order by rowid");
  return topics.map(({ parentId, ...t }) => ({
    ...t,
    aliases: (aliases.all(t.id) as { name: string }[]).map((a) => a.name),
    ...(parentId ? { parentId } : {}),
  }));
}

/** A name the user gives a topic stops being another topic's old name in that scope. */
export function claimTopicName(db: Db, projectId: string | null, owner: string, name: string) {
  db.prepare(
    "delete from topic_alias where folded=? and topic_id<>? and topic_id in (select id from topic where project_id is ?)",
  ).run(foldProjectName(name), owner, projectId);
}

const NOTES: Record<UnassignedReason, string> = {
  no_topics: "Kept loose in the asteroid belt: there are no topics here yet.",
  pending:
    "Kept loose for now: no topic has that name. Once the search model has read the memory, Memento compares it with the topics here, once, and files it only if one clearly fits.",
  no_match: "Kept loose in the asteroid belt: no existing topic fits it closely enough.",
  ambiguous: "Kept loose in the asteroid belt: it fits more than one topic about equally.",
  too_few_members:
    "Kept loose in the asteroid belt: the closest topic has too few memories to judge by meaning yet.",
  failed: "Kept loose in the asteroid belt: Memento couldn't check the topics this time.",
};
export const unassigned = (reason: UnassignedReason): TopicPlacement => ({
  status: "unassigned",
  reason,
  note: `${NOTES[reason]} The memory is saved either way, and saving never creates a topic.`,
});

/**
 * Files a just-saved memory under an existing topic, or leaves it in the asteroid belt (topic
 * governance, issue #28). Runs inside the save's transaction, after the memory is written; the
 * caller wraps it in a savepoint, so a failure here can never lose the memory.
 *
 * - A topic name the user (the app) gives is found or created: manual control.
 * - Everyone else (every agent, the summarizer): a hint leads to a topic only by its name or an
 *   old name. Kepler never creates a topic here.
 * - Then the memory's own vector, when there is one, is compared with the scope's topics. With no
 *   vector yet (the app never loads the model, or it isn't installed), the memory is marked to be
 *   judged once, when embed_memory has made its vector (placePending).
 */
export function placeMemory(
  db: Db,
  p: {
    projectId: string | null;
    memoryId: string;
    hint?: string;
    vector: Float32Array | null;
    caller: Caller;
  },
): TopicPlacement {
  const topics = scopeTopics(db, p.projectId);
  if (p.hint) {
    const named = matchTopicName(topics, p.hint);
    if (named) {
      fileUnder(db, p.memoryId, named.topic.id, p.caller);
      return { status: "assigned", topicId: named.topic.id, name: named.topic.name, by: named.by };
    }
    if (p.caller === "user") {
      const id = insertTopic(db, p.projectId, p.hint, p.caller);
      claimTopicName(db, p.projectId, id, p.hint);
      fileUnder(db, p.memoryId, id, p.caller);
      return { status: "assigned", topicId: id, name: oneLine(p.hint), by: "created" };
    }
  }
  if (!p.vector) {
    db.prepare("insert or replace into topic_pending(memory_id,actor) values(?,?)").run(
      p.memoryId,
      p.caller,
    );
    return unassigned("pending");
  }
  if (!topics.length) return unassigned("no_topics");
  return fileByMeaning(db, p.projectId, p.memoryId, p.vector, p.caller, topics);
}

/**
 * Lists a just-saved memory in the existing topics its also_topics hints name (issue #29), after
 * its home was placed. A hint leads to a topic only by its name or an old name, for every caller
 * (the user too): a secondary topic never creates a topic, and is never chosen by meaning. With no
 * home the memory stays loose, so every hint is skipped. Hints that lead to the same topic count
 * once, in the order given, and at most MAX_SECONDARY are kept.
 */
export function fileSecondary(
  db: Db,
  p: { projectId: string | null; memoryId: string; hints: string[]; caller: Caller },
): SecondaryPlacement {
  const filed: SecondaryPlacement["filed"] = [];
  const skipped: SecondaryPlacement["skipped"] = [];
  const home = db
    .prepare("select topic_id from topic_member where memory_id=?")
    .pluck()
    .get(p.memoryId) as string | undefined;
  if (!home) return { filed, skipped: p.hints.map((hint) => ({ hint, reason: "no_home" })) };
  const topics = scopeTopics(db, p.projectId);
  const seen = new Set<string>();
  let count = db
    .prepare("select count(*) from topic_ref where memory_id=?")
    .pluck()
    .get(p.memoryId) as number;
  for (const hint of p.hints) {
    const named = matchTopicName(topics, hint);
    if (!named) skipped.push({ hint, reason: "no_match" });
    else if (named.topic.id === home) skipped.push({ hint, reason: "home" });
    else if (seen.has(named.topic.id)) continue;
    else if (count >= MAX_SECONDARY) skipped.push({ hint, reason: "limit" });
    else {
      seen.add(named.topic.id);
      if (addRef(db, p.memoryId, named.topic.id, p.caller)) count++;
      filed.push({ topicId: named.topic.id, name: named.topic.name, by: named.by });
    }
  }
  return { filed, skipped };
}

type Label = { id: string; name: string };
/**
 * Each memory's home topic (or null) and its secondary topics, by name, for search hits. Read in
 * chunks so a long list of ids stays under SQLite's parameter limit.
 */
export function topicLabels(db: Db, memoryIds: readonly string[]) {
  const out = new Map<string, { topic: Label | null; alsoIn: Label[] }>();
  for (const id of memoryIds) out.set(id, { topic: null, alsoIn: [] });
  for (let i = 0; i < memoryIds.length; i += 500) {
    const chunk = memoryIds.slice(i, i + 500);
    const marks = chunk.map(() => "?").join(",");
    const read = (table: string) =>
      db
        .prepare(
          `select x.memory_id as memoryId,t.id,t.name from ${table} x join topic t on t.id=x.topic_id where x.memory_id in (${marks}) order by t.slot`,
        )
        .all(...chunk) as ({ memoryId: string } & Label)[];
    for (const { memoryId, id, name } of read("topic_member")) {
      const entry = out.get(memoryId);
      if (entry) entry.topic = { id, name };
    }
    for (const { memoryId, id, name } of read("topic_ref"))
      out.get(memoryId)?.alsoIn.push({ id, name });
  }
  return out;
}

/**
 * When two memories in one scope are merged (memory_merge), the kept one takes over the archived
 * one's topics as secondary topics, so the merge never loses a way to reach it. A loose kept memory
 * takes the archived one's home first. At most MAX_SECONDARY; the triggers skip the kept home.
 */
export function carryTopics(db: Db, keep: string, other: string, actor: string) {
  const home = db.prepare("select topic_id from topic_member where memory_id=?").pluck();
  const otherHome = home.get(other) as string | undefined;
  if (!otherHome) return;
  if (!home.get(keep))
    db.prepare("insert into topic_member(memory_id,topic_id,actor) values(?,?,?)").run(
      keep,
      otherHome,
      actor,
    );
  const others = db
    .prepare(
      "select r.topic_id from topic_ref r join topic t on t.id=r.topic_id where r.memory_id=? order by t.slot",
    )
    .pluck()
    .all(other) as string[];
  let count = db
    .prepare("select count(*) from topic_ref where memory_id=?")
    .pluck()
    .get(keep) as number;
  for (const topicId of [otherHome, ...others]) {
    if (count >= MAX_SECONDARY) break;
    if (addRef(db, keep, topicId, actor)) count++;
  }
}

function fileUnder(db: Db, memoryId: string, topicId: string, actor: string) {
  db.prepare("insert into topic_member(memory_id,topic_id,actor) values(?,?,?)").run(
    memoryId,
    topicId,
    actor,
  );
}

function fileByMeaning(
  db: Db,
  projectId: string | null,
  memoryId: string,
  vector: Float32Array,
  actor: string,
  topics: readonly Topic[],
): TopicPlacement {
  const placed = topicJudge(db, projectId)(vector);
  if (placed.topicId === null) return unassigned(placed.reason);
  const topic = topics.find((t) => t.id === placed.topicId) as Topic;
  fileUnder(db, memoryId, topic.id, actor);
  return {
    status: "assigned",
    topicId: topic.id,
    name: topic.name,
    by: "meaning",
    score: Math.round(placed.score * 1000) / 1000,
  };
}

/**
 * The one later look at a memory saved without a vector, run by embed_memory inside its write
 * transaction once the vector is stored. It files the memory only if it is still loose, active and
 * in the scope it was saved in (a move between projects drops the mark), so a manual placement in
 * the meantime always wins. The mark is removed either way: an edit later never re-files it.
 */
export function placePending(
  db: Db,
  memoryId: string,
  vector: Float32Array,
): TopicPlacement | null {
  const mark = db.prepare("select actor from topic_pending where memory_id=?").get(memoryId) as
    | { actor: string }
    | undefined;
  if (!mark) return null;
  db.prepare("delete from topic_pending where memory_id=?").run(memoryId);
  const row = db
    .prepare(
      "select project_id as projectId from memory m where id=? and archived=0 and kind!='session_summary' and not exists(select 1 from topic_member t where t.memory_id=m.id)",
    )
    .get(memoryId) as { projectId: string | null } | undefined;
  if (!row) return null;
  const topics = scopeTopics(db, row.projectId);
  if (!topics.length) return unassigned("no_topics");
  // Only filing rolls back on failure. Keep the vector and consume the one-time mark.
  return db.transaction(() =>
    fileByMeaning(db, row.projectId, memoryId, vector, mark.actor, topics),
  )();
}
