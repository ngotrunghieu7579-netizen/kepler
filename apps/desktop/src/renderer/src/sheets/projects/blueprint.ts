// Starting topics for a new project, as the New project dialog edits them. Pure: no back-end code
// (the renderer only imports the host's types). The host checks everything again when it creates
// the project (packages/backend/src/knowledge/project-blueprint.ts) and stays the authority.

/** One topic in the editor. `key` only keeps React rows stable while names change. */
export interface DraftTopic {
  key: string;
  name: string;
  children: DraftTopic[];
}
/** What createProject takes as `blueprint`. */
export interface BlueprintTopic {
  name: string;
  children?: BlueprintTopic[];
}

/** Same as the host: MAX_TOPIC_DEPTH in db/topic-tree.ts and MAX_BLUEPRINT_TOPICS. */
export const MAX_DEPTH = 5;
export const MAX_TOPICS = 100;
export const MAX_NAME = 80;
/** The most topics under one parent, or at the top (MAX_SIBLINGS on the host). */
export const MAX_SIBLINGS = 30;

let next = 0;
const newKey = () => `t${++next}`;

export function draftTopic(name = "", children: DraftTopic[] = []): DraftTopic {
  return { key: newKey(), name, children };
}

function fromBlueprint(topics: readonly BlueprintTopic[]): DraftTopic[] {
  return topics.map((t) => draftTopic(t.name, fromBlueprint(t.children ?? [])));
}

/**
 * A software project's usual areas, as suggestions to edit: rename, remove or add anything before
 * the project is created. Every name is different, because topic names are unique in a project.
 */
const DEVELOPER: readonly BlueprintTopic[] = [
  { name: "Product", children: [{ name: "Goals" }, { name: "Requirements" }, { name: "Roadmap" }] },
  { name: "Frontend", children: [{ name: "UI and design" }, { name: "Client state" }] },
  { name: "Backend", children: [{ name: "API" }, { name: "Data model" }, { name: "Auth" }] },
  { name: "Infrastructure", children: [{ name: "Deployment" }, { name: "Monitoring" }] },
  { name: "Development Workflow", children: [{ name: "Testing" }, { name: "Releases" }] },
];
export const developerStarter = (): DraftTopic[] => fromBlueprint(DEVELOPER);

/** The tree as createProject takes it, names trimmed. */
export function toBlueprint(topics: readonly DraftTopic[]): BlueprintTopic[] {
  return topics.map((t) => {
    const name = t.name.trim();
    return t.children.length ? { name, children: toBlueprint(t.children) } : { name };
  });
}

export function countTopics(topics: readonly DraftTopic[]): number {
  return topics.reduce((n, t) => n + 1 + countTopics(t.children), 0);
}

/** Like the host's topicKey: case, width and separators don't make a different topic. */
const nameKey = (name: string) => {
  const folded = name.normalize("NFKC").trim().toLowerCase();
  return folded.replace(/[\s\-_]/gu, "") || folded;
};

/** The first thing that would stop the host creating these topics, in plain words; null when fine. */
export function blueprintProblem(topics: readonly DraftTopic[]): string | null {
  const seen = new Map<string, string>();
  let problem: string | null = null;
  const visit = (list: readonly DraftTopic[], depth: number) => {
    if (!problem && list.length > MAX_SIBLINGS)
      problem = `At most ${MAX_SIBLINGS} topics can sit side by side. Group some under a parent topic.`;
    for (const t of list) {
      if (problem) return;
      const name = t.name.trim();
      if (!name) problem = "Every topic needs a name. Name it or remove it.";
      else if (name.length > MAX_NAME)
        problem = `“${name.slice(0, 24)}…” is too long. A topic name is at most ${MAX_NAME} characters.`;
      else if (depth > MAX_DEPTH)
        problem = `Topics can be nested at most ${MAX_DEPTH} levels deep.`;
      else {
        const earlier = seen.get(nameKey(name));
        if (earlier !== undefined)
          problem =
            earlier === name
              ? `“${name}” appears twice. Each topic name can be used once in a project.`
              : `“${earlier}” and “${name}” name the same topic. Keep one of them.`;
        seen.set(nameKey(name), name);
      }
      if (!problem) visit(t.children, depth + 1);
    }
  };
  visit(topics, 1);
  if (!problem && countTopics(topics) > MAX_TOPICS)
    problem = `A project can start with at most ${MAX_TOPICS} topics.`;
  return problem;
}

// ---- Proposal from the user's own agent ----

