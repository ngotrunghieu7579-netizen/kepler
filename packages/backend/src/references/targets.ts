// What a link can point to, and the title to show for it. Shared by the link ops and, later, the
// references a save or update brings (kept outside src/ops/, whose exports must each back a tool).
import type { Db } from "../db/connection.js";
import type { LinkTargetType } from "../types.js";

/** Finds what an id is: a memory, session, document, handoff, live skill, then an attachment. */
export function targetOf(db: Db, id: string): { type: LinkTargetType; title: string } | undefined {
  const one = <T>(sql: string) => db.prepare(sql).get(id) as T | undefined;
  const m = one<{ title: string }>("select title from memory where id = ?");
  if (m) return { type: "memory", title: m.title };
  const s = one<{ title: string }>(
    "select display_title as title from session_display where id = ?",
  );
  if (s) return { type: "session", title: s.title };
  const d = one<{ title: string; path: string }>("select title, path from document where id = ?");
  if (d) return { type: "document", title: d.title || d.path };
  const h = one<{ title: string }>("select title from handoff where id = ?");
  if (h) return { type: "handoff", title: h.title };
  const k = one<{ name: string }>("select name from skill where id = ? and removed_at is null");
  if (k) return { type: "skill", title: k.name };
  const a = one<{ filename: string }>("select filename from attachment where id = ?");
  if (a) return { type: "attachment", title: a.filename };
  return undefined;
}

/** What to call a target that no longer exists, so a stale reference never reads as an empty title. */
export function goneTitle(
  type: LinkTargetType | "document" | "handoff" | "skill" | "memory",
): string {
  if (type === "memory") return "Deleted memory";
  if (type === "document") return "Deleted document";
  if (type === "handoff") return "Deleted handoff";
  if (type === "skill") return "Removed skill";
  return "";
}
