import { KeplerError } from "../errors.js";
import type { Db } from "./connection.js";
import type { Topic } from "./topics.js";

/**
 * Topic hierarchy (migration 0023): a topic may sit under another topic of its scope. Level 1 is
 * the top; a topic may be at most this many levels deep.
 */
export const MAX_TOPIC_DEPTH = 5;

/** Reads one scope's topics as a tree. Works on any list from topicRows; a missing parent is the top. */
export function topicTree(topics: readonly Pick<Topic, "id" | "parentId">[]) {
  const ids = new Set(topics.map((t) => t.id));
  const parent = new Map<string, string | null>();
  for (const t of topics) parent.set(t.id, t.parentId && ids.has(t.parentId) ? t.parentId : null);
  const children = new Map<string, string[]>();
  for (const [id, p] of parent) if (p) children.set(p, [...(children.get(p) ?? []), id]);
  /** The topics above one, nearest first. Stops on a loop, which the writes never make. */
  const ancestors = (id: string) => {
    const out: string[] = [];
    for (
      let p = parent.get(id) ?? null;
      p && !out.includes(p) && p !== id;
      p = parent.get(p) ?? null
    )
      out.push(p);
    return out;
  };
  /** Every topic under one, without the topic itself. */
  const descendants = (id: string) => {
    const out: string[] = [];
    const queue = [...(children.get(id) ?? [])];
    while (queue.length) {
      const next = queue.shift() as string;
      if (out.includes(next) || next === id) continue;
      out.push(next);
      queue.push(...(children.get(next) ?? []));
    }
    return out;
  };
  /** Level of a topic: 1 at the top. */
  const depth = (id: string) => ancestors(id).length + 1;
  /** Levels a topic and everything under it take: 1 for a topic with no children. */
  const height = (id: string): number => {
    let most = 0;
    for (const d of descendants(id))
      most = Math.max(most, ancestors(d).length - ancestors(id).length);
    return most + 1;
  };
  return {
    parentOf: (id: string) => parent.get(id) ?? null,
    childrenOf: (id: string) => children.get(id) ?? [],
    ancestors,
    descendants,
    depth,
    height,
  };
}

const invalid = (message: string): never => {
  throw new KeplerError("invalid", message);
};

/**
 * Checks that `id` (or a new topic, when id is null) may sit under `parentId` (null: the top): the
 * parent is in the same scope, the move makes no loop, and nothing ends up deeper than
 * MAX_TOPIC_DEPTH. `topics` is the whole scope, read in the same transaction.
 */
export function checkParent(
  topics: readonly Pick<Topic, "id" | "parentId">[],
  id: string | null,
  parentId: string | null,
) {
  if (parentId === null) return;
  const tree = topicTree(topics);
  if (!topics.some((t) => t.id === parentId)) invalid("Select a parent topic in this project.");
  if (id !== null && (parentId === id || tree.descendants(id).includes(parentId)))
    invalid("A topic can't go under itself or one of its own subtopics.");
  const levels = tree.depth(parentId) + (id === null ? 1 : tree.height(id));
  if (levels > MAX_TOPIC_DEPTH)
    invalid(`Topics can be nested at most ${MAX_TOPIC_DEPTH} levels deep.`);
}

/** Puts a topic under another one (null: the top). Call checkParent first. */
export function setParent(db: Db, id: string, parentId: string | null) {
  db.prepare("update topic set parent_id=? where id=?").run(parentId, id);
}

/** Checks a whole scope after an edit that moved several topics at once (merge, remove). */
export function checkTree(topics: readonly Pick<Topic, "id" | "parentId">[]) {
  const tree = topicTree(topics);
  for (const t of topics) {
    const seen = new Set([t.id]);
    for (let p = tree.parentOf(t.id); p; p = tree.parentOf(p)) {
      if (seen.has(p)) invalid("A topic can't go under itself or one of its own subtopics.");
      seen.add(p);
    }
    if (tree.depth(t.id) > MAX_TOPIC_DEPTH)
      invalid(`Topics can be nested at most ${MAX_TOPIC_DEPTH} levels deep.`);
  }
}
