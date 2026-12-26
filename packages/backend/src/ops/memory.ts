// Memory operations. The MCP server and the app's back-end host both call these,
// so Claude and the user can always do the same things (blueprint §2.1).

import { randomUUID } from "node:crypto";
import { z } from "zod";
import { checkCheckoutClaims } from "../db/checkout-reviews.js";
import type { Db } from "../db/connection.js";
import { failedApproaches, isLiveDecision } from "../db/failures.js";
import { oneLine } from "../db/fold.js";
import {
  embeddedText,
  getMemory,
  listVersions,
  recentMemories,
  writeVersion,
} from "../db/memory-rows.js";
import { type Store, writeTx } from "../db/open.js";
import {
  instruction,
  protectDispute,
  reviewHistory,
  reviewWarnings,
  withWarnings,
} from "../db/reviews.js";
import {
  fileSecondary,
  placeMemory,
  type SecondaryPlacement,
  type TopicPlacement,
  unassigned,
} from "../db/topics.js";
import { embed, embedderAvailable } from "../embed/model.js";
import { queuePassages } from "../embed/passages.js";
import { KeplerError } from "../errors.js";
import { enqueue } from "../jobs/queue.js";
import { appendLog } from "../logs.js";
import { attribute } from "../provenance/attribute.js";
import { type VersionProvenance, withVersionProvenance } from "../provenance/scope.js";
import {
  applyReferences,
  discardReferences,
  type PreparedReference,
  prepareReferences,
  projectRepoDir,
  referencesSchema,
} from "../references/input.js";
import { linkKindSchema } from "../references/link-kinds.js";
import { DUPLICATE_SIMILARITY, nearestMemory } from "../search/vector.js";
import {
  CALLERS,
  type Caller,
  type ChangeTag,
  MEMORY_KINDS,
  type Memory,
  type MemoryDetail,
  type MemoryKind,
  type MemoryVersion,
} from "../types.js";
import { insertLink, listLinks } from "./links.js";
import { resolveProject } from "./projects.js";

/** The kind a memory tool may set. The enum lists session_summary too, so say why it is refused (B-20). */
const KIND_TEXT =
  "fact, preference, decision, event or note. session_summary is written only by session_save_summary";
const TITLE_TEXT = "A short title on one line; line breaks become spaces";
const BODY_TEXT = "The memory itself, written to make sense later on its own";
const MEMORY_ID_TEXT = "The memory's id, from a search, list or briefing";
const SESSION_ID_TEXT =
  "The session this comes from, if your client knows its id; Memento checks it exists. Claude Code sessions are found automatically";

const failedSchema = z.object({
  why: z
    .string()
    .trim()
    .min(1)
    .max(2000)
    .describe("Why it failed, with the exact error text if there was one; search looks here too"),
  decision: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
      "The id of the live decision this failure led to. Memento links that decision to this memory with supports",
    ),
});
const FAILED_TEXT =
  "Marks this as a failed approach: something that was tried and ruled out for a reason that should still hold, never a routine error. The title and body say what was tried, with the evidence";

/** Links the decision to the failure it rests on. One direction only, so a caller can't reverse it. */
function linkDecision(
  db: Db,
  caller: Caller,
  id: string,
  decision: string | undefined,
  reason: string | null,
): void {
  if (!decision) return;
  if (decision === id)
    throw new KeplerError("invalid", "failed.decision can't be the failed approach itself.");
  if (!isLiveDecision(db, decision))
    throw new KeplerError(
      "invalid",
      `failed.decision must be the id of a live decision memory; ${decision} is not one.`,
    );
  insertLink(db, caller, decision, id, "supports", false, { reason, restamp: true });
}

function assertNotSummaryKind(kind: MemoryKind | undefined): void {
  if (kind === "session_summary") {
    throw new KeplerError(
      "invalid",
      'kind "session_summary" is only created by sessions; use session_save_summary.',
    );
  }
}

export const saveMemoryInput = z.object({
  section_id: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
      "Exact section id from knowledge_get, instead of a topic name hint. Refuses a stale or out-of-project selection.",
    ),
  topic: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .optional()
    .describe(
      "Short subject name within this project, as a hint. Memento files the memory under the existing topic with this name or an old name of it, or under the topic its meaning clearly matches; otherwise it stays loose in the asteroid belt. Saving never creates a topic.",
    ),
  also_topics: z
    .array(z.string().trim().min(1).max(80))
    .max(10)
    .optional()
    .describe(
      "Other existing topics this memory also belongs to, by name or old name. Memento lists the memory there too, without copying it. Only existing topics; never creates one. Needs a home topic.",
    ),
  title: z.string().trim().min(1).max(200).describe(TITLE_TEXT),
  body: z.string().trim().min(1).max(20_000).describe(BODY_TEXT),
  kind: z.enum(MEMORY_KINDS).default("note").describe(KIND_TEXT),
  project: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Project name or id; leave out for general memory"),
  pinned: z
    .boolean()
    .default(false)
    .describe("Appears in every briefing; use for lasting facts the user wants always loaded"),
  links: z
    .array(
      z.object({
        to: z.string().trim().min(1).describe("The id of the memory to link to"),
        kind: linkKindSchema,
      }),
    )
    .optional()
    .describe(
      "Link to other memories: to is a memory id, kind is related, supersedes, derived_from or conflicts_with",
    ),
  reason: z
    .string()
    .trim()
    .max(500)
    .optional()
    .describe("Why this is being saved, kept in the history"),
  force: z.boolean().optional().describe("Save even when a near-duplicate exists"),
  session_id: z.string().trim().min(1).max(200).optional().describe(SESSION_ID_TEXT),
  references: referencesSchema,
  failed: failedSchema.optional().describe(FAILED_TEXT),
});
export type SaveMemoryInput = z.input<typeof saveMemoryInput>;

