// What the project page's Overview works out from rows it already has: who saved each memory,
// how many were added per day or week, and the shares by agent and kind. No drawing here.
import type { MemoryListRow, SessionView } from "@kepler/backend/protocol";
import {
  AGENT_INFO,
  agentKey,
  CLAUDE_AGENT,
  CONNECT_CLIENTS,
  type ConnectClient,
  isConfigAgent,
} from "../data/agents";

/** The agents the page names. The summarizer counts as the agent whose session it summarized. */
export type Agent = ConnectClient | "you";

export const AGENTS: readonly Agent[] = [...CONNECT_CLIENTS, "you"];

/**
 * Bottom of the stack first. Claude Code and Claude Desktop are one band, Claude (kept under the
 * id "claude-code"). Configuration-only clients share the Other agents band.
 */
export const CHART_AGENTS = ["claude-code", "codex", "other", "you"] as const;
export type ChartAgent = (typeof CHART_AGENTS)[number];

/** The chart band an agent's memories are counted in. */
export function chartBand(agent: ConnectClient): ChartAgent {
  return isConfigAgent(agent) ? "other" : (agentKey(agent) as ChartAgent);
}

export const AGENT_NAME: Record<Agent | "other", string> = {
  ...(Object.fromEntries(
    Object.entries(AGENT_INFO).map(([client, info]) => [client, info.name]),
  ) as Record<ConnectClient, string>),
  "claude-code": CLAUDE_AGENT,
  "claude-desktop": CLAUDE_AGENT,
  you: "You",
  other: "Other agents",
};

export type Range = 7 | 30 | 90;

type Row = Pick<MemoryListRow, "source" | "sessionId" | "createdAt">;
type SessionRow = Pick<SessionView, "id" | "client">;

/**
 * Who saved a memory. A summary written by the summarizer belongs to its session's client.
 * Claude Desktop counts as Claude Code: they are one agent, Claude, to a person.
 */
export function agentOf(row: Row, clientOf: ReadonlyMap<string, SessionRow["client"]>): Agent {
  switch (row.source) {
    case "user":
      return "you";
    case "summarizer":
      return agentKey((row.sessionId ? clientOf.get(row.sessionId) : undefined) ?? "claude-code");
    default:
      return agentKey(row.source);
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
  codex: 0,
  other: 0,
  you: 0,
});

/**
 * Memories added per bucket over the last `range` days, oldest first. 7 and 30 days are daily;
 * 90 days is weekly (13 bars, the newest holding the last six days). The same rows
 * appear in the period total, the stack and the list opened by clicking a bar.
 */
export function addedSeries(
  rows: readonly Row[],
  clientOf: ReadonlyMap<string, SessionRow["client"]>,
  range: Range,
  now: Date,
): Bucket[] {
  const per = range === 90 ? 7 : 1;
  // Subtract calendar days, not hours. Crossing a clock change must not shift the first bucket.
  const first = new Date(now.getFullYear(), now.getMonth(), now.getDate() - range + 1);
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
    const bucket = buckets[Math.floor((range - 1 - back) / per)];
    if (!bucket) continue;
    bucket.counts[agent === "you" ? "you" : chartBand(agent)] += 1;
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
  /** Newest memory update or session activity. */
  last: string | null;
}

/** Memories and sessions per agent, busiest first; agents with nothing are left out. */
export function agentStats(
  rows: readonly (Row & Pick<MemoryListRow, "updatedAt">)[],
  sessions: readonly (Pick<SessionView, "id" | "client" | "startedAt"> &
    Partial<Pick<SessionView, "endedAt">>)[],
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
    const entry = of(agentKey(s.client));
    entry.sessions += 1;
    touch(entry, s.endedAt ?? s.startedAt);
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
