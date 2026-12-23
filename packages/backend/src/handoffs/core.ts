import { createHash, randomBytes, randomUUID } from "node:crypto";
import { type Store, writeTx } from "../db/open.js";
import { findProject } from "../db/project-rows.js";
import { KeplerError } from "../errors.js";
import { callScope } from "../provenance/scope.js";
import { attachmentReferenced } from "../references/referenced.js";
import {
  type Detail,
  type EventRow,
  fields,
  type Identity,
  type Inputs,
  type Page,
  type Receipt,
  type Resource,
  type Summary,
  schemas,
} from "./schema.js";

export interface Context {
  store: Store;
  /** Re-read connection grants after asynchronous file work. */
  refresh?: () => Context;
  client: string;
  connection: string;
  desktop?: boolean;
  hours: number;
  allows: (project: string | null) => boolean;
  grants: { project: string | null; path: string; folder: boolean }[];
}
type ActorInput = { agent?: string; platform?: string; session_id?: string };
export function actor(c: Context, i: ActorInput): Identity {
  return {
    client: c.client,
    connection: c.connection,
    agent: c.desktop ? "You" : (i.agent ?? c.client),
    platform: c.desktop ? "Memento" : (i.platform ?? c.client),
    // The session the call really came from wins over what the agent typed: the Stop hook finds a
    // session's own handoffs by it.
    session_id: callScope().automaticSession ?? i.session_id,
  };
}
export function missing(): never {
  throw new KeplerError("not_found", "Handoff or resource unavailable.");
}
export function invalid(message: string): never {
  throw new KeplerError("invalid", message);
}
function scope(c: Context, i: { project?: string; general?: true }) {
  if (i.project && i.general) invalid("Choose either a project or General.");
  if (!i.project && !i.general) return undefined;
  const id = i.project ? (findProject(c.store.db, i.project)?.id ?? missing()) : null;
  if (!c.allows(id)) missing();
  return id;
}
function digest(token: string) {
  return createHash("sha256").update(token).digest("hex");
}
function deadline(c: Context, at: string | null) {
  return at ? new Date(Date.parse(at) + c.hours * 3600000).toISOString() : null;
}
function conflict(): never {
  throw new KeplerError(
    "changed_elsewhere",
    "This handoff changed. Read it again with handoff_get before continuing.",
  );
}
type DbRow = Omit<Summary, "origin" | "claimant" | "takeover_available_at"> & {
  origin: string;
  claimant: string | null;
};
function summary(c: Context, r: DbRow): Summary {
  return {
    ...r,
    origin: JSON.parse(r.origin),
    claimant: r.claimant ? JSON.parse(r.claimant) : null,
    takeover_available_at: deadline(c, r.activity_at),
  };
}
const columns =
  "id,project_id,title,status,origin,created_at,updated_at,revision,parent_id,successor_id,claimant,claimed_at,activity_at,done,total,attachment_count";
