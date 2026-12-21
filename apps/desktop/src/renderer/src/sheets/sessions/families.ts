import type { SessionRowView } from "@kepler/backend/protocol";
import { sameAgent } from "../../data/agents";

export interface Branch {
  session: SessionRowView;
  children: Branch[];
}

/** Resolve only links inside the current filter. Missing parents and cycles must never hide sessions. */
export function families(sessions: readonly SessionRowView[]) {
  const nodes = new Map<string, Branch>(
    sessions.map((session) => [session.id, { session, children: [] }]),
  );
  const roots: Branch[] = [];
  const resolved = new Set<Branch>();
  function parent(node: Branch) {
    const id = node.session.parentSessionId;
    const p = id ? nodes.get(id) : undefined;
    return node.session.delegated || p?.session.client === node.session.client ? p : undefined;
  }
  for (const node of nodes.values()) {
    const path = new Set<Branch>();
    let current: Branch | undefined = node;
    while (current && !resolved.has(current) && !path.has(current)) {
      path.add(current);
      current = parent(current);
    }
    if (current && path.has(current)) roots.push(current);
    for (const member of path) resolved.add(member);
  }
  const broken = new Set(roots);
  for (const node of nodes.values()) {
    if (broken.has(node)) continue;
    const p = parent(node);
    if (p) p.children.push(node);
    else roots.push(node);
  }
  return roots;
}

export function* walk(root: Branch, expanded: ReadonlySet<string>) {
  const stack = [{ node: root, depth: 0, visible: true }];
  while (stack.length) {
    const next = stack.pop();
    if (!next) break;
    const { node, depth, visible } = next;
    const open = expanded.has(node.session.id);
    yield { ...next, open };
    for (const child of node.children.slice().reverse())
      stack.push({ node: child, depth: depth + 1, visible: visible && open });
  }
}

// One step puts the child disclosure directly under its parent's 16px icon.
// Cap the visual offset so deep threads still have room for a title.
export const sessionInset = (depth: number) => 4 + 24 * Math.min(4, depth);

export const subagentLabel = (count: number) => count + (count === 1 ? " subagent" : " subagents");

// A direct link from another view must reveal the selected row even in a closed branch.
export function revealSession(
  rows: readonly SessionRowView[],
  selected: string | null,
  expanded: ReadonlySet<string>,
) {
  if (!selected || !rows.some((r) => r.id === selected && r.parentSessionId)) return expanded;
  const byId = new Map(rows.map((r) => [r.id, r]));
  const next = new Set(expanded);
  const visited = new Set<string>();
  let parent = byId.get(selected)?.parentSessionId;
  while (parent && !visited.has(parent) && byId.has(parent)) {
    visited.add(parent);
    next.add(parent);
    parent = byId.get(parent)?.parentSessionId;
  }
  return next;
}

/** An agent filter keeps the delegated work under a matching parent. A
 * child is still independently discoverable through its own provider. */
export function matchingSessions(
  rows: SessionRowView[],
  client: string,
  query: string,
  includeFolder = false,
) {
  const q = query.trim().toLocaleLowerCase();
  if (!client && !q) return rows.slice();
  const included = new Set<string>();
  const children = new Map<string, string[]>();
  const byId = new Map(rows.map((row) => [row.id, row]));
  for (const row of rows) {
    if (
      (!client || sameAgent(row.client, client)) &&
      (!q ||
        [row.title, row.gist, includeFolder ? row.cwd : "", modelName(row.model)]
          .join(" ")
          .toLocaleLowerCase()
          .includes(q))
    )
      included.add(row.id);
    const parent = row.parentSessionId && byId.get(row.parentSessionId);
    if (!parent || (!row.delegated && parent.client !== row.client)) continue;
    const list = children.get(parent.id) ?? [];
    list.push(row.id);
    children.set(parent.id, list);
  }
  // Set iteration also visits newly added descendants, once per session.
  for (const id of included) for (const child of children.get(id) ?? []) included.add(child);
  return rows.filter((row) => included.has(row.id));
}

export function modelName(model?: string) {
  if (!model) return "";
  const claude = /^claude-(opus|sonnet|haiku)-(\d+)(?:[.-](\d+))?(?:-\d{8})?$/i.exec(model);
  if (claude)
    return `Claude ${capitalize(claude[1] ?? "")} ${claude[2]}${claude[3] ? `.${claude[3]}` : ""}`;
  if (model.startsWith("gpt-")) {
    const [, version, ...family] = model.split("-");
    return [`GPT-${version}`, ...family.map(capitalize)].join(" ");
  }
  return model;
}
function capitalize(word: string) {
  return word.charAt(0).toUpperCase() + word.slice(1);
}
