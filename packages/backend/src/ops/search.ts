// Keyword search over memories, session summaries and documents.

import { z } from "zod";
import { liveConflicts } from "../db/conflicts.js";
import { dependencyChanged } from "../db/dependencies.js";
import { failedApproaches } from "../db/failures.js";
import type { Store } from "../db/open.js";
import { instruction, reviewWarnings } from "../db/reviews.js";
import { liveReplacers } from "../db/supersedes.js";
import { topicLabels } from "../db/topics.js";
import { passageMode } from "../embed/passages.js";
import { appendLog } from "../logs.js";
import {
  type ChunkCandidate,
  cjkTerms,
  ftsChunks,
  ftsMemories,
  ftsQuery,
  likeChunks,
  likeMemories,
  type MemoryCandidate,
  type SearchFilter,
} from "../search/fts.js";

import { embedQuery } from "../search/query-vector.js";
import { boost, rrf } from "../search/rank.js";
import { passageMemories, vectorChunks, vectorMemories } from "../search/vector.js";
import { type Caller, MEMORY_KINDS, type SearchHit } from "../types.js";
import { resolveProject } from "./projects.js";

export const searchMemoryInput = z.object({
  query: z.string().trim().min(1).max(500).describe("Words or a question, in any language"),
  project: z.string().trim().min(1).optional().describe("Project name or id to search within"),
  section: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe(
      "Search memories in one section id and its descendants, unfiled, or all for just this project. Without project these search only personal memories.",
    ),
  kinds: z
    .array(z.enum(MEMORY_KINDS))
    .optional()
    .describe(
      "Only memories of these kinds (session_summary for session summaries). Documents are left out when kinds is given",
    ),
  include_archived: z.boolean().default(false).describe("Also search archived items"),
  include_superseded: z
    .boolean()
    .default(false)
    .describe(
      "Also return memories that a newer memory replaces (a supersedes link). They are left out by default; each one shown says what replaced it in replacedBy",
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(50)
    .default(10)
    .describe("How many hits to return, at most 50"),
});
export type SearchMemoryInput = z.input<typeof searchMemoryInput>;

export interface SearchOptions {
  /**
   * "always" (the MCP server) loads the model if it must; "if-loaded" (the app host) uses
   * meaning-based search only when the model is already loaded in this process, so a search
   * never waits for a load.
   */
  vectors?: "always" | "if-loaded";
}

/** Keyword search, merged with meaning-based search when the embedding model is present. */
export async function searchMemory(
  store: Store,
  _caller: Caller,
  raw: SearchMemoryInput,
  { vectors = "always" }: SearchOptions = {},
): Promise<SearchHit[]> {
  const input = searchMemoryInput.parse(raw);
  const q = ftsQuery(input.query);
  const queryVec = await embedQuery(store, input.query, vectors);
  if (!q && !queryVec) return [];

  const projectId = input.project ? resolveProject(store, input.project).id : undefined;
  const filter: SearchFilter = {
    includeArchived: input.include_archived,
    includeSuperseded: input.include_superseded,
    projectId,
    kinds: input.kinds,
    section: input.section,
  };
  const run = (match: string) => ({
    memories: ftsMemories(store.db, match, filter),
    chunks: input.kinds || input.section ? [] : ftsChunks(store.db, match, filter),
  });
  let found: { memories: MemoryCandidate[]; chunks: ChunkCandidate[] } = {
    memories: [],
    chunks: [],
  };
  if (q) {
    found = run(q.and);
    if (found.memories.length === 0 && found.chunks.length === 0) found = run(q.or);
  }
  // CJK words sit inside one long token, so the tokenizer misses most of them: look inside the
  // text too while fewer than `limit` were found. Those rank after the keyword hits (B-18).
  const terms = cjkTerms(input.query);
  const short = input.limit - found.memories.length - found.chunks.length;
  if (terms && short > 0) {
    const memories = likeMemories(
      store.db,
      terms,
      filter,
      short,
      new Set(found.memories.map((m) => m.id)),
    );
    const chunks =
      input.kinds || input.section
        ? []
        : likeChunks(store.db, terms, filter, short, new Set(found.chunks.map((c) => c.docId)));
    found = {
      memories: [...found.memories, ...memories],
      chunks: [...found.chunks, ...chunks],
    };
  }
  const near = queryVec
    ? {
        memories: vectorMemories(store.db, queryVec, filter),
        chunks: input.kinds || input.section ? [] : vectorChunks(store.db, queryVec, filter),
      }
    : { memories: [], chunks: [] };

  const mode = passageMode("search");
  let passages: MemoryCandidate[] = [];
  if (queryVec && mode !== "off") {
    try {
      const start = performance.now();
      const matches = passageMemories(store.db, queryVec, filter);
      if (mode === "on") passages = matches;
      else {
        const existing = new Set([...near.memories, ...found.memories].map((m) => m.id));
        appendLog(
          store.dataDir,
          "retrieval.log",
          `search matches=${matches.length} additional=${matches.filter((m) => !existing.has(m.id)).length} ms=${Math.round(performance.now() - start)}`,
        );
      }
    } catch {
      appendLog(
        store.dataDir,
        "retrieval.log",
        "Passage search unavailable. Using ordinary search.",
      );
    }
  }
  const scores = rrf([
    found.memories.map((m) => `m:${m.id}`),
    found.chunks.map((c) => `d:${c.docId}`),
    near.memories.map((m) => `m:${m.id}`),
    near.chunks.map((c) => `d:${c.docId}`),
    passages.map((m) => `m:${m.id}`),
  ]);
  // One entry per item; the keyword version wins because its snippet marks the matched words.
  const memories = new Map(
    [...near.memories, ...passages, ...found.memories].map((m) => [m.id, m]),
  );
  const chunks = new Map([...near.chunks, ...found.chunks].map((c) => [c.docId, c]));
  const now = new Date();
  const hits: SearchHit[] = [
    ...[...memories.values()].map((m) => memoryHit(m, scores, projectId, now)),
    ...[...chunks.values()].map((c) => documentHit(c, scores, projectId, now)),
  ];
  hits.sort((a, b) => b.score - a.score || b.updatedAt.localeCompare(a.updatedAt));
  const top = hits.slice(0, input.limit);
  // A replaced memory still shown (pinned, or asked for) says what replaced it.
  const memoryIdOf = new Map(
    [...memories.values()].map((m) => [
      m.kind === "session_summary" && m.sessionId ? m.sessionId : m.id,
      m.id,
    ]),
  );
  const shown = top.filter((h) => h.type !== "document").map((h) => memoryIdOf.get(h.id) ?? h.id);
  const replacers = liveReplacers(store.db, shown);
  // Memories that disagree with a hit are named on it, matched by the query or not, so the
  // agent sees both claims and not only whichever ranked higher.
  const conflicts = liveConflicts(store.db, shown);
  const pending = reviewWarnings(store.db, shown);
  const disputed = new Set(pending.flatMap((r) => [r.a, r.b]));
  const changed = dependencyChanged(store.db, shown);
  const failures = failedApproaches(store.db, shown);
  const notified = new Set<string>();
  // Secondary topics (issue #29): a memory hit names its home topic and the others it is in.
  const labels = topicLabels(
    store.db,
    top.filter((h) => h.type === "memory").map((h) => h.id),
  );
  for (const h of top) {
    const label = h.type === "memory" ? labels.get(h.id) : undefined;
    if (label) {
      h.topic = label.topic;
      if (label.alsoIn.length) h.alsoIn = label.alsoIn;
    }
    if (h.type === "document") continue;
    const memoryId = memoryIdOf.get(h.id) ?? h.id;
    const failure = failures.get(memoryId);
    if (failure) h.failedApproach = failure;
    if (disputed.has(memoryId)) Object.assign(h, { disputed: true });
    if (changed.has(memoryId)) Object.assign(h, { dependencyChanged: true });
    const reviews = pending
      .slice(0, 3)
      .filter((p) => (p.a === memoryId || p.b === memoryId) && !notified.has(p.id));
    if (reviews.length) {
      Object.assign(h, { reviews, ...(!notified.size ? { instruction } : {}) });
      for (const p of reviews) notified.add(p.id);
    }
    const newest = replacers.get(memoryId)?.[0];
    if (newest) h.replacedBy = newest;
    const others = conflicts.get(memoryId);
    if (others) h.conflictsWith = others;
  }
  return top;
}

function memoryHit(
  m: MemoryCandidate,
  scores: Map<string, number>,
  projectId: string | undefined,
  now: Date,
): SearchHit {
  const inProject = projectId !== undefined && m.projectId === projectId;
  const score = boost(
    scores.get(`m:${m.id}`) ?? 0,
    { pinned: m.pinned, inProject, updatedAt: m.updatedAt },
    now,
  );
  const session = m.kind === "session_summary" && m.sessionId !== null;
  return {
    type: session ? "session" : "memory",
    id: session ? (m.sessionId as string) : m.id,
    title: m.title,
    snippet: m.snippet,
    kind: m.kind,
    project: m.projectId && m.projectName ? { id: m.projectId, name: m.projectName } : null,
    pinned: m.pinned,
    updatedAt: m.updatedAt,
    score,
  };
}

function documentHit(
  c: ChunkCandidate,
  scores: Map<string, number>,
  projectId: string | undefined,
  now: Date,
): SearchHit {
  const score = boost(
    scores.get(`d:${c.docId}`) ?? 0,
    {
      pinned: false,
      inProject: projectId !== undefined && c.projectId === projectId,
      updatedAt: c.updatedAt,
    },
    now,
  );
  return {
    type: "document",
    id: c.docId,
    title: c.title,
    snippet: c.snippet,
    path: c.path,
    project: { id: c.projectId, name: c.projectName },
    pinned: false,
    updatedAt: c.updatedAt,
    score,
  };
}