export type SaveResult =
  | {
      status: "saved";
      memory: Memory;
      topic: TopicPlacement;
      /** Only when also_topics was given: the secondary topics it led to (issue #29). */
      also?: SecondaryPlacement;
      /** Only when the session_id passed was not the session Kepler found itself. */
      warning?: string;
    }
  | { status: "duplicate"; existing: Memory; hint: string };

const SIMILAR_HINT =
  "A memory with nearly the same meaning already exists. If the claims differ, preserve both with force: true and ask the user before changing either with memory_update.";

const DUPLICATE_HINT =
  "A memory with this title already exists. If the claims differ, preserve both with force: true and ask the user before changing either with memory_update.";

/** Summarizer mode has neither memory_update nor force, so it gets advice it can follow. */
const BOUND_HINT =
  "Compare the claims. Skip a true duplicate. Save a different claim with a distinct title.";

/** Title as compared for duplicates: NFKC, lower case, no punctuation or symbols, one space. */
function normalizeTitle(title: string): string {
  return title
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\p{P}\p{S}]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

function findDuplicate(db: Db, title: string, projectId: string | null): Memory | undefined {
  const wanted = normalizeTitle(title);
  const rows = db
    .prepare(
      "select id, title from memory where archived = 0 and kind != 'session_summary' and project_id is ? order by rowid",
    )
    .all(projectId) as { id: string; title: string }[];
  const hit = rows.find((r) => normalizeTitle(r.title) === wanted);
  return hit ? getMemory(db, hit.id) : undefined;
}

export interface MemoryRowFields {
  title: string;
  body: string;
  kind: MemoryKind;
  pinned: boolean;
  projectId: string | null;
  reason?: string | null;
  sessionId?: string | null;
  failedWhy?: string | null;
}

/**
 * Inserts a memory, its version 1, and its embed job. Does no transaction of its own:
 * call it inside a writeTx (saveMemory here, summaries in the sessions ops).
 */
export function saveMemoryRow(db: Db, caller: Caller, f: MemoryRowFields): Memory {
  const id = randomUUID();
  const now = new Date().toISOString();
  db.prepare(
    `insert into memory (id, title, body, kind, scope, project_id, source, session_id, pinned, failed_why, created_at, updated_at)
     values (:id, :title, :body, :kind, :scope, :projectId, :source, :sessionId, :pinned, :failedWhy, :now, :now)`,
  ).run({
    id,
    title: f.title,
    body: f.body,
    kind: f.kind,
    scope: f.projectId ? "project" : "general",
    projectId: f.projectId,
    source: caller,
    sessionId: f.sessionId ?? null,
    pinned: f.pinned ? 1 : 0,
    failedWhy: f.failedWhy ?? null,
    now,
  });
  writeVersion(db, id, caller, f.reason ?? null);
  enqueue(db, "embed_memory", { memoryId: id });
  return getMemory(db, id) as Memory;
}

/**
 * Saves a memory unless one with the same title, or nearly the same meaning, already exists in
 * its scope. The text is embedded before the transaction opens: a write transaction is
 * synchronous and cannot wait for the model. With vectorCheck false (the app host, which must
 * not load the model) only the title check runs.
 */
