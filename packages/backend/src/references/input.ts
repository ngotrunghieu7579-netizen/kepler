// The optional `references` a memory_save or memory_update brings: evidence and other things the
// memory rests on. Prepared before the write transaction (a file copy cannot run inside it), applied
// inside it after the version is written, so each link_event carries the version they arrived with.
// No network: a PR's state comes from the shared cache (Task 13's job fills what it lacks).
import { resolve } from "node:path";
import { z } from "zod";
import type { Db } from "../db/connection.js";
import { recordLinkEvent } from "../db/link-events.js";
import { type FileFingerprint, relyOnFile } from "../db/memory-files.js";
import type { Store } from "../db/open.js";
import { KeplerError } from "../errors.js";
import { enqueue } from "../jobs/queue.js";
import { callScope } from "../provenance/scope.js";
import type { Caller, LinkKind, LinkTargetType } from "../types.js";
import {
  type AttachmentRow,
  insertAttachment,
  inspectFile,
  type PreparedAttachment,
  prepareCommit,
  preparePull,
  prepareUrl,
  storeFile,
} from "./attachments.js";
import { insertLink } from "./link-write.js";
import { targetOf } from "./targets.js";

export const REFERENCE_TYPES = [
  "memory",
  "document",
  "session",
  "skill",
  "handoff",
  "file",
  "url",
  "pr",
  "commit",
] as const;

export const referencesSchema = z
  .array(
    z.object({
      type: z
        .enum(REFERENCE_TYPES)
        .describe("What it is: memory, document, session, skill, handoff, file, url, pr or commit"),
      target: z
        .string()
        .trim()
        .min(1)
        .max(4096)
        .describe("Its id, absolute file path, URL, PR (URL or owner/repo#number) or commit sha"),
      kind: z
        .enum(["supports", "related", "depends_on", "derived_from"])
        .optional()
        .describe(
          "supports (the default: it is evidence for this memory), related, depends_on or derived_from",
        ),
    }),
  )
  .max(20)
  .optional()
  .describe(
    "Evidence and other things this memory rests on: type memory, document, session, skill or handoff with its id; file with an absolute path (small files are copied into Memento, large ones are referenced); url; pr as a GitHub PR URL or owner/repo#number; commit as a sha. kind defaults to supports. depends_on is for a memory, or for a file whose change could make this memory wrong: the memory is then flagged when that file changes, and naming it again records that you rechecked",
  );
export type ReferenceInput = NonNullable<z.infer<typeof referencesSchema>>[number];

export interface PreparedReference {
  toType: LinkTargetType;
  to: string;
  kind: LinkKind;
  attachment?: PreparedAttachment;
  /** A file the memory relies on: watched where it is, never copied or linked. */
  file?: FileFingerprint;
}

const KEPLER_TYPES = new Set<string>(["memory", "document", "session", "skill", "handoff"]);

/** The memory's project's first linked folder, the repository a commit reference belongs to. */
export function projectRepoDir(db: Db, projectId: string | null): string | null {
  if (!projectId) return null;
  const row = db
    .prepare("select path from project_path where project_id = ? order by created_at, key limit 1")
    .get(projectId) as { path: string } | undefined;
  return row?.path ?? null;
}

type AttachmentMatch = Pick<AttachmentRow, "kind" | "locator" | "size" | "sha256" | "recorded">;

