// The Skills sheet's logic, apart from React: which skills a place holds, how the list groups
// them, which search hits are close, the skill file's reading view and a line diff for History.
import type { SkillEntry, SkillHit } from "@kepler/backend/protocol";

export const CATEGORIES: readonly (readonly [id: string, label: string])[] = [
  ["ui-design", "UI & design"],
  ["coding", "Coding"],
  ["testing-review", "Testing & review"],
  ["git-shipping", "Git & shipping"],
  ["writing-docs", "Writing & docs"],
  ["files-data", "Files & data"],
  ["agents-automation", "Agents & automation"],
  ["planning-workflow", "Planning & workflow"],
  ["media-motion", "Media & motion"],
  ["other", "Other"],
];
export const CATEGORY_LABEL: Record<string, string> = Object.fromEntries(CATEGORIES);
export const UNSORTED = "unsorted";

/** The agents whose skill folders Kepler reads, in the order the places list them. */
export const SKILL_AGENTS = ["claude-code", "codex", "shared"] as const;
export const AGENT_NAME: Record<string, string> = {
  // ~/.claude/skills: Claude Code reads it (and Claude Desktop's Code tab); shown as Claude, the one agent.
  "claude-code": "Claude",
  codex: "Codex",
  shared: "Shared folder",
};

export const SORTED_BY: Record<string, string> = {
  model: "Sorted by Memento",
  haiku: "Sorted by Claude Haiku",
  user: "Chosen by you",
};

/** Where the list looks: everything, a category, an agent, a plugin, removed or archived skills. */
export type Place =
  | { type: "all" }
  | { type: "category"; id: string }
  | { type: "agent"; id: string }
  | { type: "plugin"; id: string }
  | { type: "removed" }
  | { type: "archived" };

export const placeKey = (p: Place): string => ("id" in p ? `${p.type}:${p.id}` : p.type);

/** Whether a skill shows in a place. Archived skills show only under Archived, removed ones only under Removed. */
export function inPlace(s: SkillEntry, p: Place): boolean {
  if (p.type === "archived") return s.archived;
  if (s.archived) return false;
  if (p.type === "removed") return s.removed;
  if (s.removed) return false;
  switch (p.type) {
    case "category":
      return (s.category ?? UNSORTED) === p.id;
    case "agent":
      return s.agents.includes(p.id);
    case "plugin":
      return s.namespace === p.id;
    default:
      return true;
  }
}

export function placeLabel(p: Place): string {
  switch (p.type) {
    case "category":
      return p.id === UNSORTED ? "Not sorted yet" : (CATEGORY_LABEL[p.id] ?? p.id);
    case "agent":
      return AGENT_NAME[p.id] ?? p.id;
    case "plugin":
      return p.id;
    case "removed":
      return "No longer installed";
    case "archived":
      return "Archived";
    default:
      return "All skills";
  }
}

/** The plugins that have at least one live skill, by name. */
export function pluginsOf(skills: readonly SkillEntry[]): string[] {
  const names = new Set<string>();
  for (const s of skills) if (s.namespace && !s.archived && !s.removed) names.add(s.namespace);
  return [...names].sort((a, b) => a.localeCompare(b));
}

export interface SkillGroup {
  key: string;
  /** "category" groups carry a category id; "own" and "plugin" are where a skill came from. */
  kind: "category" | "own" | "plugin";
  label: string;
  items: SkillEntry[];
}

/**
 * The list's groups: by category, in the categories' order, or (inside one category or plugin)
 * by where the skill came from, your own skills first. Names sort A to Z inside a group.
 */
export function groupSkills(skills: readonly SkillEntry[], p: Place): SkillGroup[] {
  const byOrigin = p.type === "category" || p.type === "plugin";
  const map = new Map<string, SkillEntry[]>();
  for (const s of skills) {
    const key = byOrigin
      ? s.namespace
        ? `plugin:${s.namespace}`
        : "own"
      : (s.category ?? UNSORTED);
    const list = map.get(key);
    if (list) list.push(s);
    else map.set(key, [s]);
  }
  for (const list of map.values()) list.sort((a, b) => a.name.localeCompare(b.name));
  const order = byOrigin
    ? [...map.keys()].sort((a, b) => (a === "own" ? -1 : b === "own" ? 1 : a.localeCompare(b)))
    : [...CATEGORIES.map(([id]) => id), UNSORTED].filter((k) => map.has(k));
  return order.map((key) => ({
    key,
    kind: byOrigin ? (key === "own" ? "own" : "plugin") : "category",
    label:
      key === "own"
        ? "Your skills"
        : key.startsWith("plugin:")
          ? key.slice("plugin:".length)
          : key === UNSORTED
            ? "Not sorted yet"
            : (CATEGORY_LABEL[key] ?? key),
    items: map.get(key) ?? [],
  }));
}

/**
 * Search hits found by both keywords and meaning score about twice those found by one (rank
 * fusion). The close ones are the band near the top score; when even the top hit was found one
 * way only, none is close.
 */
export const CLOSE_FLOOR = 0.022;
export const CLOSE_SHARE = 0.75;

export function splitHits(hits: readonly SkillHit[]): { close: SkillHit[]; weak: SkillHit[] } {
  const top = hits[0]?.score ?? 0;
  if (top < CLOSE_FLOOR) return { close: [], weak: [...hits] };
  const close = hits.filter((h) => h.score >= top * CLOSE_SHARE);
  return { close, weak: hits.filter((h) => h.score < top * CLOSE_SHARE) };
}

