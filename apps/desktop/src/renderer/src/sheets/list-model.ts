// The List sheet's logic without the screen: sorting, filtering, search ranks and selection
// ranges. Rows are the slim rows the host sends (a snippet, no body), not full memories.
import type { MemoryListRow, SearchHit } from "@kepler/backend/protocol";
import { sameAgent } from "../data/agents";

export type MemoryRow = MemoryListRow;
export type SortKey = "changed" | "created" | "title" | "relevance";

/** Accents and case don't decide the order: "Ánh" sits beside "Anh". */
const titleCollator = new Intl.Collator(undefined, { sensitivity: "base" });

/**
 * A new array, in the order asked for. Changed and created put the newest first (the host's
 * timestamps are ISO strings, which order as text). Relevance follows `ranks` (see `rankHits`);
 * rows without a rank go last. Equal rows keep the order they came in.
 */
export function sortMemories(
  rows: readonly MemoryRow[],
  by: SortKey,
  ranks?: ReadonlyMap<string, number>,
): MemoryRow[] {
  const sorted = [...rows];
  switch (by) {
    case "changed":
      return sorted.sort((a, b) =>
        a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0,
      );
    case "created":
      return sorted.sort((a, b) =>
        a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0,
      );
    case "title":
      return sorted.sort((a, b) => titleCollator.compare(a.title, b.title));
    case "relevance": {
      if (!ranks) return sorted;
      const rank = (row: MemoryRow) => ranks.get(row.id) ?? Number.POSITIVE_INFINITY;
      return sorted.sort((a, b) => rank(a) - rank(b));
    }
  }
}

export interface MemoryFilter {
  /** undefined: any project. null: About me (no project). A string: that project's id. */
  project?: string | null;
  kind?: MemoryRow["kind"];
  source?: MemoryRow["source"];
  /** true: pinned ones only. false or undefined: no filter. */
  pinned?: boolean;
  /** Set: only memories archived (true) or active (false). Undefined: both. */
  archived?: boolean;
}

/** The rows that pass every filter that is set. */
export function filterMemories(rows: readonly MemoryRow[], filter: MemoryFilter): MemoryRow[] {
  const { project, kind, source, pinned, archived } = filter;
  return rows.filter(
    (row) =>
      (project === undefined || row.projectId === project) &&
      (kind === undefined || row.kind === kind) &&
      (source === undefined || sameAgent(row.source, source)) &&
      (!pinned || row.pinned) &&
      (archived === undefined || row.archived === archived),
  );
}

/** Each memory hit's place in the search results (0 is the best). Sessions and documents are left out. */
export function rankHits(hits: readonly SearchHit[]): Map<string, number> {
  const ranks = new Map<string, number>();
  for (const hit of hits) {
    if (hit.type === "memory" && !ranks.has(hit.id)) ranks.set(hit.id, ranks.size);
  }
  return ranks;
}

/** While searching, only the rows the search found. */
export function onlyRanked(
  rows: readonly MemoryRow[],
  ranks: ReadonlyMap<string, number>,
): MemoryRow[] {
  return rows.filter((row) => ranks.has(row.id));
}

/** The ids from `from` to `to` (either way round) in the list's order; just `to` if an end isn't in it. */
export function rangeIds(rows: readonly MemoryRow[], from: string, to: string): string[] {
  const a = rows.findIndex((row) => row.id === from);
  const b = rows.findIndex((row) => row.id === to);
  if (a < 0 || b < 0) return [to];
  return rows.slice(Math.min(a, b), Math.max(a, b) + 1).map((row) => row.id);
}