/** The same evidence: a stored file by its bytes, other evidence by locator and recorded state. */
function sameAttachment(a: AttachmentMatch, b: AttachmentMatch): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "managed") return a.sha256 === b.sha256;
  if (a.locator !== b.locator) return false;
  if (a.kind === "local") return a.size === b.size && a.recorded === b.recorded;
  if (a.kind === "pr") {
    // Ignore check times, but never carry a previous state into an unchecked citation.
    try {
      const old = JSON.parse(a.recorded ?? "{}");
      const fresh = JSON.parse(b.recorded ?? "{}");
      return old.state === fresh.state && old.head === fresh.head && old.title === fresh.title;
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * A file the memory relies on, as it is now. A small one is hashed here like evidence; a large one
 * by the worker. Without a grant its path is kept and nothing about it is looked at.
 */
function reliedOn(path: string, granted: boolean): FileFingerprint {
  let f: ReturnType<typeof inspectFile>;
  try {
    f = inspectFile(path, granted);
  } catch (e) {
    if (e instanceof KeplerError) throw e;
    throw new KeplerError("invalid", `Couldn't read ${path}. Pass a file that is there.`);
  }
  const abs = resolve(path);
  if ("bytes" in f)
    return { path: abs, baseline: f.sha256, blocked: null, size: null, mtimeMs: null };
  const { size, recorded } = f.row;
  if (size === null)
    return { path: abs, baseline: null, blocked: "no_access", size: null, mtimeMs: null };
  return {
    path: abs,
    baseline: null,
    blocked: null,
    size,
    mtimeMs: JSON.parse(recorded ?? "{}").mtimeMs,
  };
}

/**
 * The attachment a reference cites again: one prepared earlier in this call, or one the memory
 * links to now. Reusing it makes no new row or copy, and its link is re-stamped with the version.
 */
function citedAlready(
  store: Store,
  memoryId: string | undefined,
  prepared: PreparedReference[],
  m: AttachmentMatch,
): string | undefined {
  for (const p of prepared) if (p.attachment && sameAttachment(p.attachment.row, m)) return p.to;
  if (!memoryId) return undefined;
  const linked = store.db
    .prepare(
      `select a.id, a.kind, a.locator, a.size, a.sha256, a.recorded from link l join attachment a on a.id = l.to_id
        where l.from_id = ? and l.to_type = 'attachment' and a.kind = ?
        order by l.created_at, a.id`,
    )
    .all(memoryId, m.kind) as (AttachmentMatch & { id: string })[];
  return linked.find((a) => sameAttachment(a, m))?.id;
}

function prepareOne(
  store: Store,
  ref: ReferenceInput,
  repoDir: string | null,
  projectId: string | null,
  memoryId: string | undefined,
  prepared: PreparedReference[],
): PreparedReference {
  const kind: LinkKind = ref.kind ?? "supports";
  if (kind === "depends_on" && ref.type === "file") {
    const file = reliedOn(ref.target, callScope().localAccess(projectId, ref.target));
    return { toType: "attachment", to: file.path, kind, file };
  }
  if (kind === "depends_on" && ref.type !== "memory")
    throw new KeplerError("invalid", "depends_on points at a memory or a file.");
  // Checked here, before any file is copied, as insertLink would refuse it inside the write.
  if (kind === "derived_from" && !["memory", "document", "session"].includes(ref.type))
    throw new KeplerError("invalid", "derived_from points at a memory, document or session.");
  if (KEPLER_TYPES.has(ref.type)) {
    const found = targetOf(store.db, ref.target);
    if (!found) throw new KeplerError("invalid", `Nothing to link to with id ${ref.target}.`);
    if (found.type !== ref.type)
      throw new KeplerError("invalid", `${ref.target} is a ${found.type}, not a ${ref.type}.`);
    return { toType: found.type, to: ref.target, kind };
  }
  let attachment: PreparedAttachment;
  switch (ref.type) {
    case "file": {
      const f = inspectFile(ref.target, callScope().localAccess(projectId, ref.target));
      // A small file is matched by its bytes, hashed before anything is copied.
      const match: AttachmentMatch =
        "bytes" in f
          ? { kind: "managed", locator: "", recorded: null, size: f.bytes.length, sha256: f.sha256 }
          : f.row;
      const again = citedAlready(store, memoryId, prepared, match);
      if (again) return { toType: "attachment", to: again, kind };
      attachment = "bytes" in f ? storeFile(store.dataDir, f) : f;
      return { toType: "attachment", to: attachment.row.id, kind, attachment };
    }
    case "url":
      attachment = prepareUrl(ref.target);
      break;
    case "pr":
      attachment = preparePull(store.dataDir, ref.target);
      break;
    default:
      attachment = prepareCommit(ref.target, repoDir);
  }
  const again = citedAlready(store, memoryId, prepared, attachment.row);
  if (again) return { toType: "attachment", to: again, kind };
  return { toType: "attachment", to: attachment.row.id, kind, attachment };
}

/**
 * Checks every reference and prepares its attachment (a small granted file is copied now). Any
 * refusal discards what was already prepared, so a refused save leaves no copied file behind.
 * With `memoryId` (an update), evidence the memory already cites is reused, not stored again; a
 * reference given twice in one call is linked once.
 */
export function prepareReferences(
  store: Store,
  refs: ReferenceInput[] | undefined,
  repoDir: string | null,
  projectId: string | null,
  memoryId?: string,
): PreparedReference[] {
  const prepared: PreparedReference[] = [];
  try {
    for (const ref of refs ?? []) {
      const p = prepareOne(store, ref, repoDir, projectId, memoryId, prepared);
      if (!prepared.some((q) => q.to === p.to && q.kind === p.kind)) prepared.push(p);
    }
  } catch (e) {
    discardReferences(prepared);
    throw e;
  }
  return prepared;
}

/** Inside the write, after the version: stores each attachment and links it, in the order given. */
export function applyReferences(
  db: Db,
  caller: Caller,
  memoryId: string,
  prepared: PreparedReference[],
  reason: string | null,
): void {
  for (const p of prepared) {
    if (p.file) {
      relyOnFile(db, memoryId, caller, p.file);
      if (p.file.baseline === null && !p.file.blocked) enqueue(db, "check_files", {});
      continue;
    }
    if (p.attachment) {
      insertAttachment(db, p.attachment.row);
      if (needsRecording(p.attachment.row))
        enqueue(db, "record_reference", { attachmentId: p.attachment.row.id });
    }
    // A changed snapshot replaces only this relationship. Keep the old row for historical traces.
    if (p.toType === "attachment") {
      const prior = db
        .prepare(`select l.to_id from link l join attachment a on a.id=l.to_id
        join attachment fresh on fresh.id=? and fresh.kind=a.kind and fresh.locator=a.locator
        where l.from_id=? and l.kind=? and l.to_type='attachment' and a.id<>fresh.id
        and (a.kind='pr' or (a.kind='local' and fresh.size is not null))`)
        .all(p.to, memoryId, p.kind) as { to_id: string }[];
      for (const { to_id } of prior) {
        recordLinkEvent(db, {
          from: memoryId,
          to: to_id,
          toType: "attachment",
          kind: p.kind,
          event: "removed",
          actor: caller,
          reason,
        });
        db.prepare("delete from link where from_id=? and to_id=? and kind=?").run(
          memoryId,
          to_id,
          p.kind,
        );
      }
    }
    // restamp: evidence cited again arrives with this version too, as memory_link re-stamps.
    insertLink(db, caller, memoryId, p.to, p.kind, false, { reason, restamp: true });
  }
}

/**
 * What a save leaves for the record_reference job: a PR whose state the cache did not have, and a
 * granted large local file still to hash. An ungranted file has no size and is never read.
 */
function needsRecording(row: PreparedAttachment["row"]): boolean {
  if (row.kind === "local") return row.size !== null && row.sha256 === null;
  if (row.kind !== "pr") return false;
  try {
    return (JSON.parse(row.recorded ?? "{}") as { state?: unknown }).state === undefined;
  } catch {
    return false;
  }
}

/** Removes managed copies made for references that will not be stored. */
export function discardReferences(prepared: PreparedReference[]): void {
  for (const p of prepared) p.attachment?.discard();
}
