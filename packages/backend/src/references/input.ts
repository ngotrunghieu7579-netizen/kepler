// The optional `references` a memory_save or memory_update brings: evidence and other things the
// memory rests on. Prepared before the write transaction (a file copy cannot run inside it), applied
// inside it after the version is written, so each link_event carries the version they arrived with.
// No network: a PR's state comes from the shared cache (Task 13's job fills what it lacks).
import { z } from "zod";
import type { Db } from "../db/connection.js";
import type { Store } from "../db/open.js";
import { KeplerError } from "../errors.js";
import { enqueue } from "../jobs/queue.js";
import { callScope } from "../provenance/scope.js";
import type { Caller, LinkKind, LinkTargetType } from "../types.js";
import {
  insertAttachment,
  type PreparedAttachment,
  prepareCommit,
  prepareFile,
  preparePull,
  prepareUrl,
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
    "Evidence and other things this memory rests on: type memory, document, session, skill or handoff with its id; file with an absolute path (small files are copied into Kepler, large ones are referenced); url; pr as a GitHub PR URL or owner/repo#number; commit as a sha. kind defaults to supports; depends_on only for a memory",
  );
export type ReferenceInput = NonNullable<z.infer<typeof referencesSchema>>[number];

export interface PreparedReference {
  toType: LinkTargetType;
  to: string;
  kind: LinkKind;
  attachment?: PreparedAttachment;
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

function prepareOne(
  store: Store,
  ref: ReferenceInput,
  repoDir: string | null,
  projectId: string | null,
): PreparedReference {
  const kind: LinkKind = ref.kind ?? "supports";
  if (kind === "depends_on" && ref.type !== "memory")
    throw new KeplerError("invalid", "depends_on points at a memory.");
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
    case "file":
      attachment = prepareFile(
        store.dataDir,
        ref.target,
        callScope().localAccess(projectId, ref.target),
      );
      break;
    case "url":
      attachment = prepareUrl(ref.target);
      break;
    case "pr":
      attachment = preparePull(store.dataDir, ref.target);
      break;
    default:
      attachment = prepareCommit(ref.target, repoDir);
  }
  return { toType: "attachment", to: attachment.row.id, kind, attachment };
}

/**
 * Checks every reference and prepares its attachment (a small granted file is copied now). Any
 * refusal discards what was already prepared, so a refused save leaves no copied file behind.
 */
export function prepareReferences(
  store: Store,
  refs: ReferenceInput[] | undefined,
  repoDir: string | null,
  projectId: string | null,
): PreparedReference[] {
  const prepared: PreparedReference[] = [];
  try {
    for (const ref of refs ?? []) prepared.push(prepareOne(store, ref, repoDir, projectId));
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
    if (p.attachment) {
      insertAttachment(db, p.attachment.row);
      if (needsRecording(p.attachment.row))
        enqueue(db, "record_reference", { attachmentId: p.attachment.row.id });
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
