// What the Sessions sheet decides about its rows, apart from drawing them: which day a session
// belongs to, what to call its status, which ones a filter keeps, how long it ran.
import type { SessionView, SummaryState } from "@kepler/backend/protocol";

/** What a session's summary is doing, in the five ways the app speaks of it. */
export type SessionStatus =
  | "summarized"
  | "waiting_for_claude"
  | "queued"
  | "not_summarized"
  | "failed";

/**
 * The host works out each session's state from the job table (`summaryState`), so this only
 * folds its six values into five: a summary being written counts as queued ("Summarizing…").
 */
export function sessionStatus(session: Pick<SessionView, "summaryState">): SessionStatus {
  const state: SummaryState = session.summaryState;
  return state === "running" ? "queued" : state;
}

/** Said in a row for a session whose summary needs saying something about; a summarized one says nothing. */
export const STATUS_LABEL: Record<SessionStatus, string> = {
  summarized: "Summarized",
  queued: "Summarizing…",
  waiting_for_claude: "Waiting for Claude",
  not_summarized: "Not summarized yet",
  failed: "Summary failed",
};

export interface DayGroup<S> {
  /** The local date, "2026-12-02". */
  day: string;
  /** "Today", "Yesterday", or like "Wednesday 2 December". */
  label: string;
  sessions: S[];
}

const two = (n: number) => String(n).padStart(2, "0");

/** The local calendar date of a moment. Never an ISO slice: that is the UTC date. */
function localDay(date: Date): string {
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/**
 * The sessions grouped by the local day they started on, newest first. Today and yesterday are
 * counted in calendar days from `now` (not 24 hours back, which is wrong across midnight and
 * a clock change). A day in another year says the year.
 */
export function groupByDay<S extends Pick<SessionView, "startedAt">>(
  sessions: readonly S[],
  now: Date,
  locale?: string,
): DayGroup<S>[] {
  const today = localDay(now);
  const yesterday = localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
  const long = new Intl.DateTimeFormat(locale, {
    weekday: "long",
    day: "numeric",
    month: "long",
  });
  const longWithYear = new Intl.DateTimeFormat(locale, {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });

  const newestFirst = sessions
    .map((session, order) => ({ session, order, time: Date.parse(session.startedAt) }))
    .sort((a, b) => b.time - a.time || a.order - b.order);

  const groups = new Map<string, DayGroup<S>>();
  for (const { session, time } of newestFirst) {
    const date = new Date(time);
    const day = localDay(date);
    let group = groups.get(day);
    if (!group) {
      const label =
        day === today
          ? "Today"
          : day === yesterday
            ? "Yesterday"
            : (date.getFullYear() === now.getFullYear() ? long : longWithYear).format(date);
      group = { day, label, sessions: [] };
      groups.set(day, group);
    }
    group.sessions.push(session);
  }
  return [...groups.values()];
}

/** One line of the timeline: a day's heading or a session. Both are drawn at the same height. */
export type TimelineItem =
  | { type: "day"; day: string; label: string; count: number }
  | { type: "session"; session: SessionView };

/** The groups as one list, a heading before each day, so the timeline can be windowed. */
export function flatten(groups: readonly DayGroup<SessionView>[]): TimelineItem[] {
  return groups.flatMap((group) => [
    { type: "day" as const, day: group.day, label: group.label, count: group.sessions.length },
    ...group.sessions.map((session) => ({ type: "session" as const, session })),
  ]);
}

export interface SessionFilter {
  client?: SessionView["client"];
  /** A project id; null is "About me"; undefined is every project. */
  project?: string | null;
  /** true: only archived sessions; false: only active ones; undefined: both. */
  archived?: boolean;
}

export function filterSessions(
  sessions: readonly SessionView[],
  filter: SessionFilter,
): SessionView[] {
  return sessions.filter(
    (s) =>
      (filter.client === undefined || s.client === filter.client) &&
      (filter.project === undefined || s.projectId === filter.project) &&
      (filter.archived === undefined || s.archived === filter.archived),
  );
}

/** How long a session ran, "25 min" or "2 h 5 min"; null when it is still open or ran under a minute (a Desktop chat is saved in one moment). */
export function formatLength(startedAt: string, endedAt: string | null): string | null {
  if (!endedAt) return null;
  const minutes = Math.round((Date.parse(endedAt) - Date.parse(startedAt)) / 60_000);
  if (!(minutes >= 1)) return null;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest} min`;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}