function resolve(
  c: Context,
  p: string | null,
  id: string,
  type: Resource["type"],
  stamp?: string,
): Resource {
  const db = c.store.db;
  const row = (
    type === "memory"
      ? db.prepare(
          `select title name,archived,(select cast(max(version) as text) from memory_version where memory_id=m.id) stamp from memory m where id=? and project_id is ?`,
        )
      : db.prepare(
          `select name,archived,content_hash stamp from skill s where id=? and removed_at is null and exists(select 1 from skill_install i where i.skill_id=s.id and i.missing_state is null and (i.scope!='project' or i.project_id=?) and i.content_hash=s.content_hash)`,
        )
  ).get(id, p) as { name: string; stamp: string; archived: number } | undefined;
  if (!row && !stamp) missing();
  return {
    id,
    type,
    stamp: stamp ?? row?.stamp ?? "",
    state: !row
      ? "unavailable"
      : row.archived
        ? "archived"
        : stamp && stamp !== row.stamp
          ? "changed"
          : "current",
    name: row?.name,
  };
}
function validate(c: Context, d: Detail, creation = false) {
  const work = fields.parse(
    Object.fromEntries(Object.entries(d).filter(([k]) => Object.hasOwn(fields.shape, k))),
  );
  const text = [
    work.objective,
    ...work.tasks.filter((t) => !t.done).map((t) => t.text),
    ...(work.next_steps ?? []),
  ].find((v) => v && /[\p{L}\p{N}]/u.test(v));
  if (!text) invalid("Describe the objective or at least one remaining task or next step.");
  if (creation && !work.objective) d.objective = text;
  const ids = new Set<string>();
  d.tasks = work.tasks.map((t) => {
    const id = t.id ?? randomUUID();
    if (ids.has(id)) invalid("Task IDs must be unique.");
    ids.add(id);
    return { ...t, id };
  });
  const refs = (type: Resource["type"], keys: string[]) =>
    [...new Set(keys)].map((id) => {
      const old = d.resources.find((r) => r.id === id && r.type === type);
      const ref = resolve(c, d.project_id, id, type, old?.stamp);
      // Don't put resolved titles or skill bodies into permanent history.
      return { type, id, stamp: ref.stamp, state: ref.state };
    });
  d.resources = [
    ...refs("memory", work.memories ?? []),
    ...refs("skill", [...(work.required_skills ?? []), ...(work.used_skills ?? [])]),
  ];
  if (Buffer.byteLength(JSON.stringify(d)) > 512 * 1024)
    invalid("Keep handoff context under 512 KiB. Attach larger material separately.");
}
function hydrate(c: Context, d: Detail) {
  d.takeover_available_at = deadline(c, d.activity_at);
  d.resources = d.resources.map((r) => resolve(c, d.project_id, r.id, r.type, r.stamp));
  return d;
}
export function get(c: Context, raw: Inputs["get"], revision?: number): Detail {
  const { id } = schemas.get.parse({ id: raw.id });
  const row = c.store.db
    .prepare(
      `select h.project_id,r.snapshot from handoff h join handoff_revision r on r.handoff_id=h.id and r.revision=coalesce(?,h.revision) where h.id=?`,
    )
    .get(revision ?? null, id) as { project_id: string | null; snapshot: string } | undefined;
  if (!row || !c.allows(row.project_id)) missing();
  return hydrate(c, JSON.parse(row.snapshot));
}
export function list(c: Context, raw: Inputs["list"]): Page<Summary> {
  const i = schemas.list.parse(raw),
    project = scope(c, i);
  const where: string[] = [],
    args: (string | number | null)[] = [];
  if (project !== undefined) {
    where.push("project_id is ?");
    args.push(project);
  } else {
    const allowed = (c.store.db.prepare("select id from project").all() as { id: string }[])
      .map((x) => x.id)
      .filter(c.allows);
    where.push("(project_id in (select value from json_each(?)) or (project_id is null and ?))");
    args.push(JSON.stringify(allowed), Number(c.allows(null)));
  }
  if (i.status) {
    where.push("status=?");
    args.push(i.status);
  } else where.push("status!='archived'");
  if (i.query) {
    where.push("instr(search_text,?)>0");
    args.push(i.query.toLowerCase());
  }
  if (i.eligible) {
    where.push("status='in_progress' and activity_at<=?");
    args.push(new Date(Date.now() - c.hours * 3600000).toISOString());
  }
  const from = ` from handoff where ${where.join(" and ")}`;
  const order = {
    title: "title collate nocase",
    created: "created_at desc",
    updated: "updated_at desc",
  }[i.sort];
  const total = Number(
    c.store.db
      .prepare(`select count(*)${from}`)
      .pluck()
      .get(...args),
  );
  const rows = c.store.db
    .prepare(`select ${columns}${from} order by ${order},id limit ? offset ?`)
    .all(...args, i.limit, i.offset) as DbRow[];
  return {
    items: rows.map((r) => summary(c, r)),
    total,
    next_offset: i.offset + i.limit < total ? i.offset + i.limit : null,
  };
}
export function history(
  c: Context,
  raw: Inputs["history"],
): Page<EventRow> & { snapshot?: Detail } {
  const i = schemas.history.parse(raw),
    current = get(c, i);
  const rows = c.store.db
    .prepare(
      "select revision,at,actor,event from handoff_revision where handoff_id=? order by revision desc limit ? offset ?",
    )
    .all(i.id, i.limit, i.offset) as (Omit<EventRow, "actor"> & { actor: string })[];
  return {
    items: rows.map((r) => ({ ...r, actor: JSON.parse(r.actor) })),
    total: current.revision,
    next_offset: i.offset + i.limit < current.revision ? i.offset + i.limit : null,
    ...(i.revision ? { snapshot: get(c, i, i.revision) } : {}),
  };
}

