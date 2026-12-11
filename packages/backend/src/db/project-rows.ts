// Plain reads of the project table. No zod, no ops.
import type { Project } from "../types.js";
import type { Db } from "./connection.js";
import { foldProjectName } from "./fold.js";

interface ProjectRow {
  id: string;
  slug: string;
  name: string;
  description: string;
  color: Project["color"];
  surface: string | null;
  brief_with: string;
  archived: 0 | 1;
  created_by: Project["createdBy"];
  created_at: string;
  updated_at: string;
}

export function rowToProject(r: ProjectRow): Project {
  return {
    id: r.id,
    slug: r.slug,
    name: r.name,
    description: r.description,
    color: r.color,
    surface: r.surface,
    briefWith: JSON.parse(r.brief_with) as string[],
    archived: r.archived === 1,
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function getProjectRow(db: Db, id: string): Project | undefined {
  const row = db.prepare("select * from project where id = ?").get(id) as ProjectRow | undefined;
  return row ? rowToProject(row) : undefined;
}

/**
 * By id, then name (exactly, then in any case, Unicode included), then slug. A name wins over
 * another project's slug, so a project named "foo-bar" is reached even when "Foo Bar" has that slug.
 */
export function findProject(db: Db, ref: string): Project | undefined {
  let row = db.prepare("select * from project where id = ?").get(ref) as ProjectRow | undefined;
  if (!row) {
    const rows = db.prepare("select * from project order by rowid").all() as ProjectRow[];
    const wanted = foldProjectName(ref);
    row =
      rows.find((r) => r.name === ref) ??
      rows.find((r) => foldProjectName(r.name) === wanted) ??
      rows.find((r) => r.slug === ref);
  }
  return row ? rowToProject(row) : undefined;
}

export function words(s: string): string[] {
  return s
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

export function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(
        (prev[j] as number) + 1,
        (cur[j - 1] as number) + 1,
        (prev[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = cur;
  }
  return prev[b.length] as number;
}

/** Up to three project names closest to ref: most shared words first, then edit distance. */
export function projectNameSuggestions(db: Db, ref: string): string[] {
  const names = (db.prepare("select name from project").all() as { name: string }[]).map(
    (r) => r.name,
  );
  const refWords = new Set(words(ref));
  const lowerRef = ref.toLowerCase();
  return names
    .map((name) => ({
      name,
      shared: words(name).filter((w) => refWords.has(w)).length,
      distance: editDistance(name.toLowerCase(), lowerRef),
    }))
    .sort((a, b) => b.shared - a.shared || a.distance - b.distance || a.name.localeCompare(b.name))
    .slice(0, 3)
    .map((s) => s.name);
}
