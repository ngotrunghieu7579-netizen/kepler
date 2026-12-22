// What Home works out from the rows it is sent: days in the user's own time zone, which notes to
// show, the chart's columns and the opening lines. No drawing here.
import type { HomeFeed, ProjectSummary, SessionRowView } from "@kepler/backend/protocol";
import { startOfDay } from "../project-stats";
import { families } from "../sessions/families";

export type Note = HomeFeed["recent"][number];

const DAY = 86_400_000;
/** The chart's days, today included. */
export const CHART_DAYS = 30;
/** How many notes the list opens with, and how many more each "more" shows. */
export const SHOWN = 6;
export const MORE = 10;
/** Of those, at most this many from the first, second and third day. */
const PER_DAY = [3, 2, 1];

/** Whole local days between a moment and now: 0 is today. */
export function daysAgo(at: string, now: number): number {
  const from = startOfDay(new Date(at)).getTime();
  return Math.round((startOfDay(new Date(now)).getTime() - from) / DAY);
}

/** Local midnight of the chart's first day. */
export function chartStart(now: number): string {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - CHART_DAYS + 1).toISOString();
}

export function dayLabel(ago: number, now: number): string {
  if (ago <= 0) return "Today";
  if (ago === 1) return "Yesterday";
  const d = new Date(now);
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate() - ago);
  if (ago < 7) return day.toLocaleDateString(undefined, { weekday: "long" });
  return day.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(day.getFullYear() === d.getFullYear() ? {} : { year: "numeric" }),
  });
}

export const clockTime = (at: string) =>
  new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

export function greeting(now: number): string {
  const hour = new Date(now).getHours();
  if (hour >= 5 && hour < 12) return "Good morning";
  return hour >= 12 && hour < 18 ? "Good afternoon" : "Good evening";
}

export interface DayGroup {
  ago: number;
  notes: Note[];
  /** Notes saved that day and not shown. */
  more: number;
}

/**
 * The newest three days, about six notes: a busy day is cut short so the days before it still show.
 * `extra` is what the user asked for on top, by day; notes in `keep` (open, or just archived)
 * always stay, so nothing moves away under the reader.
 */
export function pickDays(
  notes: readonly Note[],
  saved: HomeFeed["saved"],
  now: number,
  extra: ReadonlyMap<string, number>,
  keep: ReadonlySet<string>,
): DayGroup[] {
  const days = new Map<number, Note[]>();
  for (const note of notes) {
    const ago = Math.max(0, daysAgo(note.createdAt, now));
    const day = days.get(ago);
    if (day) day.push(note);
    else days.set(ago, [note]);
  }
  const totals = new Map<number, number>();
  for (const { createdAt } of saved) {
    const ago = Math.max(0, daysAgo(createdAt, now));
    totals.set(ago, (totals.get(ago) ?? 0) + 1);
  }
  const first = [...days].sort((a, b) => a[0] - b[0]);
  const picked = first.slice(0, PER_DAY.length);
  const room = picked.map(([, list], i) => Math.min(list.length, PER_DAY[i] ?? 0));
  // What a quiet day leaves goes to the newest day that has more.
  let left = SHOWN - room.reduce((a, b) => a + b, 0);
  picked.forEach(([, list], i) => {
    const add = Math.min(left, list.length - (room[i] ?? 0));
    room[i] = (room[i] ?? 0) + add;
    left -= add;
  });
  const groups = picked.map(([ago, list], i) => {
    const limit = (room[i] ?? 0) + (extra.get(dayKey(ago, now)) ?? 0);
    const shown = list.filter((note, n) => n < limit || keep.has(note.id));
    // Past the rows that were sent there is nothing left to show.
    const more = shown.length < list.length ? Math.max(totals.get(ago) ?? 0, list.length) : 0;
    return { ago, notes: shown, more: Math.max(0, more - shown.length) };
  });
  for (const [ago, list] of first.slice(PER_DAY.length)) {
    const kept = list.filter((note) => keep.has(note.id));
    if (kept.length) groups.push({ ago, notes: kept, more: 0 });
  }
  return groups;
}

/** A day's name that stays the same after midnight. */
export function dayKey(ago: number, now: number): string {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - ago).toDateString();
}

export interface Column {
  ago: number;
  total: number;
  parts: { projectId: string | null; count: number }[];
}

/** One column per day, oldest first; projects stack in one order everywhere, the busiest lowest. */
export function columns(saved: HomeFeed["saved"], now: number): Column[] {
  const totals = new Map<string | null, number>();
  const days = new Map<number, Map<string | null, number>>();
  for (const { projectId, createdAt } of saved) {
    const ago = Math.max(0, daysAgo(createdAt, now));
    if (ago >= CHART_DAYS) continue;
    totals.set(projectId, (totals.get(projectId) ?? 0) + 1);
    const day = days.get(ago) ?? new Map<string | null, number>();
    day.set(projectId, (day.get(projectId) ?? 0) + 1);
    days.set(ago, day);
  }
  const order = [...totals].sort((a, b) => b[1] - a[1]).map(([id]) => id);
  return Array.from({ length: CHART_DAYS }, (_, i) => {
    const ago = CHART_DAYS - 1 - i;
    const day = days.get(ago);
    const parts = order.flatMap((projectId) => {
      const count = day?.get(projectId) ?? 0;
      return count ? [{ projectId, count }] : [];
    });
    return { ago, parts, total: parts.reduce((sum, p) => sum + p.count, 0) };
  });
}

const WORDS = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
export const inWords = (n: number) => WORDS[n] || n.toLocaleString();

/** The newest note of today from each of the two projects worked in last. */
export function headlines(notes: readonly Note[], now: number): Note[] {
  const seen = new Set<string | null>();
  const out: Note[] = [];
  for (const note of notes) {
    if (daysAgo(note.createdAt, now) > 0 || seen.has(note.projectId)) continue;
    seen.add(note.projectId);
    out.push(note);
    if (out.length === 2) break;
  }
  return out;
}

export interface ActiveProject {
  project: ProjectSummary;
  last: string;
  /** The newest session a person started there, not the agents it started itself. */
  latest?: SessionRowView;
  clients: SessionRowView["client"][];
}

/** The three projects worked in last. A project nobody has worked in yet is left out. */
export function activeProjects(
  projects: readonly ProjectSummary[],
  sessions: readonly SessionRowView[],
  notes: readonly Note[],
): ActiveProject[] {
  const found = new Map<string, Omit<ActiveProject, "project">>();
  for (const { session } of families(sessions)) {
    if (!session.projectId) continue;
    const at = found.get(session.projectId);
    if (!at) {
      found.set(session.projectId, {
        last: session.startedAt,
        latest: session,
        clients: [session.client],
      });
      continue;
    }
    if (session.startedAt > at.last) {
      at.last = session.startedAt;
      at.latest = session;
    }
    if (!at.clients.includes(session.client)) at.clients.push(session.client);
  }
  for (const note of notes) {
    if (!note.projectId) continue;
    const at = found.get(note.projectId);
    if (!at) found.set(note.projectId, { last: note.createdAt, clients: [] });
    else if (note.createdAt > at.last) at.last = note.createdAt;
  }
  return projects
    .flatMap((project) => {
      const at = found.get(project.id);
      return at ? [{ project, ...at }] : [];
    })
    .sort((a, b) => b.last.localeCompare(a.last))
    .slice(0, 3);
}
