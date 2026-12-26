// memory_trace: how a memory came to be. Read-only; assembles the version log, the link_event log
// and the session tables, now or as they stood at one version.
import { z } from "zod";
import { briefedVersionsOf } from "../db/briefing-record.js";
import { changedDependencies } from "../db/dependencies.js";
import { failedMark } from "../db/failures.js";
import { type LiveReference, liveReferencesAt } from "../db/link-events.js";
import { fileState, fileTitle, memoryFiles } from "../db/memory-files.js";
import { getMemory, listVersions } from "../db/memory-rows.js";
import type { Store } from "../db/open.js";
import { sessionCommitsOf } from "../db/session-commits.js";
import { sessionSkills } from "../db/session-skills.js";
import { KeplerError } from "../errors.js";
import { callScope } from "../provenance/scope.js";
import { checkCommits } from "../references/commits.js";
import {
  referenceCommitCheck,
  referenceState,
  sessionCommitCheck,
  sessionCommitNow,
} from "../references/states.js";
import type {
  Caller,
  LinkKind,
  MemoryTrace,
  MemoryVersion,
  TraceEvolution,
  TraceReference,
  TraceSession,
} from "../types.js";
import { idInput } from "./memory.js";

const PARTS = ["evolutions", "references", "sessions"] as const;

export const memoryTraceInput = idInput.extend({
  at_version: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe(
      "Rebuild what it said and cited at this version, as it stood until the next version replaced it",
    ),
  include: z
    .array(z.enum(PARTS))
    .min(1)
    .optional()
    .describe("Parts to return; leave out for all three"),
});
export type MemoryTraceInput = z.input<typeof memoryTraceInput>;

function evolutions(store: Store, memoryId: string, versions: MemoryVersion[]): TraceEvolution[] {
  const added = store.db.prepare(
    `select distinct to_id from link_event
      where from_id = ? and event = 'added' and memory_version = ? order by to_id`,
  );
  const out: TraceEvolution[] = [];
  let revisions = 0;
  for (const v of versions) {
    if (v.version === 1) continue;
    if (v.change !== "evolution") {
      revisions++;
      continue;
    }
    out.push({
      version: v.version,
      createdAt: v.createdAt,
      reason: v.reason ?? "",
      changedBy: v.changedBy,
      sessionId: v.sessionId,
      revisionsBefore: revisions,
      referencesAdded: added.pluck().all(memoryId, v.version) as string[],
    });
    revisions = 0;
  }
  return out;
}

type LocalAccess = ReturnType<typeof callScope>["localAccess"];

interface SessionRow {
  id: string;
  versions: MemoryVersion[];
  title: string | null;
  client: string | null;
  projectId: string | null;
  commits: ReturnType<typeof sessionCommitsOf>;
}

function sessionRows(store: Store, versions: MemoryVersion[]): SessionRow[] {
  const bySession = new Map<string, MemoryVersion[]>();
  for (const v of versions) {
    if (v.sessionId === null) continue;
    bySession.set(v.sessionId, [...(bySession.get(v.sessionId) ?? []), v]);
  }
  const row = store.db.prepare(
    "select display_title as title, client, project_id from session_display where id = ?",
  );
  return [...bySession].map(([id, vs]) => {
    const s = row.get(id) as
      | { title: string | null; client: string | null; project_id: string | null }
      | undefined;
    return {
      id,
      versions: vs,
      title: s?.title ?? null,
      client: s?.client ?? null,
      projectId: s?.project_id ?? null,
      commits: sessionCommitsOf(store.db, id),
    };
  });
}

