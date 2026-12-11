// Notes added to a successful result when the change landed somewhere archived, so Claude knows it
// won't show in briefings or searches (B-14, B-34). The write still happens, as before.
import type { Store } from "../../db/open.js";
import { findProject, getProjectRow } from "../../db/project-rows.js";

/** When the project (by id) is archived: says so and how to bring it back. */
export function archivedProjectNote(
  store: Store,
  projectId: string | null | undefined,
): string | undefined {
  if (!projectId) return undefined;
  const project = getProjectRow(store.db, projectId);
  return project?.archived
    ? `Project ${project.name} is archived, so this won't show in briefings until you restore it with project_restore.`
    : undefined;
}

/** archivedProjectNote for a project named by the caller (name, slug or id). */
export function archivedProjectRefNote(store: Store, ref: string | undefined): string | undefined {
  if (!ref) return undefined;
  return archivedProjectNote(store, findProject(store.db, ref)?.id);
}

/** When any of these memories is archived: says so and how to bring them back. */
export function archivedMemoriesNote(store: Store, ids: string[]): string | undefined {
  if (ids.length === 0) return undefined;
  const archived = (
    store.db
      .prepare(
        `select id from memory where archived = 1 and id in (${ids.map(() => "?").join(", ")})`,
      )
      .all(...ids) as { id: string }[]
  ).map((r) => r.id);
  if (archived.length === 0) return undefined;
  if (archived.length === 1 && ids.length === 1)
    return `Memory ${archived[0]} is archived, so this change won't show in searches or briefings until you restore it with memory_restore.`;
  return `${archived.length} of these memories ${archived.length === 1 ? "is" : "are"} archived (${archived.join(", ")}), so this change won't show for them in searches or briefings until you restore them with memory_restore.`;
}

/** Joins the notes that apply, or undefined when none does. */
export function notes(...parts: (string | undefined)[]): string | undefined {
  const kept = parts.filter((p): p is string => Boolean(p));
  return kept.length ? kept.join(" ") : undefined;
}
