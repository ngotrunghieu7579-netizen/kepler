import type {
  Memory,
  MemoryListRow,
  ProjectOverview,
  SessionRowView,
} from "@kepler/backend/protocol";
import { useMemo, useState } from "react";
import { ChevronIcon } from "../../components/icons";
import { KIND } from "../../panel/labels";
import { useAppState } from "../../state/app-state";
import {
  AGENT_NAME,
  addedSeries,
  agentOf,
  agentStats,
  CHART_AGENTS,
  chartTop,
  clientsById,
  type DaySpan,
  kindCounts,
  type Range,
  spanLabel,
  sumRange,
} from "../project-stats";
import { memoriesLabel, memoriesNoun, sinceLabel } from "../projects-model";
import { sessionStatus } from "../timeline";
import { AGENT_COLOR, AgentMark } from "./AgentMark";
import styles from "./tabs.module.css";

/** The plural each kind takes in a list of counts. */
export const KINDS_PLURAL: Record<Memory["kind"], string> = {
  session_summary: "Session summaries",
  decision: "Decisions",
  fact: "Facts",
  note: "Notes",
  preference: "Preferences",
  event: "Events",
};

const RANGES: readonly Range[] = [7, 30, 90];
const RECENT = 5;
/** Documents listed; Open documents has them all. */
const RECENT_DOCS = 5;
const PLOT = 240;

const dayShort = new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" });
const weekday = new Intl.DateTimeFormat(undefined, { weekday: "short" });

/**
 * A project at a glance: its totals, the memories added over time split by agent, which agents
 * work in it, what kinds of memory it holds, and what changed last.
 */