export async function saveMemory(
  store: Store,
  caller: Caller,
  raw: SaveMemoryInput,
  {
    vectorCheck = true,
    boundSessionId,
  }: {
    vectorCheck?: boolean;
    /** Summarizer mode: the memory belongs to this session, links `derived_from` to it, and a `decision` without a project goes to the session's project. */
    boundSessionId?: string;
  } = {},
): Promise<SaveResult> {
  const input = saveMemoryInput.parse(raw);
  input.title = oneLine(input.title);
  assertNotSummaryKind(input.kind);
  // Summarizer mode: the bound session, never one the model names.
  const { warning, ...provenance }: VersionProvenance & { warning?: string } = boundSessionId
    ? { sessionId: boundSessionId, attribution: "automatic" }
    : attribute(store, input.session_id);
  // Also made under force: topic placement needs it even when the duplicate check is skipped.
  let vector: Float32Array | null = null;
  if (vectorCheck && embedderAvailable(store.dataDir)) {
    try {
      const text = embeddedText({ ...input, failedWhy: input.failed?.why });
      vector = (await embed(store.dataDir, [text], "passage"))[0] ?? null;
    } catch {
      vector = null; // no model right now: the title check still runs, topics match by name only
    }
  }
  // References are prepared before the write (a file copy cannot run inside it); none means none.
  let prepared: PreparedReference[] = [];
  if (input.references?.length) {
    const refProject = input.project ? resolveProject(store, input.project).id : null;
    prepared = prepareReferences(
      store,
      input.references,
      projectRepoDir(store.db, refProject),
      refProject,
    );
  }
  let result: SaveResult;
  try {
    result = withVersionProvenance(provenance, () =>
      writeTx(store, (): SaveResult => {
        let projectId = input.project ? resolveProject(store, input.project).id : null;
        if (boundSessionId) {
          const session = store.db
            .prepare("select project_id from session where id = ?")
            .get(boundSessionId) as { project_id: string | null } | undefined;
          if (!session) throw new KeplerError("not_found", `No session with id ${boundSessionId}.`);
          if (!input.project && input.kind === "decision") projectId = session.project_id;
        }
        if (!input.force) {
          const existing = findDuplicate(store.db, input.title, projectId);
          if (existing)
            return {
              status: "duplicate",
              existing,
              hint: boundSessionId ? BOUND_HINT : DUPLICATE_HINT,
            };
          // Near-duplicates saved in quick succession aren't caught until embed_memory has run.
          const near = vector ? nearestMemory(store.db, vector, projectId) : undefined;
          if (near && near.similarity >= DUPLICATE_SIMILARITY) {
            const similar = getMemory(store.db, near.id) as Memory;
            return {
              status: "duplicate",
              existing: similar,
              hint: boundSessionId ? BOUND_HINT : SIMILAR_HINT,
            };
          }
        }
        let topicHint = input.topic;
        if (input.section_id) {
          if (topicHint)
            throw new KeplerError("invalid", "Choose a section_id or a topic hint, not both.");
          topicHint = store.db
            .prepare("select name from topic where project_id is ? and id=?")
            .pluck()
            .get(projectId, input.section_id) as string | undefined;
          if (!topicHint)
            throw new KeplerError(
              "changed_elsewhere",
              "That section is no longer available. Choose a section in this project.",
            );
        }
        const memory = saveMemoryRow(store.db, caller, {
          title: input.title,
          body: input.body,
          kind: input.kind,
          pinned: input.pinned,
          projectId,
          reason: input.reason,
          sessionId: boundSessionId,
          failedWhy: input.failed?.why,
        });
        // A savepoint: if placement fails, only it is undone and the memory stays saved, loose.
        let topic: TopicPlacement;
        try {
          topic = store.db.transaction(() =>
            placeMemory(store.db, {
              projectId,
              memoryId: memory.id,
              hint: topicHint,
              vector,
              caller,
            }),
          )();
        } catch (error) {
          if (input.section_id) throw error;
          appendLog(store.dataDir, "topics.log", `placing ${memory.id} failed: ${String(error)}`);
          topic = unassigned("failed");
        }
        // Its own savepoint, after the home's: a failure here leaves the memory and its home as they are.
        let also: SecondaryPlacement | undefined;
        const hints = input.also_topics;
        if (hints?.length) {
          try {
            also = store.db.transaction(() =>
              fileSecondary(store.db, { projectId, memoryId: memory.id, hints, caller }),
            )();
          } catch (error) {
            appendLog(
              store.dataDir,
              "topics.log",
              `secondary topics for ${memory.id} failed: ${String(error)}`,
            );
            also = { filed: [], skipped: hints.map((hint) => ({ hint, reason: "failed" })) };
          }
        }
        if (boundSessionId) insertLink(store.db, caller, memory.id, boundSessionId, "derived_from");
        for (const link of input.links ?? []) {
          insertLink(store.db, caller, memory.id, link.to, link.kind);
        }
        linkDecision(store.db, caller, memory.id, input.failed?.decision, input.reason ?? null);
        applyReferences(store.db, caller, memory.id, prepared, input.reason ?? null);
        checkCheckoutClaims(store.db, { ...memory, project_id: projectId });
        return {
          status: "saved",
          memory,
          topic,
          ...(also ? { also } : {}),
          ...(warning ? { warning } : {}),
        };
      }),
    );
  } catch (e) {
    discardReferences(prepared);
    throw e;
  }
  // A duplicate stores nothing, so its references' copies go too.
  if (result.status === "duplicate") discardReferences(prepared);
  return result;
}

export const idInput = z.object({ id: z.string().trim().min(1).describe(MEMORY_ID_TEXT) });
export type MemoryIdInput = z.input<typeof idInput>;

function requireMemory(db: Db, id: string): Memory {
  const m = getMemory(db, id);
  if (!m) throw new KeplerError("not_found", `No memory with id ${id}.`);
  return m;
}

