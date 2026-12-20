// The app's side of a memory's references: the bytes of a stored file it cited, a refresh of its
// PRs' states, and the undo of a removal. App-only: an agent reads states through memory_trace, from the shared cache.
import { closeSync, existsSync, fstatSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { type Store, writeTx } from "../db/open.js";
import { KeplerError } from "../errors.js";
import { storage } from "../handoffs/attachments.js";
import { linkKindSchema } from "../references/link-kinds.js";
import { insertLink } from "../references/link-write.js";
import type { Caller } from "../types.js";
import { pullStatus } from "./handoff-pulls.js";

const PART_MAX = 1024 * 1024;

export const memoryAttachmentPartInput = z.object({
  memoryId: z.string().trim().min(1),
  attachmentId: z.uuid(),
  offset: z.number().int().min(0).optional(),
  length: z.number().int().min(1).max(PART_MAX).optional(),
});
export type MemoryAttachmentPartInput = z.input<typeof memoryAttachmentPartInput>;

export interface AttachmentPart {
  mime: string;
  size: number;
  offset: number;
  /** base64 of up to 1 MiB from offset. */
  data: string;
}

/**
 * Up to 1 MiB of a stored file the memory cited at any of its versions, so a past version still
 * previews. Anything else, or bytes already purged, is not_found.
 */
export function memoryAttachmentPart(store: Store, raw: MemoryAttachmentPartInput): AttachmentPart {
  const {
    memoryId,
    attachmentId,
    offset = 0,
    length = PART_MAX,
  } = memoryAttachmentPartInput.parse(raw);
  const row = store.db
    .prepare(
      `select a.mime from attachment a
        where a.id = ? and a.kind = 'managed'
          and exists (select 1 from link_event e
                       where e.from_id = ? and e.to_type = 'attachment' and e.to_id = a.id)`,
    )
    .get(attachmentId, memoryId) as { mime: string } | undefined;
  const file = join(storage(store.dataDir), attachmentId);
  if (!row || !existsSync(file))
    throw new KeplerError("not_found", "This file is not stored in Memento.");
  const fd = openSync(file, "r");
  try {
    const size = fstatSync(fd).size;
    const start = Math.min(offset, size);
    const buf = Buffer.alloc(Math.min(length, size - start));
    const read = buf.length ? readSync(fd, buf, 0, buf.length, start) : 0;
    return { mime: row.mime, size, offset: start, data: buf.subarray(0, read).toString("base64") };
  } finally {
    closeSync(fd);
  }
}

export const refreshReferencesInput = z.object({ id: z.string().trim().min(1) });
export type RefreshReferencesInput = z.input<typeof refreshReferencesInput>;

/** Checks every PR the memory has cited, updating the shared cache under the user's GitHub policy. */
export async function refreshReferences(
  store: Store,
  raw: RefreshReferencesInput,
): Promise<{ checked: number }> {
  const { id } = refreshReferencesInput.parse(raw);
  const rows = store.db
    .prepare(
      `select distinct a.recorded from attachment a
         join link_event e on e.to_type = 'attachment' and e.to_id = a.id and e.from_id = ?
        where a.kind = 'pr'`,
    )
    .pluck()
    .all(id) as (string | null)[];
  const pulls = new Map<string, { repo: string; number: string }>();
  for (const json of rows) {
    try {
      const r = JSON.parse(json ?? "{}") as { repo?: unknown; number?: unknown };
      if (typeof r.repo === "string" && typeof r.number === "string")
        pulls.set(`${r.repo}#${r.number}`, { repo: r.repo, number: r.number });
    } catch {}
  }
  let checked = 0;
  for (const pull of pulls.values()) {
    await pullStatus(store, pull);
    checked++;
  }
  return { checked };
}

const id = z.string().trim().min(1);
export const restoreLinksInput = z.object({
  links: z.array(z.object({ from: id, to: id, kind: linkKindSchema })).min(1),
});
export type RestoreLinksInput = z.input<typeof restoreLinksInput>;

/**
 * The app's undo of a removed link: puts each link back as it was, with the stamp and the version
 * of its last logged addition, so a citation keeps "when recorded" and a dependency that changed
 * since still shows it. (memory_link, by contrast, records the target's state now.) A link never
 * logged as added gets today's stamp; one that is already there is left alone.
 */
export function restoreLinks(
  store: Store,
  caller: Caller,
  raw: RestoreLinksInput,
): { restored: number } {
  const { links } = restoreLinksInput.parse(raw);
  return writeTx(store, () => {
    for (const l of links)
      insertLink(store.db, caller, l.from, l.to, l.kind, false, { restore: true });
    return { restored: links.length };
  });
}
