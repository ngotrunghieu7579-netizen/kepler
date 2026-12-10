// What the Projects sheet works out from the rows it already has. The back end's project list
// carries a memory count and the folders but no sessions or last activity, so those are counted
// here from the memory and session rows (the same rows the List and Sessions sheets read).
import type {
  MemoryListRow,
  ProjectRamp,
  ProjectSummary,
  SessionView,
} from "@kepler/backend/protocol";
import { RAMP_NAMES } from "../theme/tokens";

export interface ProjectStats {
  memories: number;
  sessions: number;
  /** The newest memory change or session start, as an ISO time, or null for an empty project. */
  lastActivity: string | null;
}

const newer = (a: string | null, b: string): string => (a !== null && a > b ? a : b);

/** Counts and last activity per project id; `null` is About me (memories with no project). */
export function statsByProject(
  memories: readonly Pick<MemoryListRow, "projectId" | "updatedAt">[],
  sessions: readonly Pick<SessionView, "projectId" | "startedAt" | "endedAt">[],
): Map<string | null, ProjectStats> {
  const stats = new Map<string | null, ProjectStats>();
  const of = (id: string | null) => {
    let entry = stats.get(id);
    if (!entry) {
      entry = { memories: 0, sessions: 0, lastActivity: null };
      stats.set(id, entry);
    }
    return entry;
  };
  for (const m of memories) {
    const entry = of(m.projectId);
    entry.memories += 1;
    entry.lastActivity = newer(entry.lastActivity, m.updatedAt);
  }
  // Sessions with no project belong to nothing: About me is memories only.
  for (const s of sessions) {
    if (s.projectId === null) continue;
    const entry = of(s.projectId);
    entry.sessions += 1;
    entry.lastActivity = newer(entry.lastActivity, s.endedAt ?? s.startedAt);
  }
  return stats;
}

/** Size steps for a tile: how many memories it holds, log-scaled so one big project doesn't swallow the sheet. */
export type TileSize = 1 | 2 | 3;

export function tileSize(memories: number): TileSize {
  const steps = Math.log2(memories + 1); // 0 -> 0, 3 -> 2, 15 -> 4, 63 -> 6
  return steps < 2.5 ? 1 : steps < 4.5 ? 2 : 3;
}

/** The swatch's width in px: 36 for an empty project, growing with the log of its memories up to 84. */
export function swatchSize(memories: number): number {
  return Math.round(Math.min(84, 36 + Math.log2(memories + 1) * 8));
}

/** Biggest first, so the dense grid reads from the largest planet down; ties by name. */
export function sortForTiles<T extends { name: string; memoryCount: number }>(projects: T[]): T[] {
  return [...projects].sort(
    (a, b) => b.memoryCount - a.memoryCount || a.name.localeCompare(b.name),
  );
}

/**
 * The ramp a new project gets if the person doesn't pick one: the first no active project uses,
 * as the back end does. Null when all eight are taken (the back end then cycles; the form shows none selected).
 */
export function firstUnusedRamp(
  projects: readonly Pick<ProjectSummary, "color" | "archived">[],
): ProjectRamp | null {
  const used = new Set(projects.filter((p) => !p.archived).map((p) => p.color));
  return RAMP_NAMES.find((ramp) => !used.has(ramp)) ?? null;
}

const dayFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const DAY_MS = 86_400_000;

/** "Today", "Yesterday", "3 days ago", then "Nov 18": when something last happened. */
export function sinceLabel(iso: string, now: number = Date.now()): string {
  const days = Math.floor((startOfDay(now) - startOfDay(Date.parse(iso))) / DAY_MS);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 7) return `${days} days ago`;
  return dayFormat.format(new Date(iso));
}

function startOfDay(time: number): number {
  const d = new Date(time);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

export const memoriesNoun = (n: number) => (n === 1 ? "memory" : "memories");
export const sessionsNoun = (n: number) => (n === 1 ? "session" : "sessions");
export const memoriesLabel = (n: number) => `${n.toLocaleString()} ${memoriesNoun(n)}`;
export const sessionsLabel = (n: number) => `${n.toLocaleString()} ${sessionsNoun(n)}`;