/**
 * The prompt the user copies into their own agent (Claude Code, Codex, Claude Desktop). Memento
 * sends nothing anywhere: the agent inspects the repository on the user's machine and replies with
 * a proposal the user pastes back, checks and edits before anything is created.
 */
export function agentPrompt(p: { name: string; description: string; repository: string }): string {
  const name = p.name.trim() || "(not named yet)";
  const lines = [
    "Propose starting topics for a new project in Memento, the user's local memory app.",
    "",
    `Project name: ${name}`,
  ];
  if (p.description.trim()) lines.push(`Description: ${p.description.trim()}`);
  if (p.repository.trim())
    lines.push(
      `Repository: ${p.repository.trim()}`,
      "",
      "Look through that repository on this machine (read only: change nothing) to see what the project is made of: its parts, its stack, how it is built, tested and released.",
    );
  lines.push(
    "",
    "Topics group the project's memories, sessions and documents. Fit them to this project: no fixed template, and leave out areas it doesn't have. Prefer a few broad topics with subtopics only where they help.",
    "",
    "Rules:",
    `- At most ${MAX_DEPTH} levels deep and ${MAX_TOPICS} topics in all; fewer is better.`,
    "- Every name is different from every other name, even under different parents.",
    `- Names are short, plain, on one line, at most ${MAX_NAME} characters.`,
    "- Don't create the project or any topic yourself: the user reviews the proposal first.",
    "",
    "Reply with only this JSON, in one code block:",
    "```json",
    '{ "topics": [ { "name": "Topic", "children": [ { "name": "Subtopic" } ] } ] }',
    "```",
  );
  return lines.join("\n");
}

type Parsed = { topics: DraftTopic[] } | { error: string };

/** The JSON in a reply: a ```json block, else the first { … } or [ … ] in it. */
function jsonIn(text: string): string | null {
  const fenced = /```(?:json|JSON)?\s*\n?([\s\S]*?)```/.exec(text);
  if (fenced?.[1]?.trim()) return fenced[1].trim();
  const start = text.search(/[[{]/);
  if (start < 0) return null;
  const close = text[start] === "{" ? "}" : "]";
  const end = text.lastIndexOf(close);
  return end > start ? text.slice(start, end + 1) : null;
}

const asList = (value: unknown): unknown[] | null => {
  if (Array.isArray(value)) return value;
  if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    for (const k of ["topics", "blueprint", "children"]) if (Array.isArray(o[k])) return o[k];
  }
  return null;
};

/**
 * Reads an agent's reply into the editor. Lenient about the wrapping (a code block, text around
 * it, `topics` or a bare list, `title` for `name`, `subtopics` for `children`, plain strings for
 * leaves), strict about the tree itself, which blueprintProblem then checks like any other.
 */
export function parseProposal(text: string): Parsed {
  const raw = jsonIn(text);
  if (!raw) return { error: "No proposal found. Paste the agent's whole reply, with its JSON." };
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { error: "The proposal isn't valid JSON. Ask the agent to reply with the JSON only." };
  }
  const list = asList(value);
  if (!list) return { error: "The proposal has no topics list." };
  const fail = { bad: null as string | null };
  const read = (items: unknown[]): DraftTopic[] =>
    items.flatMap((item) => {
      if (typeof item === "string") return [draftTopic(item.trim())];
      if (!item || typeof item !== "object") {
        fail.bad = "Each topic in the proposal needs a name.";
        return [];
      }
      const o = item as Record<string, unknown>;
      const name = typeof o.name === "string" ? o.name : typeof o.title === "string" ? o.title : "";
      if (!name.trim()) fail.bad = "Each topic in the proposal needs a name.";
      const kids = Array.isArray(o.children)
        ? o.children
        : Array.isArray(o.subtopics)
          ? o.subtopics
          : Array.isArray(o.topics)
            ? o.topics
            : [];
      return [draftTopic(name.trim(), read(kids))];
    });
  const topics = read(list);
  if (fail.bad) return { error: fail.bad };
  if (!topics.length) return { error: "The proposal has no topics." };
  return { topics };
}

// ---- Edits ----

/** The tree with one topic changed by `fn` (null removes it). */
export function editTopic(
  topics: readonly DraftTopic[],
  key: string,
  fn: (t: DraftTopic) => DraftTopic | null,
): DraftTopic[] {
  return topics.flatMap((t) => {
    if (t.key === key) {
      const changed = fn(t);
      return changed ? [changed] : [];
    }
    return [{ ...t, children: editTopic(t.children, key, fn) }];
  });
}
