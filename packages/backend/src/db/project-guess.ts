// Guessing which project an unlinked folder belongs to (milestone 2, decision 11).
// Plain reads: the session-start hook uses this. No zod, no ops.
import path from "node:path";
import type { Db } from "./connection.js";
import { editDistance, words } from "./project-rows.js";

/** Edit distance only counts for names at least this long: "api" is two edits from "app". */
const MIN_FUZZY_LENGTH = 5;
const MAX_DISTANCE = 2;

/**
 * 1. The unarchived project whose name best matches the folder's name: it shares all its words
 *    with the folder name (at least two when the project name has two or more), or is within
 *    two edits of it.
 * 2. Otherwise the project of the most recent session that has one.
 * Returns null when neither applies. The caller marks the result as a guess.
 */
export function guessProject(db: Db, cwd: string): { projectId: string } | null {
  const folderName = path.win32.basename(cwd.replace(/[/]+$/, ""));
  const folderWords = words(folderName);
  const folderText = folderWords.join(" ");

  if (folderWords.length > 0) {
    const projects = db.prepare("select id, name from project where archived = 0").all() as {
      id: string;
      name: string;
    }[];
    const wanted = new Set(folderWords);
    let best: { id: string; name: string; shared: number; distance: number } | undefined;
    for (const p of projects) {
      const nameWords = words(p.name);
      if (nameWords.length === 0) continue;
      const shared = nameWords.filter((w) => wanted.has(w)).length;
      const distance = editDistance(nameWords.join(" "), folderText);
      const sharedEnough = shared >= Math.min(2, nameWords.length);
      const closeEnough =
        distance <= MAX_DISTANCE &&
        Math.min(folderText.length, nameWords.join(" ").length) >= MIN_FUZZY_LENGTH;
      if (!sharedEnough && !closeEnough) continue;
      if (
        !best ||
        shared > best.shared ||
        (shared === best.shared &&
          (distance < best.distance || (distance === best.distance && p.name < best.name)))
      ) {
        best = { id: p.id, name: p.name, shared, distance };
      }
    }
    if (best) return { projectId: best.id };
  }

  const recent = db
    .prepare(
      `select s.project_id from session s join project p on p.id = s.project_id
       where s.archived = 0 and p.archived = 0
       order by s.started_at desc, s.rowid desc limit 1`,
    )
    .get() as { project_id: string } | undefined;
  return recent ? { projectId: recent.project_id } : null;
}
