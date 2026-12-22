import { randomUUID } from "node:crypto";
import { z } from "zod";
import { readConfig } from "../config.js";
import { foldProjectName, oneLine } from "../db/fold.js";
import { type Store, writeTx } from "../db/open.js";
import { topicSignature as signature } from "../db/topic-signature.js";
import { checkParent, checkTree, MAX_TOPIC_DEPTH, setParent, topicTree } from "../db/topic-tree.js";
import {
  addRef,
  claimTopicName,
  findTopic,
  insertTopic,
  MAX_SECONDARY,
  matchTopicName,
  newTopicPlacement,
  setAliases,
  type Topic,
  topicRows,
} from "../db/topics.js";
import { KeplerError } from "../errors.js";
import type { Caller } from "../types.js";
import { resolveProject } from "./projects.js";

const ref = z.string().trim().min(1);
const scope = z.object({
  project: ref.optional().describe("Project name or id. Leave out for personal memories."),
});
export const listTopicsInput = scope.extend({
  suggest: z
    .boolean()
    .optional()
    .describe(
      "Find groups of related loose memories using existing local search vectors. Does not file anything.",
    ),
});
export const editTopicInput = scope.extend({
  action: z
    .enum([
      "new",
      "rename",
      "move",
      "merge",
      "undo",
      "add_secondary",
      "remove_secondary",
      "reparent",
      "remove",
    ])
    .describe(
      `new creates a topic or splits off memories, at the top or under parentId. move without destination releases to the asteroid belt. add_secondary lists memories in another topic too, without moving them; remove_secondary undoes that. reparent puts topic id under parentId (null: the top level). remove deletes topic id as a section without deleting memories: its memories and subtopics go to its parent topic, or its memories to the asteroid belt and its subtopics to the top level. Topics nest at most ${MAX_TOPIC_DEPTH} levels.`,
    ),
  id: ref
    .nullable()
    .optional()
    .describe(
      "Source topic id for rename, merge, reparent or remove. For moves, optional expected source, null for the belt.",
    ),
  parentId: ref
    .nullable()
    .optional()
    .describe(
      "For new and reparent: the topic id to put it under, in the same project. null or left out for new: the top level. reparent needs it (null: the top level).",
    ),
  name: ref.max(80).optional().describe("New or replacement topic name"),
  destination: ref
    .nullable()
    .optional()
    .describe("Target topic id for move or merge, or the secondary topic for add_secondary"),
  ids: z.array(ref).max(10000).optional().describe("Memory ids to move or split off"),
  expectedStructure: ref
    .optional()
    .describe(
      "Structure token from knowledge_get. If supplied, reject edits when sections or filing have changed.",
    ),
  expectedVersions: z
    .array(
      z.object({
        id: ref.describe("Memory id in the suggestion"),
        version: z.int().positive().describe("Version of this memory in the suggestion"),
      }),
    )
    .max(10000)
    .optional()
    .describe("Memory versions used to prepare a suggestion. Reject if a source changed."),
  undoId: ref.optional().describe("Token from a previous edit, required for undo"),
});
export type EditTopicInput = z.input<typeof editTopicInput>;
export type TopicResult = { topicId: string | null; undoId: string | null };
type State = ReturnType<typeof topicRows>;
function owner(store: Store, ref?: string) {
  if (!ref) return null;
  const project = resolveProject(store, ref);
  if (project.archived)
    throw new KeplerError("invalid", "Restore the project before organizing its topics.");
  return project.id;
}
// Read only the current belt, newest first. Bound this optional pass so
// opening a large import does not lock up the host. A group must agree
// pairwise to avoid a chain of weak associations bridging two subjects.
function discover(store: Store, projectId: string | null) {
  const rows = store.db
    .prepare(`
    select m.id,v.embedding from memory m
    cross join memory_vec v on v.rowid=m.rowid
    where m.project_id is ? and m.archived=0 and m.kind!='session_summary'
      and not exists(select 1 from topic_member t where t.memory_id=m.id)
    order by m.created_at desc, m.id limit 256
  `)
    .all(projectId) as { id: string; embedding: Buffer }[];
  const groups: { id: string; vector: Float32Array }[][] = [];
  const related = (a: Float32Array, b: Float32Array) => {
    let dot = 0;
    for (let i = 0; i < a.length; i++) dot += a[i]! * b[i]!;
    return dot >= 0.65;
  };
  for (const row of rows) {
    const vector = new Float32Array(new Uint8Array(row.embedding).buffer);
    const length = Math.hypot(...vector);
    if (!length) continue;
    const item = { id: row.id, vector: vector.map((n) => n / length) };
    const near = groups.find((g) => g.every((m) => related(m.vector, item.vector)));
    if (near) near.push(item);
    else groups.push([item]);
  }
  return groups
    .filter((g) => g.length >= 3)
    .sort((a, b) => b.length - a.length)
    .map((g) => g.map((m) => m.id));
}