/** Where the query's words are in a text, for marking them. */
export function matchRanges(text: string, query: string): [start: number, end: number][] {
  const words = query
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length > 1);
  if (words.length === 0) return [];
  const lower = text.toLowerCase();
  const out: [number, number][] = [];
  let i = 0;
  while (i < text.length) {
    let best: [number, number] | null = null;
    for (const w of words) {
      const at = lower.indexOf(w, i);
      if (at !== -1 && (best === null || at < best[0])) best = [at, at + w.length];
    }
    if (best === null) break;
    out.push(best);
    i = best[1];
  }
  return out;
}

/** A SKILL.md's front matter (simple `key: value` lines) and the text after it. */
export function splitFront(body: string): { front: [string, string][]; rest: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(body);
  if (!m) return { front: [], rest: body };
  const front: [string, string][] = [];
  for (const line of (m[1] ?? "").split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (kv?.[1]) front.push([kv[1], kv[2] ?? ""]);
  }
  return { front, rest: body.slice(m[0].length) };
}

/**
 * The skill file as the reading view shows it: front matter apart from name and description,
 * and the text without an opening heading or first paragraph that only repeat them (they are
 * already at the top of the pane).
 */
export function readingView(
  body: string,
  name: string,
  description: string,
): { front: [string, string][]; text: string } {
  const { front, rest } = splitFront(body);
  let text = rest.replace(/^\s*#\s+(.+)\r?\n/, (m, t: string) => (t.trim() === name ? "" : m));
  const desc = description.trim();
  if (desc) text = text.replace(/^\s*(.+)\r?\n/, (m, p: string) => (p.trim() === desc ? "" : m));
  return { front: front.filter(([k]) => k !== "name" && k !== "description"), text };
}

/** Markdown as blocks, for rendering as text: no raw HTML ever reaches the page. */
export type MdBlock =
  | { type: "heading"; level: number; text: string }
  | { type: "paragraph"; text: string }
  | { type: "list"; ordered: boolean; items: string[] }
  | { type: "code"; text: string };

export function parseMarkdown(text: string): MdBlock[] {
  const blocks: MdBlock[] = [];
  const lines = text.split(/\r?\n/);
  let para: string[] = [];
  let list: Extract<MdBlock, { type: "list" }> | null = null;
  const flush = () => {
    if (para.length) blocks.push({ type: "paragraph", text: para.join(" ") });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (line.startsWith("```")) {
      flush();
      list = null;
      const code: string[] = [];
      for (i++; i < lines.length && !(lines[i] ?? "").startsWith("```"); i++)
        code.push(lines[i] ?? "");
      blocks.push({ type: "code", text: code.join("\n") });
      continue;
    }
    const head = /^(#{1,6})\s+(.*)$/.exec(line);
    const ul = /^\s*[-*]\s+(.*)$/.exec(line);
    const ol = /^\s*\d+\.\s+(.*)$/.exec(line);
    if (head) {
      flush();
      list = null;
      blocks.push({ type: "heading", level: head[1]?.length ?? 1, text: head[2] ?? "" });
    } else if (ul || ol) {
      flush();
      const ordered = !ul;
      if (!list || list.ordered !== ordered) {
        list = { type: "list", ordered, items: [] };
        blocks.push(list);
      }
      list.items.push((ul ?? ol)?.[1] ?? "");
    } else if (!line.trim()) {
      flush();
      list = null;
    } else {
      list = null;
      para.push(line.trim());
    }
  }
  flush();
  return blocks;
}

/** Inline code and bold inside a block's text. */
export type MdSpan = { type: "text" | "code" | "strong"; text: string };

export function parseInline(text: string): MdSpan[] {
  const out: MdSpan[] = [];
  let last = 0;
  for (const m of text.matchAll(/(`[^`]+`|\*\*[^*]+\*\*)/g)) {
    const at = m.index ?? 0;
    if (at > last) out.push({ type: "text", text: text.slice(last, at) });
    const t = m[0];
    out.push(
      t.startsWith("`")
        ? { type: "code", text: t.slice(1, -1) }
        : { type: "strong", text: t.slice(2, -2) },
    );
    last = at + t.length;
  }
  if (last < text.length) out.push({ type: "text", text: text.slice(last) });
  return out;
}

export type DiffLine = { sign: " " | "+" | "−"; text: string };

/** A line diff (longest common subsequence) from an older text to a newer one. */
export function lineDiff(older: string, newer: string): DiffLine[] {
  const x = older.split(/\r?\n/);
  const y = newer.split(/\r?\n/);
  const n = x.length;
  const m = y.length;
  const L: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      (L[i] as number[])[j] =
        x[i] === y[j]
          ? ((L[i + 1] as number[])[j + 1] ?? 0) + 1
          : Math.max((L[i + 1] as number[])[j] ?? 0, (L[i] as number[])[j + 1] ?? 0);
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) {
      out.push({ sign: " ", text: x[i] ?? "" });
      i++;
      j++;
    } else if (((L[i + 1] as number[])[j] ?? 0) >= ((L[i] as number[])[j + 1] ?? 0))
      out.push({ sign: "−", text: x[i++] ?? "" });
    else out.push({ sign: "+", text: y[j++] ?? "" });
  }
  while (i < n) out.push({ sign: "−", text: x[i++] ?? "" });
  while (j < m) out.push({ sign: "+", text: y[j++] ?? "" });
  return out;
}

/** "just now", "12 min ago", "3 h ago", then the date. */
export function ago(iso: string, now = Date.now()): string {
  const s = Math.max(0, (now - Date.parse(iso)) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export const dayTime = (iso: string | null | undefined): string =>
  iso
    ? new Date(iso).toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : "";

/** The folder a skill file is in (its SKILL.md's parent), for Open folder. */
export function folderOf(path: string): string {
  return path.replace(/[\\/][^\\/]*$/, "");
}
