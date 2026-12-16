// memory_trace: how a memory came to be. Read-only; assembles the version log, the link_event log
// and the session tables, now or as they stood at one version.
import { z } from "zod";
import { briefingsOf } from "../db/briefing-record.js";
import { changedDependencies } from "../db/dependencies.js";
import { liveReferencesAt } from "../db/link-events.js";
import { getMemory, listVersions } from "../db/memory-rows.js";
import type { Store } from "../db/open.js";
import { sessionCommitsOf } from "../db/session-commits.js";
import { sessionSkills } from "../db/session-skills.js";
import { KeplerError } from "../errors.js";
import { callScope } from "../provenance/scope.js";
import { referenceState, sessionCommitNow } from "../references/states.js";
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

function sessions(store: Store, memoryId: string, versions: MemoryVersion[]): TraceSession[] {
  const bySession = new Map<string, MemoryVersion[]>();
  for (const v of versions) {
    if (v.sessionId === null) continue;
    bySession.set(v.sessionId, [...(bySession.get(v.sessionId) ?? []), v]);
  }
  const row = store.db.prepare("select title, client from session where id = ?");
  const access = callScope().localAccess;
  return [...bySession].map(([id, vs]) => {
    const s = row.get(id) as { title: string | null; client: string | null } | undefined;
    return {
      id,
      title: s?.title ?? null,
      client: s?.client ?? null,
      versions: vs.map((v) => v.version),
      // The newest version's: a check at capture may have cleared an older one's.
      attribution: vs[vs.length - 1]?.attribution ?? "automatic",
      skills: sessionSkills(store.db, id).map(({ name, skillId, version, invokedAt }) => ({
        name,
        skillId,
        version,
        invokedAt,
      })),
      briefings: briefingsOf(store.db, id).map((b) => ({
        at: b.at,
        source: b.source,
        version: b.memories.find((m) => m.id === memoryId)?.version ?? null,
      })),
      commits: sessionCommitsOf(store.db, id).map(({ kind, ref, repo, title, url }) => ({
        kind,
        ref,
        repo,
        title,
        url,
        now: sessionCommitNow(store.dataDir, { kind, ref, repo }, access),
      })),
    };
  });
}

function references(
  store: Store,
  memoryId: string,
  projectId: string | null,
  at?: number,
): TraceReference[] {
  const access = callScope().localAccess;
  // "Dependency changed" is a state of the live links now: shown on the current trace only.
  const evolved = new Map(
    at === undefined
      ? changedDependencies(store.db, [memoryId]).map((d) => [d.target, d.version] as const)
      : [],
  );
  return liveReferencesAt(store.db, memoryId, at).map((r) => {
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
  if (parts.has("evolutions")) trace.evolutions = evolutions(store, memory.id, shown);
  if (parts.has("references"))
    trace.references = references(store, memory.id, latest?.projectId ?? memory.projectId, at);
  if (parts.has("sessions")) trace.sessions = sessions(store, memory.id, shown);
  return trace;
}