export function listTopics(store: Store, _caller: Caller, raw: z.input<typeof listTopicsInput>) {
  const input = listTopicsInput.parse(raw);
  return store.db.transaction(() => {
    const projectId = owner(store, input.project);
    const { topics } = topicRows(store.db, projectId);
    const memories = store.db
      .prepare(
        "select m.id,m.title,t.topic_id as topicId from memory m left join topic_member t on t.memory_id=m.id where m.project_id is ? and m.archived=0 and m.kind!='session_summary' order by m.created_at,m.id",
      )
      .all(projectId) as { id: string; title: string; topicId: string | null }[];
    // Secondary topics (issue #29), in the order the topics are laid out.
    const also = new Map<string, string[]>();
    for (const r of store.db
      .prepare(
        "select r.memory_id as memoryId,r.topic_id as topicId from topic_ref r join topic t on t.id=r.topic_id where t.project_id is ? order by t.slot",
      )
      .all(projectId) as { memoryId: string; topicId: string }[])
      also.set(r.memoryId, [...(also.get(r.memoryId) ?? []), r.topicId]);
    return {
      projectId,
      topics,
      memories: memories.map((m) => ({ ...m, also: also.get(m.id) ?? [] })),
      suggestions: input.suggest ? discover(store, projectId) : [],
    };
  })();
}

