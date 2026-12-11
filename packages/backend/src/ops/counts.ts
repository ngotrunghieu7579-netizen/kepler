// How much is in the store: the app's dock counts (countAll, app-only), and Claude's fuller
// overview (keplerStats, the memory_stats tool).
import { z } from "zod";
import type { Store } from "../db/open.js";
import type { Caller } from "../types.js";

export interface Counts {
  /** Active memories: what the List sheet shows by default, session summaries included. */
  memories: number;
  /** Active sessions: what the Sessions timeline shows by default. */
  sessions: number;
  /** Active projects: what listProjects returns by default. */
  projects: number;
}

/** One count query per table, each over the rows its list shows when nothing is filtered. */
export function countAll(store: Store, _caller: Caller): Counts {
  const count = (table: "memory" | "session" | "project") =>
    (
      store.db.prepare(`select count(*) as n from ${table} where archived = 0`).get() as {
        n: number;
      }
    ).n;
  return { memories: count("memory"), sessions: count("session"), projects: count("project") };
}

export const keplerStatsInput = z.object({});
export type KeplerStatsInput = z.input<typeof keplerStatsInput>;

export interface KeplerStats {
  memories: {
    /** Active memories, session summaries not counted (they are counted under sessions). */
    active: number;
    archived: number;
    pinned: number;
    /** Active memories in no project. */
    general: number;
    /**
     * Active memories in an archived project: projects[] leaves those projects out, so
     * active = general + the projects' memories + this (B-21).
     */
    inArchivedProjects: number;
    byKind: Record<string, number>;
    /** Who saved the active memories. */
    bySource: Record<string, number>;
  };
  sessions: {
    active: number;
    archived: number;
    /** Active sessions with no summary yet. */
    unsummarized: number;
    /** Active sessions filed under no project. */
    unfiled: number;
    byClient: Record<string, number>;
  };
  /** Active projects, oldest first, with what each holds. */
  projects: { id: string; name: string; memories: number; sessions: number; documents: number }[];
  archivedProjects: number;
  documents: { active: number; recycled: number };
}

/** What Kepler holds, in one read: for "how much do you know about me?" and for planning a clean-up. */
export function keplerStats(
  store: Store,
  _caller: Caller,
  raw: KeplerStatsInput = {},
): KeplerStats {
  keplerStatsInput.parse(raw);
  const db = store.db;
  const n = (sql: string): number => (db.prepare(sql).get() as { n: number }).n;
  const tally = (sql: string): Record<string, number> =>
    Object.fromEntries(
      (db.prepare(sql).all() as { k: string; n: number }[]).map((r) => [r.k, r.n]),
    );
  const notSummary = "kind != 'session_summary'";
  const projects = db
    .prepare(
      `select p.id, p.name,
         (select count(*) from memory m where m.project_id = p.id and m.archived = 0 and m.${notSummary}) as memories,
         (select count(*) from session s where s.project_id = p.id and s.archived = 0) as sessions,
         (select count(*) from document d where d.project_id = p.id and d.recycled = 0) as documents
       from project p where p.archived = 0 order by p.created_at, p.rowid`,
    )
    .all() as KeplerStats["projects"];
  return {
    memories: {
      active: n(`select count(*) as n from memory where archived = 0 and ${notSummary}`),
      archived: n(`select count(*) as n from memory where archived = 1 and ${notSummary}`),
      pinned: n(
        `select count(*) as n from memory where archived = 0 and pinned = 1 and ${notSummary}`,
      ),
      general: n(
        `select count(*) as n from memory where archived = 0 and project_id is null and ${notSummary}`,
      ),
      inArchivedProjects: n(
        `select count(*) as n from memory m join project p on p.id = m.project_id
         where m.archived = 0 and p.archived = 1 and m.${notSummary}`,
      ),
      byKind: tally(
        `select kind as k, count(*) as n from memory where archived = 0 and ${notSummary} group by kind order by kind`,
      ),
      bySource: tally(
        `select source as k, count(*) as n from memory where archived = 0 and ${notSummary} group by source order by source`,
      ),
    },
    sessions: {
      active: n("select count(*) as n from session where archived = 0"),
      archived: n("select count(*) as n from session where archived = 1"),
      unsummarized: n(
        "select count(*) as n from session where archived = 0 and summary_memory_id is null",
      ),
      unfiled: n("select count(*) as n from session where archived = 0 and project_id is null"),
      byClient: tally(
        "select client as k, count(*) as n from session where archived = 0 group by client order by client",
      ),
    },
    projects,
    archivedProjects: n("select count(*) as n from project where archived = 1"),
    documents: {
      active: n("select count(*) as n from document where recycled = 0"),
      recycled: n("select count(*) as n from document where recycled = 1"),
    },
  };
}