export function OverviewTab({
  memories,
  sessions,
  documents,
  onOpenDoc,
  onPickKind,
  onPickSpan,
}: {
  memories: MemoryListRow[];
  sessions: SessionRowView[];
  /** The project's documents; none given (About me) leaves documents out of the page. */
  documents?: ProjectOverview["documents"];
  /** Opens the Documents view at a document, or with none picked. */
  onOpenDoc?(path: string | null): void;
  onPickKind(kind: Memory["kind"]): void;
  /** A bar of the chart was clicked: show the memories added in its day or week. */
  onPickSpan(span: DaySpan): void;
}) {
  const [, dispatch] = useAppState();
  const now = useMemo(() => new Date(), []);
  const clientOf = useMemo(() => clientsById(sessions), [sessions]);
  const agents = useMemo(() => agentStats(memories, sessions), [memories, sessions]);
  const kinds = useMemo(() => kindCounts(memories), [memories]);
  const recent = useMemo(
    () => [...memories].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, RECENT),
    [memories],
  );

  const recentDocs = useMemo(
    () =>
      [...(documents ?? [])]
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, RECENT_DOCS),
    [documents],
  );
  const folders = useMemo(
    () => new Set((documents ?? []).map((d) => d.path.split("/").slice(0, -1).join("/"))).size,
    [documents],
  );
  const pinned = memories.filter((m) => m.pinned).length;
  const thisWeek = sumRange(memories, 7, now);
  const waiting = sessions.filter((s) => sessionStatus(s) !== "summarized").length;
  const latest = agents.reduce<(typeof agents)[number] | null>(
    (best, a) => (a.last && (!best?.last || a.last > best.last) ? a : best),
    null,
  );

  return (
    <div className={styles.overview}>
      <dl className={styles.totals}>
        <Total
          label="Memories"
          value={memories.length}
          note={`${thisWeek} this week, ${pinned} pinned`}
        />
        <Total
          label="Last active"
          value={latest?.last ? capital(sinceLabel(latest.last)) : "Not yet"}
          note={latest ? AGENT_NAME[latest.agent] : "Nothing saved yet"}
        />
        <Total
          label="Sessions"
          value={sessions.length}
          note={waiting === 0 ? "All summarized" : `${waiting} waiting for a summary`}
        />
        {documents && (
          <Total
            label="Documents"
            value={documents.length}
            note={
              folders === 0
                ? "Open documents to add one"
                : `In ${folders} ${folders === 1 ? "folder" : "folders"}`
            }
          />
        )}
      </dl>

      <AddedChart memories={memories} clientOf={clientOf} now={now} onPick={onPickSpan} />

      <div className={styles.pair}>
        <section className={styles.block} aria-labelledby="agents-h">
          <h3 id="agents-h" className={styles.blockTitle}>
            Agents in this project
          </h3>
          {agents.length === 0 ? (
            <p className={styles.help}>No agent has worked here yet.</p>
          ) : (
            <table className={styles.agents}>
              <thead>
                <tr>
                  <th scope="col">Agent</th>
                  <th scope="col" className={styles.num}>
                    Sessions
                  </th>
                  <th scope="col" className={styles.num}>
                    Memories
                  </th>
                  <th scope="col">Last active</th>
                </tr>
              </thead>
              <tbody>
                {agents.map((a) => (
                  <tr key={a.agent}>
                    <th scope="row">
                      <span className={styles.agentName}>
                        <AgentMark agent={a.agent} tile />
                        {AGENT_NAME[a.agent]}
                      </span>
                    </th>
                    <td className={styles.num}>{a.agent === "you" ? "–" : a.sessions}</td>
                    <td className={styles.num}>
                      <span className={styles.share}>
                        <span className={styles.track} aria-hidden="true">
                          <span
                            className={styles.fill}
                            style={{
                              width: `${memories.length ? (a.memories / memories.length) * 100 : 0}%`,
                              background: AGENT_COLOR[a.agent],
                            }}
                          />
                        </span>
                        {a.memories}
                      </span>
                    </td>
                    <td className={styles.when}>{a.last ? capital(sinceLabel(a.last)) : "–"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <section className={styles.block} aria-labelledby="kinds-h">
          <h3 id="kinds-h" className={styles.blockTitle}>
            What it remembers
          </h3>
          <ul className={styles.kinds}>
            {kinds.map((k, i) => (
              <li key={k.kind}>
                <button
                  type="button"
                  className={styles.kind}
                  aria-label={`${KINDS_PLURAL[k.kind]}, ${k.count}. Show them`}
                  onClick={() => onPickKind(k.kind)}
                >
                  <span className={styles.kindLine}>
                    <span className={styles.kindName}>{KINDS_PLURAL[k.kind]}</span>
                    <span className={styles.count}>{k.count}</span>
                    <span className={styles.pct}>
                      {Math.round((k.count / memories.length) * 100)}%
                    </span>
                    <span className={styles.chev} aria-hidden="true">
                      <ChevronIcon />
                    </span>
                  </span>
                  <span className={styles.track} aria-hidden="true">
                    <span
                      className={`${styles.fill} ${styles.grow}`}
                      style={{
                        width: `${(k.count / (kinds[0]?.count ?? 1)) * 100}%`,
                        animationDelay: `${i * 45}ms`,
                      }}
                      data-top={i === 0 ? "" : undefined}
                    />
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {kinds.length > 0 && <p className={styles.help}>Pick a kind to see those memories.</p>}
        </section>
      </div>

      <div className={styles.pair}>
        <section className={styles.block} aria-labelledby="recent-h">
          <h3 id="recent-h" className={styles.blockTitle}>
            Recent activity
          </h3>
          {recent.length === 0 ? (
            <p className={styles.help}>Nothing yet. Claude saves memories here as you work.</p>
          ) : (
            <ul className={styles.recent}>
              {recent.map((m) => (
                <li key={m.id}>
                  <button
                    type="button"
                    className={styles.recentRow}
                    onClick={() => dispatch({ type: "selectMemory", id: m.id })}
                  >
                    <span className={styles.recentKind}>{KIND[m.kind]}</span>
                    <span className={styles.recentTitle}>{m.title}</span>
                    <span className={styles.recentWho}>
                      {AGENT_NAME[agentOf(m, clientOf)]}, {sinceLabel(m.updatedAt)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        {documents && (
          <section className={styles.block} aria-labelledby="docs-h">
            <h3 id="docs-h" className={styles.blockTitle}>
              Documents
            </h3>
            {documents.length === 0 ? (
              <p className={styles.help}>
                No documents yet. Plans, specs and notes for this project are Markdown files that
                you and Claude both read and write.
              </p>
            ) : (
              <ul className={styles.recent}>
                {recentDocs.map((d) => (
                  <li key={d.path}>
                    <button
                      type="button"
                      className={styles.docRow}
                      onClick={() => onOpenDoc?.(d.path)}
                    >
                      <span className={styles.recentTitle}>{d.title}</span>
                      <span className={styles.recentWho}>{sinceLabel(d.updatedAt)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div>
              <button type="button" className={styles.quiet} onClick={() => onOpenDoc?.(null)}>
                {documents.length > RECENT_DOCS
                  ? `All ${documents.length} documents`
                  : "Open documents"}
              </button>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

function Total({ label, value, note }: { label: string; value: number | string; note: string }) {
  return (
    <div className={styles.total}>
      <dt className={styles.totalLabel}>{label}</dt>
      <dd className={styles.totalValue}>{value}</dd>
      <dd className={styles.totalNote}>{note}</dd>
    </div>
  );
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

// ---- The memories-added chart ----

function AddedChart({
  memories,
  clientOf,
  now,
  onPick,
}: {
  memories: MemoryListRow[];
  clientOf: ReadonlyMap<string, SessionRowView["client"]>;
  now: Date;
  onPick(span: DaySpan): void;
}) {
  const [range, setRange] = useState<Range>(90);
  const [hover, setHover] = useState<number | null>(null);
  const series = useMemo(
    () => addedSeries(memories, clientOf, range, now),
    [memories, clientOf, range, now],
  );
  const weekly = range === 90;
  const top = chartTop(Math.max(0, ...series.map((b) => b.total)));
  const total = sumRange(memories, range, now);
  const before = sumRange(memories, range, now, 1);
  const average = series.length ? series.reduce((n, b) => n + b.total, 0) / series.length : 0;
  const shown = hover === null ? null : series[hover];

  const tick = (i: number): string => {
    const b = series[i];
    if (!b) return "";
    if (range === 7) return weekday.format(b.from);
    if (weekly) return i % 3 === 0 ? dayShort.format(b.from) : "";
    return b.from.getDay() === 1 ? dayShort.format(b.from) : "";
  };

  return (
    <section className={styles.chartBlock} aria-labelledby="added-h">
      <div className={styles.chartHead}>
        <div className={styles.chartWords}>
          <h3 id="added-h" className={styles.blockTitle}>
            Memories added
          </h3>
          <p className={styles.big} aria-live="polite">
            <span className={styles.bigNumber}>{shown ? shown.total : total}</span>
            <span className={styles.bigLabel}>
              {shown
                ? `${memoriesNoun(shown.total)} ${weekly ? "in the week from" : "on"} ${dayShort.format(shown.from)}`
                : `in the last ${range} days`}
            </span>
          </p>
          <p className={styles.split}>
            {shown
              ? shown.total === 0
                ? "Nothing saved."
                : CHART_AGENTS.map((a) => `${AGENT_NAME[a]} ${shown.counts[a]}`).join(", ")
              : weekly
                ? "Point at a week for its count, click it for its memories."
                : `${total >= before ? "Up from" : "Down from"} ${before} in the ${range} days before.`}
          </p>
        </div>
        <fieldset className={styles.segmented}>
          <legend className={styles.srOnly}>Period</legend>
          <span
            className={styles.pill}
            aria-hidden="true"
            style={{ transform: `translateX(${RANGES.indexOf(range) * (88 + 4)}px)` }}
          />
          {RANGES.map((r) => (
            <button
              key={r}
              type="button"
              aria-pressed={range === r}
              className={styles.segment}
              onClick={() => {
                setRange(r);
                setHover(null);
              }}
            >
              {r} days
            </button>
          ))}
        </fieldset>
      </div>

      <div className={styles.plotRow}>
        <div className={styles.yAxis} aria-hidden="true">
          <span>{top}</span>
          <span>{top / 2}</span>
          <span>0</span>
        </div>
        <fieldset className={styles.plot} data-range={range} onMouseLeave={() => setHover(null)}>
          <legend className={styles.srOnly}>
            {`Bar chart: ${total} memories added in the last ${range} days, ${weekly ? "by week" : "by day"}`}
          </legend>
          {series.map((b, i) => (
            // A bar is a button: pointing or focusing shows its count, a click opens its memories.
            // An empty bar has nothing to open, so it says so and does nothing.
            <button
              // biome-ignore lint/suspicious/noArrayIndexKey: bars are positions in time, not items
              key={i}
              type="button"
              className={styles.bar}
              data-on={hover === i ? "" : undefined}
              aria-disabled={b.total === 0 ? "true" : undefined}
              aria-label={`${weekly ? "Week of " : ""}${spanLabel(b)}: ${memoriesLabel(b.total)}${b.total > 0 ? ". Show them" : ""}`}
              onMouseEnter={() => setHover(i)}
              onFocus={() => setHover(i)}
              onBlur={() => setHover(null)}
              onClick={() => {
                if (b.total > 0) onPick({ from: b.from, days: b.days });
              }}
            >
              <div className={styles.stack}>
                {b.total === 0 ? (
                  <span className={styles.zero} />
                ) : (
                  CHART_AGENTS.map((a) => (
                    <span
                      key={a}
                      className={styles.seg}
                      style={{
                        height: `${(b.counts[a] / top) * PLOT}px`,
                        background: AGENT_COLOR[a],
                      }}
                    />
                  ))
                )}
              </div>
            </button>
          ))}
          <span
            className={styles.average}
            aria-hidden="true"
            style={{ bottom: `${(average / top) * PLOT}px` }}
          />
        </fieldset>
      </div>
      <div className={styles.ticks} data-range={range} aria-hidden="true">
        {series.map((_, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: one tick per bar position
          <span key={i}>{tick(i)}</span>
        ))}
      </div>
      <div className={styles.chartFoot}>
        <span className={styles.footNote}>
          {weekly
            ? "Each bar is a week"
            : range === 7
              ? "Each bar is a day"
              : "Each bar is a day, labels on Mondays"}
          <span className={styles.avgKey}>
            <i aria-hidden="true" />
            Average, {average.toFixed(1)} a {weekly ? "week" : "day"}
          </span>
        </span>
        <span className={styles.legend}>
          {CHART_AGENTS.map((a) => (
            <span key={a} className={styles.legendItem}>
              <i aria-hidden="true" style={{ background: AGENT_COLOR[a] }} />
              {AGENT_NAME[a]}
            </span>
          ))}
        </span>
      </div>
    </section>
  );
}