function sessions(
  store: Store,
  memoryId: string,
  rows: SessionRow[],
  access: LocalAccess,
): TraceSession[] {
  return rows.map(({ id, versions: vs, title, client, projectId, commits }) => ({
    id,
    title,
    client,
    versions: vs.map((v) => v.version),
    // The newest version's: a check at capture may have cleared an older one's.
    attribution: vs[vs.length - 1]?.attribution ?? "automatic",
    skills: sessionSkills(store.db, id).map(({ name, skillId, version, invokedAt }) => ({
      name,
      skillId,
      version,
      invokedAt,
    })),
    briefings: briefedVersionsOf(store.db, id).map((b) => ({
      at: b.at,
      source: b.source,
      version: b.memories.find((m) => m.id === memoryId)?.version ?? null,
    })),
    commits: commits.map(({ kind, ref, repo, title, url }) => ({
      kind,
      ref,
      repo,
      title,
      url,
      now: sessionCommitNow(store.dataDir, { kind, ref, repo }, projectId, access),
    })),
  }));
}

function references(
  store: Store,
  memoryId: string,
  projectId: string | null,
  live: LiveReference[],
  at: number | undefined,
  access: LocalAccess,
): TraceReference[] {
  // "Dependency changed" is a state of the live links now: shown on the current trace only.
  const evolved = new Map(
    at === undefined
      ? changedDependencies(store.db, [memoryId]).map((d) => [d.target, d.version] as const)
      : [],
  );
  return live.map((r) => {
    const version = r.kind === "depends_on" ? evolved.get(r.to) : undefined;
    return {
      ...referenceState(
        store.db,
        store.dataDir,
        { toType: r.toType, to: r.to, stamp: r.stamp, projectId },
        access,
      ),
      id: r.to,
      kind: r.kind as LinkKind,
      ...failedMark(store.db, r.to),
      addedInVersion: r.memoryVersion,
      addedAt: r.at,
      addedBy: r.actor,
      ...(version === undefined
        ? {}
        : { dependencyChanged: true as const, evolvedInVersion: version }),
    };
  });
}

export function memoryTrace(store: Store, _caller: Caller, raw: MemoryTraceInput): MemoryTrace {
  const input = memoryTraceInput.parse(raw);
  const memory = getMemory(store.db, input.id);
  if (!memory) throw new KeplerError("not_found", `No memory with id ${input.id}.`);
  const all = listVersions(store.db, memory.id);
  const at = input.at_version;
  const shown = at === undefined ? all : all.filter((v) => v.version <= at);
  const atRow = at === undefined ? undefined : all.find((v) => v.version === at);
  if (at !== undefined && !atRow)
    throw new KeplerError("invalid", `Memory ${memory.id} has no version ${at}.`);
  const latest = atRow ?? all[all.length - 1];
  const parts = new Set(input.include ?? PARTS);
  const trace: MemoryTrace = {
    id: memory.id,
    title: latest?.title ?? memory.title,
    version: latest?.version ?? 1,
    atVersion: at ?? null,
  };
  const access = callScope().localAccess;
  const projectId = latest?.projectId ?? memory.projectId;
  const live = parts.has("references") ? liveReferencesAt(store.db, memory.id, at) : undefined;
  const rows = parts.has("sessions") ? sessionRows(store, shown) : undefined;
  // Every commit this trace shows, asked about with one git per checkout before any is read.
  checkCommits([
    ...(live ?? []).flatMap(
      (r) =>
        referenceCommitCheck(
          store.db,
          { toType: r.toType, to: r.to, stamp: r.stamp, projectId },
          access,
        ) ?? [],
    ),
    ...(rows ?? []).flatMap((row) =>
      row.commits.flatMap((c) => sessionCommitCheck(c, row.projectId, access) ?? []),
    ),
  ]);
  if (parts.has("evolutions")) trace.evolutions = evolutions(store, memory.id, shown);
  if (live) trace.references = references(store, memory.id, projectId, live, at, access);
  // What it relies on now. Like "dependency changed", this is about the current memory only.
  const files = live && at === undefined ? memoryFiles(store.db, [memory.id]) : [];
  if (files.length)
    trace.files = files.map((f) => ({
      path: f.path,
      title: fileTitle(f.path),
      ...(access(projectId, f.path)
        ? { ...fileState(f), ...(f.changed ? { changed: true as const } : {}) }
        : { state: "unavailable" as const, text: "Not checked: no access granted" }),
    }));
  if (rows) trace.sessions = sessions(store, memory.id, rows, access);
  return trace;
}