// Only called under BEGIN IMMEDIATE. Never return, serialize or log a stored claim digest.
export function record(
  c: Context,
  d: Detail,
  by: Identity,
  event: string,
  token?: string,
): Receipt {
  const db = c.store.db,
    now = new Date().toISOString();
  validate(c, d, d.revision === 0);
  d.updated_at = now;
  d.revision++;
  d.done = d.tasks.filter((t) => t.done).length;
  d.total = d.tasks.length;
  d.attachment_count = d.attachment_ids.length;
  if (d.status === "in_progress") {
    d.activity_at = now;
    d.takeover_available_at = deadline(c, now);
  } else {
    d.claimant = null;
    d.claimed_at = null;
    d.activity_at = null;
    d.takeover_available_at = null;
  }
  const index = {
    id: d.id,
    project_id: d.project_id,
    title: d.title,
    status: d.status,
    origin: JSON.stringify(d.origin),
    created_at: d.created_at,
    updated_at: now,
    revision: d.revision,
    parent_id: d.parent_id,
    successor_id: d.successor_id,
    claimant: d.claimant ? JSON.stringify(d.claimant) : null,
    claimed_at: d.claimed_at,
    activity_at: d.activity_at,
    done: d.done,
    total: d.total,
    attachment_count: d.attachment_count,
    search_text: [d.title, d.description, d.objective].join(" ").toLowerCase(),
    claim_digest: token ? digest(token) : null,
  };
  const keys = Object.keys(index);
  const changed = db
    .prepare(
      d.revision === 1
        ? `insert into handoff (${keys.join(",")}) values (${keys.map((k) => `@${k}`).join(",")})`
        : `update handoff set ${keys.map((k) => `${k}=@${k}`).join(",")} where id=@id and revision=@revision-1`,
    )
    .run(index);
  if (changed.changes !== 1) conflict();
  db.prepare(
    "insert into handoff_revision(handoff_id,revision,at,actor,event,snapshot) values(?,?,?,?,?,?)",
  ).run(d.id, d.revision, now, JSON.stringify(by), event, JSON.stringify(d));
  return { id: d.id, revision: d.revision, status: d.status };
}
type Check = { id: string; expected_version: number; claim_token?: string };
export function ownsClaim(c: Context, d: Detail, token?: string) {
  if (!token || d.claimant?.connection !== c.connection) return false;
  const hash = c.store.db.prepare("select claim_digest from handoff where id=?").pluck().get(d.id);
  return hash === digest(token);
}
/** Agents claim open work before changing it. The person using the app doesn't have to. */
export const editable = (c: Context, d: Detail) =>
  d.status === "draft" || d.status === "in_progress" || (!!c.desktop && d.status === "open");