export function getMemoryDetail(store: Store, _caller: Caller, raw: MemoryIdInput): MemoryDetail {
  const { id } = idInput.parse(raw);
  const memory = requireMemory(store.db, id);
  const project = memory.projectId
    ? ((store.db.prepare("select id, name from project where id = ?").get(memory.projectId) as
        | { id: string; name: string }
        | undefined) ?? null)
    : null;
  const session = memory.sessionId
    ? ((store.db
        .prepare("select id, display_title as title from session_display where id = ?")
        .get(memory.sessionId) as { id: string; title: string } | undefined) ?? null)
    : null;
  const reviews = reviewWarnings(store.db, [id]);
  const history = reviewHistory(store.db, id);
  const failedApproach = failedApproaches(store.db, [id]).get(id);
  return {
    memory,
    project,
    session,
    links: listLinks(store.db, memory.id),
    ...(failedApproach ? { failedApproach } : {}),
    ...(reviews.length ? { reviews, instruction } : {}),
    ...(history.length ? { reviewHistory: history } : {}),
  };
}

export const updateMemoryInput = idInput.extend({
  title: z.string().trim().min(1).max(200).optional().describe(`New title. ${TITLE_TEXT}`),
  body: z.string().trim().min(1).max(20_000).optional().describe("New body, replacing the old one"),
  kind: z.enum(MEMORY_KINDS).optional().describe(KIND_TEXT),
  // undefined = unchanged, null = general, a string = that project.
  project: z
    .string()
    .trim()
    .min(1)
    .nullable()
    .optional()
    .describe("Project name or id; null moves it to general memory"),
  pinned: z
    .boolean()
    .optional()
    .describe("Appears in every briefing; use for lasting facts the user wants always loaded"),
  reason: z.string().trim().max(500).optional().describe("Why it changed, kept in the history"),
  session_id: z.string().trim().min(1).max(200).optional().describe(SESSION_ID_TEXT),
  references: referencesSchema.describe(
    `${referencesSchema.description}. Passing only references adds them to the current version without writing a new one`,
  ),
  change: z
    .enum(["revision", "evolution"])
    .optional()
    .describe(
      "revision (the default): better wording, same answer. evolution: the answer itself changed (decision, product or knowledge moved on); needs reason",
    ),
  failed: failedSchema
    .nullable()
    .optional()
    .describe(
      `${FAILED_TEXT}. Pass it again to change why or to link a later decision; null removes the mark`,
    ),
  expected_updated_at: z
    .string()
    .optional()
    .describe(
      "The memory's updatedAt as you last read it. If it changed since, nothing is saved and the error gives the current updatedAt",
    ),
});
export type UpdateMemoryInput = z.input<typeof updateMemoryInput>;

export interface MemoryChanges {
  title?: string;
  body?: string;
  kind?: MemoryKind;
  /** undefined = unchanged, null = general. */
  projectId?: string | null;
  pinned?: boolean;
  archived?: boolean;
  /** undefined = unchanged, null = not a failed approach. */
  failedWhy?: string | null;
}

/**
 * Applies the fields that really differ, then writes the next version and queues an embed when
 * the text changed. Returns the memory untouched when nothing differs. Runs inside the caller's writeTx.
 */
export function applyMemoryUpdate(
  db: Db,
  caller: Caller,
  id: string,
  changes: MemoryChanges,
  reason: string | null,
  reviewed = false,
  change: ChangeTag = "revision",
): Memory {
  const current = requireMemory(db, id);

  const next = {
    title: changes.title ?? current.title,
    body: changes.body ?? current.body,
    kind: changes.kind ?? current.kind,
    projectId: changes.projectId === undefined ? current.projectId : changes.projectId,
    pinned: changes.pinned ?? current.pinned,
    archived: changes.archived ?? current.archived,
    failedWhy: changes.failedWhy === undefined ? (current.failedWhy ?? null) : changes.failedWhy,
  };
  const textChanged =
    next.title !== current.title ||
    next.body !== current.body ||
    next.failedWhy !== (current.failedWhy ?? null);
  const changed =
    textChanged ||
    next.kind !== current.kind ||
    next.projectId !== current.projectId ||
    next.pinned !== current.pinned ||
    next.archived !== current.archived;
  if (!changed) return current;
  if (
    !reviewed &&
    (changes.archived === true ||
      (caller !== "user" &&
        (textChanged || next.projectId !== current.projectId || next.kind !== current.kind)))
  )
    protectDispute(db, id);
  // An old embedding must never be used for a new claim if re-embedding backs off.
  if (textChanged)
    db.prepare("delete from memory_vec where rowid=(select rowid from memory where id=?)").run(id);

  db.prepare(
    `update memory set title = :title, body = :body, kind = :kind, scope = :scope,
       project_id = :projectId, pinned = :pinned, archived = :archived, failed_why = :failedWhy, updated_at = :now
     where id = :id`,
  ).run({
    id,
    title: next.title,
    body: next.body,
    kind: next.kind,
    scope: next.projectId ? "project" : "general",
    projectId: next.projectId,
    pinned: next.pinned ? 1 : 0,
    archived: next.archived ? 1 : 0,
    failedWhy: next.failedWhy,
    now: new Date().toISOString(),
  });
  writeVersion(db, id, caller, reason, change);
  if (!next.archived) checkCheckoutClaims(db, { id, ...next, project_id: next.projectId });
  if (textChanged || next.archived !== current.archived)
    enqueue(db, "embed_memory", { memoryId: id });
  else if (next.projectId !== current.projectId || next.kind !== current.kind)
    queuePassages(db, id);
  return requireMemory(db, id);
}