export function editTopic(store: Store, caller: Caller, raw: EditTopicInput): TopicResult {
  const input = editTopicInput.parse(raw),
    db = store.db;
  return writeTx(store, () => {
    const projectId = owner(store, input.project);
    const before = topicRows(db, projectId);
    const invalid = (message: string): never => {
      throw new KeplerError("invalid", message);
    };
    const changed = (): never => {
      throw new KeplerError(
        "changed_elsewhere",
        "The topics changed. Refresh the project before trying again.",
      );
    };
    if (input.expectedStructure && input.expectedStructure !== signature(before)) return changed();
    if (input.expectedVersions?.length) {
      const version = db
        .prepare(
          "select max(v.version) from memory_version v join memory m on m.id=v.memory_id where m.id=? and m.project_id is ? and m.archived=0",
        )
        .pluck();
      for (const check of input.expectedVersions)
        if (version.get(check.id, projectId) !== check.version) return changed();
    }
    const local = (id?: string | null) =>
      before.topics.find((t) => t.id === id) ?? invalid("Select a topic in this project.");
    const member = db.prepare(
      "select project_id as projectId,kind,archived from memory where id=?",
    );
    function eligible(id: string, allowArchived = false) {
      const row = member.get(id) as
        | { projectId: string | null; kind: string; archived: number }
        | undefined;
      return (
        row &&
        row.projectId === projectId &&
        row.kind !== "session_summary" &&
        (allowArchived || !row.archived)
      );
    }
    const assign = db.prepare(
      "insert into topic_member(memory_id,topic_id,actor) values(?,?,?) on conflict(memory_id) do update set topic_id=excluded.topic_id, actor=excluded.actor",
    );
    // Topic governance (issue #28): the user organizes freely. An agent may create a topic only
    // with the user's permission, never a second name for a subject that already has a topic.
    const agent = caller !== "user";
    function refuseSynonym(topics: readonly Topic[], name: string) {
      const taken = matchTopicName(topics, name);
      if (taken)
        throw new KeplerError(
          "conflict",
          `The topic "${taken.topic.name}" (${taken.topic.id}) already has that name${taken.by === "alias" ? " as an old name" : ""}. Use it instead: move memories there with topic_edit move.`,
        );
    }
    /** Naming a topic (new or rename) is the user's call unless they let agents do it. */
    function requirePermission() {
      if (!readConfig(store.dataDir).topics.agentsMayCreate)
        throw new KeplerError(
          "denied",
          "Only the user names topics. Suggest the name to the user and ask them to create or rename the topic in Memento, or to allow agents to name topics in Settings; don't change Memento's settings yourself. Until then, use an existing topic or leave memories loose.",
        );
    }
    function guardAgentTopic(
      name: string,
      ids: Set<string>,
      sources: Map<string, string>,
      parentId: string | null,
    ) {
      requirePermission();
      if (!ids.size) return invalid("Pass the ids of the memories that start the topic.");
      refuseSynonym(before.topics, name);
      // A memory that clearly belongs to another existing topic belongs there, not in a new one.
      // Each is judged without its own topic, so moving memories somewhere first and then
      // splitting them off doesn't get around this.
      const existing = newTopicPlacement(db, projectId, before.topics);
      for (const id of ids) {
        const matched = existing(id, sources.get(id), parentId);
        if (!matched) continue;
        const match = local(matched);
        throw new KeplerError(
          "conflict",
          `Memory ${id} matches the existing topic "${match.name}" (${match.id}). Move it there with topic_edit move instead of starting a new topic with it.`,
        );
      }
    }
    if (input.action === "undo") {
      const undo = db
        .prepare(
          "select snapshot, after_hash from topic_undo where id=? and project_id is ? and actor=?",
        )
        .get(input.undoId ?? "", projectId, caller) as
        | { snapshot: string; after_hash: string }
        | undefined;
      if (!undo || undo.after_hash !== signature(before)) return changed();
      const saved = JSON.parse(undo.snapshot) as State;
      // A snapshot from before migration 0012 has no secondary topics.
      const refs = saved.refs ?? [];
      if (![...saved.members, ...refs].every((m) => eligible(m.memoryId, true))) return changed();
      db.prepare("delete from topic where project_id is ?").run(projectId);
      for (const t of saved.topics) insertTopic(db, projectId, t.name, t.creator, t);
      // After every topic exists: a parent can come later in slot order. A snapshot from before
      // migration 0023 has none, so its tree is all top level, as it was.
      for (const t of saved.topics) if (t.parentId) setParent(db, t.id, t.parentId);
      for (const m of saved.members) assign.run(m.memoryId, m.topicId, m.actor);
      // After the homes: the 0012 triggers skip a secondary topic whose memory has no home.
      for (const r of refs) addRef(db, r.memoryId, r.topicId, r.actor);
      db.prepare("delete from topic_undo where id=?").run(input.undoId);
      return { topicId: null, undoId: null };
    }
    if (input.parentId !== undefined && input.action !== "new" && input.action !== "reparent")
      return invalid("parentId works only with new or reparent.");
    let topicId: string | null = null;
    if (
      agent &&
      ["merge", "reparent", "remove"].includes(input.action) &&
      !readConfig(store.dataDir).topics.agentsMayCreate
    )
      throw new KeplerError(
        "denied",
        "Only the user can reorganize sections unless they allow agents to manage topics in Settings.",
      );
    if (input.action === "reparent") {
      // Structural changes use the project organization permission.
      const source = local(input.id);
      if (input.parentId === undefined)
        return invalid("Pass parentId: a topic id, or null for the top level.");
      if (input.ids?.length || input.destination !== undefined || input.name !== undefined)
        return invalid("reparent takes only id and parentId.");
      if (input.parentId !== null) local(input.parentId);
      checkParent(before.topics, source.id, input.parentId);
      setParent(db, source.id, input.parentId);
      topicId = source.id;
    } else if (input.action === "remove") {
      // A section goes, its memories don't: they move up to the parent topic with its subtopics,
      // and its names lead there. At the top, its memories go to the asteroid belt (and their
      // secondary topics with their home, rule 1 of 0012), and its subtopics to the top level.
      const source = local(input.id);
      if (input.ids?.length || input.destination !== undefined || input.name !== undefined)
        return invalid("remove takes only id.");
      const parent = source.parentId ? local(source.parentId) : null;
      if (parent) {
        db.prepare("update topic_member set topic_id=?,actor=? where topic_id=?").run(
          parent.id,
          caller,
          source.id,
        );
        db.prepare("update or ignore topic_ref set topic_id=?,actor=? where topic_id=?").run(
          parent.id,
          caller,
          source.id,
        );
      } else db.prepare("delete from topic_member where topic_id=?").run(source.id);
      db.prepare("update topic set parent_id=? where parent_id=?").run(
        parent?.id ?? null,
        source.id,
      );
      db.prepare("delete from topic where id=?").run(source.id);
      if (parent) setAliases(db, parent, [...parent.aliases, source.name, ...source.aliases]);
      checkTree(topicRows(db, projectId).topics);
      topicId = parent?.id ?? null;
    } else if (input.action === "rename") {
      const source = local(input.id),
        name = oneLine(input.name ?? "");
      if (!name) return invalid("Choose a name for the topic.");
      const duplicate = findTopic(db, projectId, name);
      if (duplicate && duplicate.id !== source.id)
        throw new KeplerError("conflict", "There is already a topic with that name.");
      if (agent) {
        requirePermission();
        refuseSynonym(
          before.topics.filter((t) => t.id !== source.id),
          name,
        );
      }
      db.prepare("update topic set name=?,folded=? where id=?").run(
        name,
        foldProjectName(name),
        source.id,
      );
      // The old name keeps leading here, so a client that still uses it can't start a twin.
      setAliases(db, { id: source.id, name }, [...source.aliases, source.name]);
      claimTopicName(db, projectId, source.id, name);
      topicId = source.id;
    } else if (input.action === "merge") {
      const source = local(input.id);
      topicId = local(input.destination).id;
      if (source.id === topicId) return invalid("Choose a different destination.");
      db.prepare("update topic_member set topic_id=?,actor=? where topic_id=?").run(
        topicId,
        caller,
        source.id,
      );
      // Secondary topics follow the merge. One that would repeat the destination or equal the
      // memory's new home is skipped (the PK and topic_ref_not_home), and goes with the source.
      db.prepare("update or ignore topic_ref set topic_id=?,actor=? where topic_id=?").run(
        topicId,
        caller,
        source.id,
      );
      // Subtopics of the source go under the destination. A destination inside the source's own
      // subtree first takes the source's place, so the merge can't make a loop.
      if (topicTree(before.topics).descendants(source.id).includes(topicId))
        setParent(db, topicId, source.parentId ?? null);
      db.prepare("update topic set parent_id=? where parent_id=?").run(topicId, source.id);
      db.prepare("delete from topic where id=?").run(source.id);
      const destination = local(topicId);
      setAliases(db, destination, [...destination.aliases, source.name, ...source.aliases]);
      checkTree(topicRows(db, projectId).topics);
    } else if (input.action === "add_secondary" || input.action === "remove_secondary") {
      // Secondary topics (issue #29): navigation only, so any caller may add one to an existing
      // topic, like a move. The memory keeps its home; the 0012 triggers keep the rest.
      if (input.id !== undefined)
        return invalid("Leave out id: pass the secondary topic as destination.");
      const ids = new Set(input.ids ?? []);
      if (!ids.size) return invalid("Choose memories to list in another topic.");
      topicId = local(input.destination).id;
      const homes = new Map(before.members.map((m) => [m.memoryId, m.topicId]));
      const listed = new Set(
        before.refs.filter((r) => r.topicId === topicId).map((r) => r.memoryId),
      );
      const count = (id: string) => before.refs.filter((r) => r.memoryId === id).length;
      const remove = db.prepare("delete from topic_ref where memory_id=? and topic_id=?");
      for (const id of ids) {
        if (!eligible(id)) return invalid("Only active memories in this project can be assigned.");
        if (input.action === "remove_secondary") {
          remove.run(id, topicId);
          continue;
        }
        const home = homes.get(id);
        if (!home)
          return invalid(
            "File the memory under a topic first; a secondary topic needs a home topic.",
          );
        if (home === topicId) return invalid("That is already its home topic.");
        if (listed.has(id)) continue;
        if (count(id) >= MAX_SECONDARY)
          return invalid(`A memory can be in at most ${MAX_SECONDARY} secondary topics.`);
        addRef(db, id, topicId, caller);
      }
    } else {
      const ids = new Set(input.ids ?? []);
      if (input.action === "move" && !ids.size) return invalid("Choose memories to move.");
      const sources = new Map(before.members.map((m) => [m.memoryId, m.topicId]));
      if (input.action === "new") {
        const parentId = input.parentId ?? null;
        if (parentId !== null) local(parentId);
        checkParent(before.topics, null, parentId);
        if (agent) guardAgentTopic(input.name ?? "", ids, sources, parentId);
        topicId = insertTopic(db, projectId, input.name ?? "", caller);
        claimTopicName(db, projectId, topicId, input.name ?? "");
        if (parentId) setParent(db, topicId, parentId);
      } else if (input.destination) topicId = local(input.destination).id;
      const drop = db.prepare("delete from topic_member where memory_id=?");
      // A placement made here, even to the belt, is final: no later look by meaning.
      const settled = db.prepare("delete from topic_pending where memory_id=?");
      // Made loose by hand: AI sorting leaves it alone (0026).
      const hold = db.prepare(
        "insert or replace into sort_hold(memory_id,hash,at) values(?,null,?)",
      );
      for (const id of ids) {
        if (!eligible(id)) return invalid("Only active memories in this project can be assigned.");
        if (input.id !== undefined && (sources.get(id) ?? null) !== input.id) return changed();
        if (topicId) assign.run(id, topicId, caller);
        else {
          drop.run(id);
          hold.run(id, new Date().toISOString());
        }
        settled.run(id);
      }
    }
    // An undo restores only organization metadata. Never overwrite another
    // client's later work, move a memory across projects, or restore its content.
    const undoId = randomUUID();
    db.prepare(
      "insert into topic_undo(id,project_id,actor,snapshot,after_hash) values(?,?,?,?,?)",
    ).run(undoId, projectId, caller, JSON.stringify(before), signature(topicRows(db, projectId)));
    db.prepare(
      "delete from topic_undo where project_id is ? and rowid not in (select rowid from topic_undo where project_id is ? order by rowid desc limit 20)",
    ).run(projectId, projectId);
    return { topicId, undoId };
  });
}
