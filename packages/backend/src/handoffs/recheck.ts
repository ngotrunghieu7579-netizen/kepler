// What may no longer hold when an agent picks a handoff up (issue #61). Worked out on every read
// from what Memento already knows, and never saved in a revision. It names a memory only when this
// connection may read its project.
import { liveConflicts } from "../db/conflicts.js";
import { changedDependencies } from "../db/dependencies.js";
import { shownTitle } from "../db/failures.js";
import { fileTitle, memoryFiles } from "../db/memory-files.js";
import { disputes, revision } from "../db/reviews.js";
import { liveReplacers } from "../db/supersedes.js";
import type { Caller } from "../types.js";
import type { Context } from "./core.js";
import type { Detail, Recheck, RecheckItem, RecheckMemory } from "./schema.js";

const INSTRUCTION =
  "Recheck these before claiming or relying on this handoff. For a disagreement, show the user both memories and ask which holds. Never pick one yourself.";

type Row = {
  id: string;
  title: string;
  project_id: string | null;
  archived: number;
  source: Caller;
  version: number;
  session_id: string | null;
  session_title: string | null;
  session_project: string | null;
};

export function recheck(c: Context, d: Detail): Recheck | undefined {
  // Finished work is a record. Only work that may still be picked up is worth rechecking.
  if (d.status === "completed" || d.status === "archived") return;
  const { db } = c.store;
  const linked = d.resources.filter((r) => r.type === "memory" && r.state !== "unavailable");
  if (!linked.length) return;
  const ids = linked.map((r) => r.id);
  const own = new Set(ids);

  const replacers = liveReplacers(db, ids);
  const changed = changedDependencies(db, ids);
  // One entry per pair, whether it is a recorded conflict, an open review, or both.
  const pairs = new Map<string, [string, string]>();
  const disagree = (a: string, b: string) => {
    const pair = (own.has(a) && (!own.has(b) || a < b) ? [a, b] : [b, a]) as [string, string];
    pairs.set(pair.join(), pair);
  };
  for (const [id, others] of liveConflicts(db, ids)) for (const o of others) disagree(id, o.id);
  const list = JSON.stringify(ids);
  for (const { a, b } of db
    .prepare(
      `select r.a, r.b ${disputes} and (r.a in (select value from json_each(?)) or r.b in (select value from json_each(?)))`,
    )
    .all(list, list) as { a: string; b: string }[])
    disagree(a, b);

  const rows = new Map(
    (
      db
        .prepare(
          `select m.id, ${shownTitle("m")} as title, m.project_id, m.archived, m.source,
                  ${revision("m")} as version, s.id as session_id, s.title as session_title,
                  s.project_id as session_project
             from memory m left join session s on s.id = m.session_id
            where m.id in (select value from json_each(?))`,
        )
        .all(
          JSON.stringify([
            ...ids,
            ...[...replacers.values()].flatMap((r) => r.slice(0, 1).map((m) => m.id)),
            ...changed.map((x) => x.target),
            ...[...pairs.values()].flat(),
          ]),
        ) as Row[]
    ).map((r) => [r.id, r]),
  );
  const seen = (id: string): RecheckMemory | undefined => {
    const r = rows.get(id);
    if (!r || !c.allows(r.project_id)) return;
    return { id, title: r.title };
  };
  const name = (id: string) => {
    const m = seen(id);
    return m ? `“${m.title}”` : "a memory you can't open here";
  };
  const upper = (s: string) => s[0]?.toUpperCase() + s.slice(1);
  const count = (n: number) => (n === 1 ? "1 linked memory" : `${n} linked memories`);
  const named = (group: string[]) => group.flatMap((id) => seen(id) ?? []);

  const items: RecheckItem[] = [];
  for (const [a, b] of pairs.values())
    items.push({
      cause: "disagreement",
      text: `${upper(name(a))} disagrees with ${name(b)}. Ask the user which holds.`,
      memories: [a, b].flatMap((id) => {
        const m = seen(id);
        const r = rows.get(id);
        if (!m || !r) return [];
        const session =
          r.session_id && c.allows(r.session_project)
            ? { session: { id: r.session_id, title: r.session_title ?? "" } }
            : {};
        return [{ ...m, saved_by: r.source, ...session }];
      }),
    });

  const byReplacer = new Map<string, string[]>();
  for (const [id, [newest]] of replacers)
    if (newest) byReplacer.set(newest.id, [...(byReplacer.get(newest.id) ?? []), id]);
  for (const [by, group] of byReplacer)
    items.push({
      cause: "replaced",
      text: `${upper(name(by))} replaced ${group.length === 1 ? name(group[0] as string) : count(group.length)}.`,
      memories: named(group),
      ...(seen(by) ? { by: seen(by) } : {}),
    });

  // A memory and what depends on it share one cause: the change to that memory.
  const byChange = new Map<string, string[]>();
  for (const r of linked) {
    const row = rows.get(r.id);
    // Pinning writes a version too, but changes nothing that was relied on.
    if (row && !row.archived && !replacers.has(r.id) && row.version > Number(r.stamp))
      byChange.set(r.id, []);
  }
  for (const { id, target } of changed) byChange.set(target, [...(byChange.get(target) ?? []), id]);
  for (const [id, dependents] of byChange) {
    const row = rows.get(id);
    const direct =
      own.has(id) &&
      row !== undefined &&
      row.version > Number(linked.find((r) => r.id === id)?.stamp);
    const rely = `${count(dependents.length)} ${dependents.length === 1 ? "depends" : "depend"} on`;
    items.push({
      cause: "changed",
      text: direct
        ? `${upper(name(id))} changed after this handoff linked it.${dependents.length ? ` ${rely} it.` : ""}`
        : `${rely} ${name(id)}, which changed.`,
      memories: named(direct ? [id, ...dependents] : dependents),
      ...(!direct && seen(id) ? { by: seen(id) } : {}),
    });
  }

  const byFile = new Map<string, string[]>();
  const missing = new Set<string>();
  for (const f of memoryFiles(db, ids)) {
    const m = rows.get(f.memoryId);
    if (!f.changed || !m || m.archived || replacers.has(f.memoryId)) continue;
    byFile.set(f.path, [...(byFile.get(f.path) ?? []), f.memoryId]);
    if (f.found === "missing") missing.add(f.path);
  }
  for (const [path, group] of byFile) {
    const what = group.some((id) => seen(id)) ? `“${fileTitle(path)}”` : "a file";
    const who = group.length === 1 ? upper(name(group[0] as string)) : count(group.length);
    items.push({
      cause: "changed",
      text: `${who} ${group.length === 1 ? "relies" : "rely"} on ${what}, which ${missing.has(path) ? "is missing" : "changed"}.`,
      memories: named(group),
    });
  }

  for (const id of ids)
    if (rows.get(id)?.archived && !replacers.has(id))
      items.push({
        cause: "archived",
        text: `${upper(name(id))} was archived.`,
        memories: named([id]),
      });
  return items.length ? { instruction: INSTRUCTION, items } : undefined;
}
