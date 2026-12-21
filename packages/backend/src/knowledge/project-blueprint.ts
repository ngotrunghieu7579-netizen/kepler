// Starting topics for a new project (a blueprint): a tree of topic names, created with the project
// in the same transaction. The shape is generic, never a fixed domain schema: the app offers a
// developer starter, a blank project, or a proposal the user's own agent wrote; the user edits it
// before it is applied. Agents may also pass one to project_create directly, with permission.
import { z } from "zod";
import { readConfig } from "../config.js";
import { oneLine } from "../db/fold.js";
import type { Store } from "../db/open.js";
import { MAX_TOPIC_DEPTH, setParent } from "../db/topic-tree.js";
import { insertTopic, topicKey } from "../db/topics.js";
import { KeplerError } from "../errors.js";
import type { Caller } from "../types.js";

export interface BlueprintTopic {
  name: string;
  children?: BlueprintTopic[];
}
export interface CreatedTopic {
  id: string;
  name: string;
  parentId: string | null;
}

/** The most topics one blueprint may create, so a pasted proposal can't flood a project. */
export const MAX_BLUEPRINT_TOPICS = 100;
/** The most topics under one parent (or at the top). */
const MAX_SIBLINGS = 30;
const SIBLINGS = `At most ${MAX_SIBLINGS} topics can sit side by side. Group some under a parent topic.`;

const topicName = z
  .string()
  .trim()
  .min(1, "Every topic needs a name.")
  .max(80, "A topic name is at most 80 characters.")
  .describe("The topic's name, on one line");

/**
 * The tree written out level by level, not recursively: the depth limit is in the schema itself,
 * and the MCP tool's JSON schema stays free of references.
 */
function levels(depth: number): z.ZodType<BlueprintTopic> {
  // The deepest level refuses subtopics instead of dropping them without a word.
  let node: z.ZodType<BlueprintTopic> = z.object({
    name: topicName,
    children: z
      .array(z.unknown())
      .max(0, `Topics can be nested at most ${depth} levels deep.`)
      .optional(),
  }) as unknown as z.ZodType<BlueprintTopic>;
  for (let i = 1; i < depth; i++) {
    node = z.object({
      name: topicName,
      children: z
        .array(node)
        .max(MAX_SIBLINGS, SIBLINGS)
        .optional()
        .describe("Subtopics under this topic"),
    });
  }
  return node;
}

export const blueprintSchema = z
  .array(levels(MAX_TOPIC_DEPTH))
  .max(MAX_SIBLINGS, SIBLINGS)
  .describe(
    `Starting topics to create with the project, as a tree: [{ name, children? }]. At most ${MAX_TOPIC_DEPTH} levels and ${MAX_BLUEPRINT_TOPICS} topics; every name must be different. Leave it out for a project with no topics.`,
  );

function walk(
  topics: readonly BlueprintTopic[],
  visit: (t: BlueprintTopic, parent: BlueprintTopic | null, depth: number) => void,
  parent: BlueprintTopic | null = null,
  depth = 1,
) {
  for (const t of topics) {
    visit(t, parent, depth);
    if (t.children?.length) walk(t.children, visit, t, depth + 1);
  }
}

/**
 * Checks the whole tree before anything is written. Topic names are unique in a whole project, not
 * per parent, so two topics that would share a name (or differ only in case, spaces or hyphens)
 * are refused here with a plain message instead of failing halfway through.
 */
export function checkBlueprint(topics: readonly BlueprintTopic[]): void {
  const seen = new Map<string, string>();
  let count = 0;
  walk(topics, (t, _parent, depth) => {
    count++;
    const name = oneLine(t.name);
    if (!name) throw new KeplerError("invalid", "Every topic needs a name.");
    if (depth > MAX_TOPIC_DEPTH)
      throw new KeplerError(
        "invalid",
        `Topics can be nested at most ${MAX_TOPIC_DEPTH} levels deep.`,
      );
    const key = topicKey(name);
    const earlier = seen.get(key);
    if (earlier !== undefined)
      throw new KeplerError(
        "invalid",
        earlier === name
          ? `The topic "${name}" appears twice. Each topic name can be used once in a project.`
          : `"${earlier}" and "${name}" name the same topic. Keep one of them.`,
      );
    seen.set(key, name);
  });
  if (count > MAX_BLUEPRINT_TOPICS)
    throw new KeplerError(
      "invalid",
      `A project can start with at most ${MAX_BLUEPRINT_TOPICS} topics; this has ${count}.`,
    );
}

/**
 * Topic governance (issue #28) for a blueprint: the user organizes freely; an agent may create
 * topics only when the user allowed agents to name topics in Settings. Refused as a whole, before
 * the project is written, so the agent can retry without topics or propose them to the user.
 */
export function assertMayCreateTopics(store: Store, caller: Caller): void {
  if (caller === "user") return;
  if (readConfig(store.dataDir).topics.agentsMayCreate) return;
  throw new KeplerError(
    "denied",
    "Only the user names topics, so the project was not created. Create it without a blueprint, or show the proposed topics to the user so they can add them in Memento (New project, From your agent). Don't change Memento's settings yourself.",
  );
}

/** Creates the tree's topics in a new project, depth first so slots follow the tree. Run in the create's transaction. */
export function applyBlueprint(
  store: Store,
  caller: Caller,
  projectId: string,
  topics: readonly BlueprintTopic[],
): CreatedTopic[] {
  const created: CreatedTopic[] = [];
  const ids = new Map<BlueprintTopic, string>();
  walk(topics, (t, parent) => {
    const name = oneLine(t.name);
    const id = insertTopic(store.db, projectId, name, caller);
    const parentId = parent ? (ids.get(parent) ?? null) : null;
    if (parentId) setParent(store.db, id, parentId);
    ids.set(t, id);
    created.push({ id, name, parentId });
  });
  return created;
}