/**
 * A session summary keeps its kind, and its project is its session's: changing either here would
 * leave the session and its summary out of step. Only a real change is refused.
 */
function assertSummaryStays(current: Memory, changes: MemoryChanges): void {
  if (current.kind !== "session_summary") return;
  if (changes.kind !== undefined && changes.kind !== current.kind) {
    throw new KeplerError(
      "invalid",
      `${current.id} is a session summary, so its kind can't change. Correct it with session_update on its session.`,
    );
  }
  if (changes.projectId !== undefined && changes.projectId !== current.projectId) {
    throw new KeplerError(
      "invalid",
      `${current.id} is a session summary: move it with its session through session_update.`,
    );
  }
  if (changes.failedWhy) {
    throw new KeplerError(
      "invalid",
      `${current.id} is a session summary, so it can't be marked as a failed approach. Save the approach as its own memory.`,
    );
  }
}

export function updateMemory(
  store: Store,
  caller: Caller,
  raw: UpdateMemoryInput,
): Memory & { warning?: string } {
  const {
    id,
    project,
    reason,
    change,
    expected_updated_at,
    session_id,
    references,
    failed,
    ...rest
  } = updateMemoryInput.parse(raw);
  if (rest.title !== undefined) rest.title = oneLine(rest.title);
  assertNotSummaryKind(rest.kind);
  if (change === "evolution" && !reason) {
    throw new KeplerError(
      "invalid",
      "An evolution needs a reason: say what changed in the product, decision or knowledge.",
    );
  }
  const { warning, ...provenance } = attribute(store, session_id);
  let prepared: PreparedReference[] = [];
  if (references?.length) {
    // The evolution rule is checked before any file is copied (it is checked again in the write).
    const before = requireMemory(store.db, id);
    if (
      change === "evolution" &&
      (rest.title ?? before.title) === before.title &&
      (rest.body ?? before.body) === before.body
    )
      throw new KeplerError(
        "invalid",
        "An evolution changes the title or body. Use a revision for other changes.",
      );
    const refProject =
      project === undefined
        ? before.projectId
        : project === null
          ? null
          : resolveProject(store, project).id;
    prepared = prepareReferences(
      store,
      references,
      projectRepoDir(store.db, refProject),
      refProject,
      id,
    );
  }
  let updated: Memory;
  try {
    updated = withVersionProvenance(provenance, () =>
      writeTx(store, () => {
        if (expected_updated_at !== undefined) {
          const expected = Date.parse(expected_updated_at);
          if (Number.isNaN(expected)) {
            throw new KeplerError(
              "invalid",
              `expected_updated_at must be the updatedAt you read, such as 2026-12-08T10:00:00.000Z; got "${expected_updated_at}".`,
            );
          }
          const current = requireMemory(store.db, id);
          // Compared as times: "…00Z" and "…00.000Z" are the same moment.
          if (Date.parse(current.updatedAt) !== expected) {
            throw new KeplerError(
              "changed_elsewhere",
              "This memory changed since you opened it. Nothing was saved.",
              { current },
            );
          }
        }
        const changes: MemoryChanges = {
          ...rest,
          failedWhy: failed === undefined ? undefined : (failed?.why ?? null),
        };
        if (project !== undefined) {
          changes.projectId = project === null ? null : resolveProject(store, project).id;
        }
        const current = requireMemory(store.db, id);
        assertSummaryStays(current, changes);
        if (
          change === "evolution" &&
          (changes.title ?? current.title) === current.title &&
          (changes.body ?? current.body) === current.body
        ) {
          throw new KeplerError(
            "invalid",
            "An evolution changes the title or body. Use a revision for other changes.",
          );
        }
        const saved = applyMemoryUpdate(
          store.db,
          caller,
          id,
          changes,
          reason ?? null,
          false,
          change,
        );
        linkDecision(store.db, caller, id, failed?.decision, reason ?? null);
        applyReferences(store.db, caller, id, prepared, reason ?? null);
        return saved;
      }),
    );
  } catch (e) {
    discardReferences(prepared);
    throw e;
  }
  return warning ? { ...updated, warning } : updated;
}

export const forgetInput = idInput.extend({
  reason: z.string().trim().max(500).optional().describe("Why it is archived, kept in the history"),
});
export type ForgetMemoryInput = z.input<typeof forgetInput>;

/** Archives a memory. It stays in history and can be restored. */
export function forgetMemory(store: Store, caller: Caller, raw: ForgetMemoryInput): Memory {
  const { id, reason } = forgetInput.parse(raw);
  return writeTx(store, () =>
    applyMemoryUpdate(store.db, caller, id, { archived: true }, reason ?? null),
  );
}

export function restoreMemory(store: Store, caller: Caller, raw: MemoryIdInput): Memory {
  const { id } = idInput.parse(raw);
  return writeTx(store, () => applyMemoryUpdate(store.db, caller, id, { archived: false }, null));
}