export function check(c: Context, i: Check, skipOwner = false) {
  const d = get(c, i);
  if (d.revision !== i.expected_version) conflict();
  if (d.status === "in_progress" && !skipOwner && !ownsClaim(c, d, i.claim_token))
    throw new KeplerError("denied", "The current claim token and connection are required.");
  return d;
}
function publish(
  c: Context,
  d: Detail,
  by: Identity,
  i: { parent_expected_version?: number; claim_token?: string },
) {
  if (!d.proposed_parent) return;
  const id = d.proposed_parent;
  if (!i.parent_expected_version) invalid("Supply parent_expected_version to publish a successor.");
  const parent = check(c, {
    id,
    expected_version: i.parent_expected_version,
    claim_token: i.claim_token,
  });
  if (parent.project_id !== d.project_id) missing();
  if (parent.status === "draft" || !editable(c, parent) || parent.successor_id)
    invalid("Claim the current parent before publishing a successor.");
  parent.status = "archived";
  parent.successor_id = d.id;
  d.parent_id = id;
  delete d.proposed_parent;
  record(c, parent, by, "continued");
}
export function create(c: Context, raw: Inputs["create"]): Receipt {
  const i = schemas.create.parse(raw);
  return writeTx(c.store, () => {
    const p = scope(c, i);
    if (p === undefined) invalid("Pass a project or general=true.");
    if (i.parent_id && get(c, { id: i.parent_id }).project_id !== p) missing();
    const by = actor(c, i),
      now = new Date().toISOString();
    const work = fields.parse(
      Object.fromEntries(Object.entries(i).filter(([k]) => Object.hasOwn(fields.shape, k))),
    );
    const d: Detail = {
      ...work,
      id: randomUUID(),
      project_id: p,
      status: i.status,
      origin: by,
      created_at: now,
      updated_at: now,
      revision: 0,
      parent_id: null,
      successor_id: null,
      claimant: null,
      claimed_at: null,
      activity_at: null,
      takeover_available_at: null,
      total: 0,
      done: 0,
      attachment_count: 0,
      resources: [],
      attachment_ids: [],
      schema_version: 1,
      proposed_parent: i.parent_id,
    };
    if (d.status === "open") publish(c, d, by, i);
    return { ...record(c, d, by, "created"), archived_parent_id: d.parent_id ?? undefined };
  });
}
export type Transition = "claim" | "update" | "release" | "complete" | "archive";
export function change(
  c: Context,
  action: Transition,
  raw: Inputs[Transition],
  force = false,
): Receipt {
  const i = schemas[action].parse(raw);
  return writeTx(c.store, () => {
    const by = actor(c, i),
      override = force && c.desktop && action === "release";
    const d = check(c, i, action === "claim" || override);
    let token = i.claim_token,
      event: string = action;
    if (action === "claim") {
      const takeover = "takeover" in i && i.takeover;
      if (
        takeover
          ? d.status !== "in_progress" ||
            !d.takeover_available_at ||
            Date.parse(d.takeover_available_at) > Date.now()
          : d.status !== "open"
      )
        throw new KeplerError("conflict", "This handoff is not available for that claim.");
      token = randomBytes(32).toString("hex");
      d.status = "in_progress";
      d.claimant = by;
      d.claimed_at = new Date().toISOString();
      if (takeover) event = "takeover";
    } else if ("patch" in i) {
      if (!editable(c, d)) invalid("Edit a draft or claim open work first.");
      Object.assign(d, i.patch);
      // Only update inputs allow null. Store cleared notes as absent in the revision.
      if (d.continuation_prompt === null) delete d.continuation_prompt;
      if ("publish" in i && i.publish) {
        if (d.status !== "draft") invalid("Only drafts can be published.");
        publish(c, d, by, i);
        d.status = "open";
        event = "published";
      }
    } else if (action === "archive") {
      if (d.status === "in_progress" || d.status === "archived")
        invalid("Release active work before archiving.");
      d.status = "archived";
    } else {
      const finishing = action === "complete" && !!c.desktop && d.status === "open";
      if (d.status !== "in_progress" && !finishing) invalid("Claim this handoff first.");
      d.status = action === "complete" ? "completed" : "open";
      if (override) event = "forced release";
    }
    const receipt = record(c, d, by, event, d.status === "in_progress" ? token : undefined);
    return {
      ...receipt,
      ...(action === "claim" ? { claim_token: token } : {}),
      ...(event === "published" && d.parent_id ? { archived_parent_id: d.parent_id } : {}),
    };
  });
}
export function deleteArchived(c: Context, i: Check) {
  if (!c.desktop) missing();
  return writeTx(c.store, () => {
    const d = check(c, i);
    if (d.status !== "archived") invalid("Archive the handoff before deleting.");
    // Include detached historical references. Managed files follow backup retention instead.
    const refs = c.store.db
      .prepare("select attachment_id from handoff_attachment where handoff_id=?")
      .pluck()
      .all(d.id) as string[];
    c.store.db.prepare("delete from handoff where id=?").run(d.id);
    // A URL or path another handoff or any memory still cites (now or in its history) stays.
    const drop = c.store.db.prepare(
      "delete from attachment where id=? and kind in ('local','url')",
    );
    for (const ref of refs) if (!attachmentReferenced(c.store.db, ref)) drop.run(ref);
    return { id: d.id };
  });
}
