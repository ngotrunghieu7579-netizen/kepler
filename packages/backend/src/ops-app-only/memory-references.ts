// The app's side of a memory's references: the bytes of a stored file it cited, and a refresh of
// its PRs' states. App-only: an agent reads states through memory_trace, from the shared cache.
import { closeSync, existsSync, fstatSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { Store } from "../db/open.js";
import { KeplerError } from "../errors.js";
import { storage } from "../handoffs/attachments.js";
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
    throw new KeplerError("not_found", "This file is not stored in Kepler.");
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