export const memoryHistoryInput = idInput.extend({
  change: z
    .enum(["revision", "evolution"])
    .optional()
    .describe("Only versions of this kind; evolution shows where the answer changed"),
  offset: z.number().int().min(0).optional().describe("Versions to skip, oldest first"),
  limit: z.number().int().min(1).max(200).optional().describe("Most versions to return"),
});
export type MemoryHistoryInput = z.input<typeof memoryHistoryInput>;

/** Oldest first. With no filter or page, every version, as before. */
export function memoryHistory(
  store: Store,
  _caller: Caller,
  raw: MemoryHistoryInput,
): MemoryVersion[] {
  const { id, change, offset, limit } = memoryHistoryInput.parse(raw);
  requireMemory(store.db, id);
  return listVersions(store.db, id, { change, offset, limit });
}

export const restoreVersionInput = idInput.extend({
  version: z.number().int().min(1).describe("The version to put back, from memory_history"),
  reason: z.string().trim().max(500).optional().describe("Why it is restored, kept in the history"),
});
export type RestoreMemoryVersionInput = z.input<typeof restoreVersionInput>;

/**
 * Writes a new version carrying an old version's text, kind, project, pin and failed-approach mark
 * (a session summary's text and pin only). Nothing is lost.
 */
export function restoreMemoryVersion(
  store: Store,
  caller: Caller,
  raw: RestoreMemoryVersionInput,
): Memory {
  const { id, version, reason } = restoreVersionInput.parse(raw);
  return writeTx(store, () => {
    const current = requireMemory(store.db, id);
    const old = listVersions(store.db, id).find((v) => v.version === version);
    if (!old) throw new KeplerError("not_found", `Memory ${id} has no version ${version}.`);
    // A session summary keeps its kind and its session's project, as memory_update does (A-M2):
    // only its text and pin come back, so the session and its summary stay in step.
    const summary = current.kind === "session_summary";
    return applyMemoryUpdate(
      store.db,
      caller,
      id,
      {
        title: old.title,
        body: old.body,
        kind: summary ? current.kind : old.kind,
        projectId: summary ? current.projectId : old.projectId,
        pinned: old.pinned,
        failedWhy: old.failedWhy ?? null,
      },
      reason ?? `restored version ${version}`,
    );
  });
}

export const listMemoriesInput = z.object({
  query: z.string().trim().max(500).optional(),
  limit: z.number().int().min(1).max(500).default(100),
});
export type ListMemoriesInput = z.input<typeof listMemoriesInput>;

/** Reads record nothing; the caller is taken so every op has the same shape. */
export function listMemories(store: Store, _caller: Caller, raw: ListMemoriesInput): Memory[] {
  const input = listMemoriesInput.parse(raw);
  return recentMemories(store.db, { query: input.query || undefined, limit: input.limit });
}

/** The most rows the app's List sheet is sent: a safety stop, far past any real store. */
export const MEMORY_ROWS_MAX = 50_000;
/** The longest snippet, in characters, ellipsis included. */
export const SNIPPET_MAX = 160;

export const listMemoryRowsInput = z.object({
  /** false (default): active memories only. true: archived ones only. */
  archived: z.boolean().default(false),
  /** A project's name or id; null: only memories with no project (About me). */
  project: z.string().trim().min(1).nullable().optional(),
});
export type ListMemoryRowsInput = z.input<typeof listMemoryRowsInput>;

/** A memory as the List sheet shows it: a snippet in place of the body. */
export type MemoryListRow = Omit<Memory, "body" | "scope"> & {
  /** The body's first non-empty line, at most SNIPPET_MAX characters. */
  snippet: string;
  topic?: string;
};

/** The body's first non-empty line, cut to SNIPPET_MAX characters with an ellipsis. */
function snippetOf(head: string): string {
  const line = head.trimStart().split(/\r?\n/, 1)[0]?.trimEnd() ?? "";
  return line.length > SNIPPET_MAX ? `${line.slice(0, SNIPPET_MAX - 1)}…` : line;
}

/**
 * Every memory for the app's List sheet, newest change first, without bodies: the sheet sorts and
 * filters these itself. App-only, so not capped like Claude's memory_list.
 */
export function listMemoryRows(
  store: Store,
  _caller: Caller,
  raw: ListMemoryRowsInput = {},
): MemoryListRow[] {
  const input = listMemoryRowsInput.parse(raw);
  const where = ["archived = :archived"];
  const params: Record<string, string | number> = {
    archived: input.archived ? 1 : 0,
    limit: MEMORY_ROWS_MAX,
  };
  if (input.project === null) {
    where.push("project_id is null");
  } else if (input.project) {
    where.push("project_id = :projectId");
    params.projectId = resolveProject(store, input.project).id;
  }
  // Only the start of the body leaves SQLite; leading blank lines are rare, so a few hundred
  // characters always hold the first line's first SNIPPET_MAX.
  const rows = store.db
    .prepare(
      `select id, title, (select t.name from topic_member tm join topic t on t.id=tm.topic_id where tm.memory_id=memory.id) as topic, substr(body, 1, 400) as head, kind, project_id, source, session_id,
              pinned, archived, failed_why, created_at, updated_at
       from memory where ${where.join(" and ")}
       order by updated_at desc, rowid desc limit :limit`,
    )
    .all(params) as {
    id: string;
    title: string;
    head: string;
    topic: string | null;
    kind: Memory["kind"];
    project_id: string | null;
    source: Memory["source"];
    session_id: string | null;
    pinned: 0 | 1;
    archived: 0 | 1;
    failed_why: string | null;
    created_at: string;
    updated_at: string;
  }[];
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    snippet: snippetOf(r.head),
    ...(r.topic ? { topic: r.topic } : {}),
    kind: r.kind,
    projectId: r.project_id,
    source: r.source,
    sessionId: r.session_id,
    pinned: r.pinned === 1,
    archived: r.archived === 1,
    ...(r.failed_why ? { failedWhy: r.failed_why } : {}),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));
}

