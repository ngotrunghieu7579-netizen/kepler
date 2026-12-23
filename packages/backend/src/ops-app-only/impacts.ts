// "Still true": the user's answer to an item under "Possibly out of date". App-only: an agent can
// read the checks through knowledge_get but must not answer them for the user.
import { z } from "zod";
import { acceptFile } from "../db/memory-files.js";
import { type Store, writeTx } from "../db/open.js";
import { KeplerError } from "../errors.js";
import { evidence } from "../knowledge/evidence.js";
import { mentions } from "../knowledge/mentions.js";
import { loadSources } from "../knowledge/sources.js";
import { ended } from "../knowledge/synthesis.js";
import { resolveProject } from "../ops/projects.js";
import { insertLink } from "../references/link-write.js";
import type { Caller, LinkKind } from "../types.js";

const id = z.string().trim().min(1);
const revision = z.object({ id, version: z.int().nonnegative() });
export const confirmImpactInput = z.object({
  project: id.optional(),
  source: revision,
  target: z.object({ id, type: z.string().min(1) }),
  relation: z.string().min(1),
  /** The target's version the user looked at, as the projection gave it. */
  confirm: z.string().min(1),
  previous: revision.optional(),
});
export type ConfirmImpactInput = z.input<typeof confirmImpactInput>;

/**
 * Finds the same item in the live projection first, so an answer about versions that changed
 * meanwhile is refused. A text match is hidden for these versions; a recorded link is recorded
 * again at the target's current version, which clears its warning.
 */
export function confirmImpact(
  store: Store,
  caller: Caller,
  raw: ConfirmImpactInput,
): { confirmed: true } {
  const input = confirmImpactInput.parse(raw);
  if (caller !== "user")
    throw new KeplerError("invalid", "Only the user can say that an item is still true.");
  return writeTx(store, () => {
    const { db } = store;
    const project = input.project ? resolveProject(store, input.project) : null;
    if (project?.archived)
      throw new KeplerError("invalid", "This project is archived. Restore it to make changes.");
    const scope = project?.id ?? null;
    const sources = loadSources(db, scope).filter((m) => !ended(m));
    const all = new Map(sources.map((m) => [m.id, m]));
    const { source, target, relation, previous, confirm } = input;
    // Evidence first: it settles each memory's status, which the text scan then reads.
    const links = evidence(db, scope, all, true);
    const edges = relation === "possible_impact" ? mentions(db, scope, all, true).items : links;
    const live = edges.some(
      (e) =>
        e.relation === relation &&
        e.confirm === confirm &&
        e.source.id === source.id &&
        e.source.version === source.version &&
        e.target.id === target.id &&
        e.target.type === target.type &&
        e.previous?.id === previous?.id &&
        e.previous?.version === previous?.version,
    );
    if (!live)
      throw new KeplerError(
        "changed_elsewhere",
        "This item changed since you opened it. Check it again.",
      );
    if (previous)
      db.prepare(
        `insert or ignore into impact_dismissal (source_id,source_version,previous_id,previous_version,
         target_type,target_id,target_version,created_at) values (?,?,?,?,?,?,?,?)`,
      ).run(
        source.id,
        all.get(source.id)?.revised,
        previous.id,
        previous.version,
        target.type,
        target.id,
        confirm,
        new Date().toISOString(),
      );
    else if (target.type === "file") acceptFile(db, source.id, target.id, confirm);
    else
      insertLink(db, caller, source.id, target.id, relation as LinkKind, false, { restamp: true });
    return { confirmed: true };
  });
}
