// What the project page's Overview works out from rows it already has: who saved each memory,
// how many were added per day or week, and the shares by agent and kind. No drawing here.
import type { MemoryListRow, SessionView } from "@kepler/backend/protocol";

/** The agents the page names. The summarizer counts as the agent whose session it summarized. */
export type Agent = "claude-code" | "claude-desktop" | "codex" | "you";

export const AGENTS: readonly Agent[] = ["claude-code", "claude-desktop", "codex", "you"];

/** The agents drawn in the chart, bottom of the stack first. "You" is too rare to stack. */
export const CHART_AGENTS = ["claude-code", "claude-desktop", "codex"] as const;
export type ChartAgent = (typeof CHART_AGENTS)[number];

export const AGENT_NAME: Record<Agent, string> = {
  "claude-code": "Claude Code",
  "claude-desktop": "Claude Desktop",
  codex: "Codex",
  you: "You",
};

export type Range = 7 | 30 | 90;

type Row = Pick<MemoryListRow, "source" | "sessionId" | "createdAt">;
type SessionRow = Pick<SessionView, "id" | "client">;

/** Who saved a memory. A summary written by the summarizer belongs to its session's client. */
export function agentOf(row: Row, clientOf: ReadonlyMap<string, SessionRow["client"]>): Agent {
  switch (row.source) {
    case "claude-code":
    case "claude-desktop":
    case "codex":
      return row.source;
    case "user":
      return "you";
    case "summarizer":
      return (row.sessionId ? clientOf.get(row.sessionId) : undefined) ?? "claude-code";
  }
}

export function clientsById(sessions: readonly SessionRow[]): Map<string, SessionRow["client"]> {
  return new Map(sessions.map((s) => [s.id, s.client]));
}

const DAY = 86_400_000;

/** Local midnight of a moment. Never a UTC slice: a memory saved at 00:30 belongs to its own day. */
export function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/** Whole local days from `day` back to `now`'s day: 0 for today. */
function daysBack(at: Date, now: Date): number {
  return Math.round((startOfDay(now).getTime() - startOfDay(at).getTime()) / DAY);
}

export interface Bucket {
  /** The first local day the bucket covers. */
  from: Date;
  /** How many days it covers: 1, or 7 for a week (the newest week may be shorter). */
  days: number;
  counts: Record<ChartAgent, number>;
  total: number;
}

const empty = (): Record<ChartAgent, number> => ({
  "claude-code": 0,
  "claude-desktop": 0,
  codex: 0,
});

/**
 * Memories added per bucket over the last `range` days, oldest first. 7 and 30 days are daily;
 * 90 days is weekly (13 bars, the newest holding the last six days). Memories by You are left out
 * of the stack but still counted in `sumRange`.
 */
export function addedSeries(
  rows: readonly Row[],
  clientOf: ReadonlyMap<string, SessionRow["client"]>,
  range: Range,
  now: Date,
): Bucket[] {
  const per = range === 90 ? 7 : 1;
  const first = new Date(startOfDay(now).getTime() - (range - 1) * DAY);
  const buckets: Bucket[] = [];
  for (let start = 0; start < range; start += per) {
    buckets.push({
      from: new Date(first.getFullYear(), first.getMonth(), first.getDate() + start),
      days: Math.min(per, range - start),
      counts: empty(),
      total: 0,
    });
  }
  for (const row of rows) {
    const back = daysBack(new Date(row.createdAt), now);
    if (back < 0 || back >= range) continue;
    const agent = agentOf(row, clientOf);
    if (agent === "you") continue;
    const bucket = buckets[Math.floor((range - 1 - back) / per)];
    if (!bucket) continue;
    bucket.counts[agent] += 1;
    bucket.total += 1;
  }
  return buckets;
}

/** A run of whole local days, as one chart bar covers. */
export interface DaySpan {
  from: Date;
  days: number;
}

/** Whether a memory was added inside `span`. */
export function inSpan(createdAt: string, span: DaySpan): boolean {
  const at = new Date(createdAt).getTime();
  const { from } = span;
  const end = new Date(from.getFullYear(), from.getMonth(), from.getDate() + span.days);
  return at >= from.getTime() && at < end.getTime();
}

const spanDay = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });

/** "Dec 6", or "Dec 6 to Dec 11" for a week. */
export function spanLabel(span: DaySpan): string {
  if (span.days <= 1) return spanDay.format(span.from);
  const { from } = span;
  const last = new Date(from.getFullYear(), from.getMonth(), from.getDate() + span.days - 1);
  return `${spanDay.format(from)} to ${spanDay.format(last)}`;
}

/** Memories created in the `range` days ending today (`offset` ranges back: 1 is the period before). */
export function sumRange(rows: readonly Row[], range: Range, now: Date, offset = 0): number {
  let total = 0;
  for (const row of rows) {
    const back = daysBack(new Date(row.createdAt), now) - offset * range;
    if (back >= 0 && back < range) total += 1;
  }
  return total;
}

/** A chart top that keeps gridlines on whole numbers: at least 4, then the next multiple of 4. */
export function chartTop(max: number): number {
  return max <= 4 ? 4 : Math.ceil(max / 4) * 4;
}

export interface AgentStats {
  agent: Agent;
  memories: number;
  sessions: number;
  /** The newest memory or session start, as an ISO time, or null. */
  last: string | null;
}

/** Memories and sessions per agent, busiest first; agents with nothing are left out. */
export function agentStats(
  rows: readonly (Row & Pick<MemoryListRow, "updatedAt">)[],
  sessions: readonly Pick<SessionView, "id" | "client" | "startedAt">[],
): AgentStats[] {
  const clientOf = clientsById(sessions);
  const found = new Map<Agent, AgentStats>();
  const of = (agent: Agent) => {
    let entry = found.get(agent);
    if (!entry) {
      entry = { agent, memories: 0, sessions: 0, last: null };
      found.set(agent, entry);
    }
    return entry;
  };
  const touch = (entry: AgentStats, at: string) => {
    if (entry.last === null || at > entry.last) entry.last = at;
  };
  for (const row of rows) {
    const entry = of(agentOf(row, clientOf));
    entry.memories += 1;
    touch(entry, row.updatedAt);
  }
  for (const s of sessions) {
    const entry = of(s.client);
    entry.sessions += 1;
    touch(entry, s.startedAt);
  }
  return AGENTS.flatMap((a) => found.get(a) ?? []).sort((a, b) => b.memories - a.memories);
}

/** How many memories of each kind, largest first; kinds with none are left out. */
export function kindCounts<K extends string>(
  rows: readonly { kind: K }[],
): { kind: K; count: number }[] {
  const counts = new Map<K, number>();
  for (const row of rows) counts.set(row.kind, (counts.get(row.kind) ?? 0) + 1);
  return [...counts].map(([kind, count]) => ({ kind, count })).sort((a, b) => b.count - a.count);
}