const isoDate = (name: string) =>
  z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(`Only memories last changed ${name} this ISO date or datetime, e.g. 2026-12-01`);

export const browseMemoriesInput = z.object({
  project: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe("Project name or id. Leave out for every project and general memory"),
  general: z.boolean().optional().describe("true: only general memory, the memories in no project"),
  kinds: z
    .array(z.enum(MEMORY_KINDS))
    .optional()
    .describe("Only these kinds. Session summaries are left out unless session_summary is listed"),
  pinned: z.boolean().optional().describe("true: only pinned memories; false: only unpinned ones"),
  source: z
    .enum(CALLERS)
    .optional()
    .describe("Who saved it: claude-code, claude-desktop, codex, summarizer or user"),
  archived: z
    .boolean()
    .default(false)
    .describe("true lists archived memories instead of active ones"),
  changed_since: isoDate("on or after"),
  changed_before: isoDate("before"),
  ids: z
    .array(z.string().trim().min(1))
    .min(1)
    .max(100)
    .optional()
    .describe("Only these memories, archived or not: a way to read several at once"),
  sort: z
    .enum(["changed", "created", "title"])
    .default("changed")
    .describe(
      "changed (newest change first, the default), created (newest first) or title (A to Z)",
    ),
  offset: z.number().int().min(0).default(0).describe("Skip this many, to read the next page"),
  limit: z.number().int().min(1).max(200).default(50).describe("How many to return, at most 200"),
  include_body: z
    .boolean()
    .default(false)
    .describe("Return each full body instead of a one-line snippet (at most 50 a page)"),
});
export type BrowseMemoriesInput = z.input<typeof browseMemoriesInput>;

/** A memory as memory_list returns it: its project's name, and a snippet unless bodies were asked for. */
export type BrowsedMemory = Omit<Memory, "body" | "scope" | "projectId"> & {
  project: { id: string; name: string } | null;
  snippet?: string;
  body?: string;
};

export interface MemoryPage {
  /** How many memories match, over every page. */
  total: number;
  offset: number;
  /** The offset of the next page, or null on the last one. */
  nextOffset: number | null;
  memories: BrowsedMemory[];
}

/** Bodies are long: a page that carries them holds at most this many. */
const BODY_PAGE_MAX = 50;

function isoParam(name: string, value: string): string {
  const ms = Date.parse(value);
  if (Number.isNaN(ms))
    throw new KeplerError("invalid", `${name} must be an ISO date or datetime, got "${value}".`);
  return new Date(ms).toISOString();
}

/**
 * Claude's way to browse: every memory that matches the filters, one page at a time. Search ranks
 * by meaning; this lists by date or title, so "list all my memories" has an answer.
 */
export function browseMemories(
  store: Store,
  _caller: Caller,
  raw: BrowseMemoriesInput,
): MemoryPage {
  const input = browseMemoriesInput.parse(raw);
  if (input.project && input.general) {
    throw new KeplerError("invalid", "Pass project or general, not both.");
  }
  const where: string[] = [];
  const params: Record<string, string | number> = {};
  if (input.ids) {
    // Asking for memories by id reads them as they are: archived or not.
    const keys = input.ids.map((_, i) => `:id${i}`);
    input.ids.forEach((id, i) => {
      params[`id${i}`] = id;
    });
    where.push(`m.id in (${keys.join(", ")})`);
  } else {
    where.push("m.archived = :archived");
    params.archived = input.archived ? 1 : 0;
  }
  if (input.project) {
    where.push("m.project_id = :projectId");
    params.projectId = resolveProject(store, input.project).id;
  }
  if (input.general) where.push("m.project_id is null");
  if (input.kinds) {
    const keys = input.kinds.map((_, i) => `:kind${i}`);
    input.kinds.forEach((k, i) => {
      params[`kind${i}`] = k;
    });
    where.push(`m.kind in (${keys.join(", ")})`);
  } else if (!input.ids) {
    // Summaries belong to sessions: session_list and session_get show them.
    where.push("m.kind != 'session_summary'");
  }
  if (input.pinned !== undefined) {
    where.push("m.pinned = :pinned");
    params.pinned = input.pinned ? 1 : 0;
  }
  if (input.source) {
    where.push("m.source = :source");
    params.source = input.source;
  }
  if (input.changed_since) {
    where.push("m.updated_at >= :since");
    params.since = isoParam("changed_since", input.changed_since);
  }
  if (input.changed_before) {
    where.push("m.updated_at < :before");
    params.before = isoParam("changed_before", input.changed_before);
  }

  const filter = where.join(" and ");
  const total = (
    store.db.prepare(`select count(*) as n from memory m where ${filter}`).get(params) as {
      n: number;
    }
  ).n;
  const order =
    input.sort === "title"
      ? "m.title collate nocase asc, m.rowid asc"
      : input.sort === "created"
        ? "m.created_at desc, m.rowid desc"
        : "m.updated_at desc, m.rowid desc";
  const limit = input.include_body ? Math.min(input.limit, BODY_PAGE_MAX) : input.limit;
  const rows = store.db
    .prepare(
      `select m.id, m.title, ${input.include_body ? "m.body" : "substr(m.body, 1, 400)"} as body,
              m.kind, m.project_id, p.name as project_name, m.source, m.session_id, m.pinned,
              m.archived, m.failed_why, m.created_at, m.updated_at
       from memory m left join project p on p.id = m.project_id
       where ${filter} order by ${order} limit :limit offset :offset`,
    )
    .all({ ...params, limit, offset: input.offset }) as {
    id: string;
    title: string;
    body: string;
    kind: Memory["kind"];
    project_id: string | null;
    project_name: string | null;
    source: Memory["source"];
    session_id: string | null;
    pinned: 0 | 1;
    archived: 0 | 1;
    failed_why: string | null;
    created_at: string;
    updated_at: string;
  }[];
  const memories = rows.map((r): BrowsedMemory => {
    const text = input.include_body ? { body: r.body } : { snippet: snippetOf(r.body) };
    return {
      id: r.id,
      title: r.title,
      ...text,
      kind: r.kind,
      project:
        r.project_id && r.project_name !== null ? { id: r.project_id, name: r.project_name } : null,
      source: r.source,
      sessionId: r.session_id,
      pinned: r.pinned === 1,
      archived: r.archived === 1,
      ...(r.failed_why ? { failedWhy: r.failed_why } : {}),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  });
  const end = input.offset + memories.length;
  return {
    total,
    offset: input.offset,
    nextOffset: end < total ? end : null,
    memories,
    ...withWarnings(store.db, memories),
  };
}

export const updateMemoriesInput = z.object({
  ids: z.array(z.string().trim().min(1)).min(1).max(200).describe("The memories to change"),
  project: z
    .string()
    .trim()
    .min(1)
    .nullable()
    .optional()
    .describe("Move them to this project (name or id); null moves them to general memory"),
  pinned: z.boolean().optional().describe("Pin or unpin them"),
  kind: z.enum(MEMORY_KINDS).optional().describe(KIND_TEXT),
  archived: z
    .boolean()
    .optional()
    .describe("true archives them, false restores them; archived memories can always be restored"),
  reason: z.string().trim().max(500).optional().describe("Why they changed, kept in each history"),
});
export type UpdateMemoriesInput = z.input<typeof updateMemoriesInput>;

export interface UpdateMemoriesResult {
  /** How many memories really changed; the rest already were as asked. */
  changed: number;
  unchanged: number;
  memories: { id: string; title: string }[];
}

/**
 * The app's bulk actions for Claude: one change to many memories in one transaction. Each memory
 * goes through applyMemoryUpdate, so each gets its own history version, exactly as memory_update.
 * If any id is wrong, nothing is changed.
 */
export function updateMemories(
  store: Store,
  caller: Caller,
  raw: UpdateMemoriesInput,
): UpdateMemoriesResult {
  const { ids, project, reason, ...rest } = updateMemoriesInput.parse(raw);
  assertNotSummaryKind(rest.kind);
  if (project === undefined && Object.values(rest).every((v) => v === undefined)) {
    throw new KeplerError("invalid", "Nothing to change: pass project, pinned, kind or archived.");
  }
  const unique = [...new Set(ids)];
  return writeTx(store, () => {
    const changes: MemoryChanges = { ...rest };
    if (project !== undefined) {
      changes.projectId = project === null ? null : resolveProject(store, project).id;
    }
    const result: UpdateMemoriesResult = { changed: 0, unchanged: 0, memories: [] };
    for (const id of unique) {
      const current = requireMemory(store.db, id);
      if (current.kind === "session_summary" && (project !== undefined || rest.kind)) {
        throw new KeplerError(
          "invalid",
          `${id} is a session summary: move it with its session through session_update.`,
        );
      }
      const differs =
        (changes.projectId !== undefined && changes.projectId !== current.projectId) ||
        (changes.pinned !== undefined && changes.pinned !== current.pinned) ||
        (changes.kind !== undefined && changes.kind !== current.kind) ||
        (changes.archived !== undefined && changes.archived !== current.archived);
      const next = applyMemoryUpdate(store.db, caller, id, changes, reason ?? null);
      if (differs) result.changed += 1;
      else result.unchanged += 1;
      result.memories.push({ id, title: next.title });
    }
    return result;
  });
}
