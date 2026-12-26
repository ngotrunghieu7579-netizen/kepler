import type {
  Memory,
  MemoryListRow,
  ProjectOverview,
  SessionRowView,
} from "@kepler/backend/protocol";
import { type ReactNode, useMemo, useState } from "react";
import {
  ClockIcon,
  DecisionIcon,
  DocIcon,
  EventIcon,
  FactIcon,
  MemoryIcon,
  NoteIcon,
  PinIcon,
  PreferenceIcon,
  SessionsIcon,
  SummariesIcon,
} from "../../components/icons";
import { contextMenu } from "../../components/native";
import { useMemoryMenu } from "../../data/memory-menu";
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
import { memoriesLabel, sinceLabel } from "../projects-model";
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
const kindIcon: Record<Memory["kind"], ReactNode> = {
  fact: <FactIcon />,
  preference: <PreferenceIcon />,
  decision: <DecisionIcon />,
  note: <NoteIcon />,
  event: <EventIcon />,
  session_summary: <SummariesIcon />,
};

// Strongest tone first, matching the largest segment to the first legend row.
const tones = [
  "--text",
  "--text-secondary",
  "--tertiary",
  "--muted",
  "--agent-codex",
  "--line-strong",
];

const percent = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 });
const shareLabel = (count: number, total: number) =>
  count / total < 0.001 ? "<0.1%" : percent.format(count / total);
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
  onSessions,
  onPickKind,
  onPickSpan,
}: {
  memories: MemoryListRow[];
  sessions: SessionRowView[];
  /** The project's documents; none given (About me) leaves documents out of the page. */
  documents?: ProjectOverview["documents"];
  /** Opens the Documents view at a document, or with none picked. */
  onOpenDoc?(path: string | null): void;
  onSessions(): void;
  onPickKind(kind: Memory["kind"] | null): void;
  /** A bar of the chart was clicked: show the memories added in its day or week. */
  onPickSpan(span: DaySpan): void;
}) {
  const [, dispatch] = useAppState();
  const memoryMenu = useMemoryMenu();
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
  const pinned = memories.filter((m) => m.pinned).length;
  const summarized = sessions.filter((s) => sessionStatus(s) === "summarized").length;
  const lastDoc = recentDocs[0];
  const latest = agents.reduce<(typeof agents)[number] | null>(
    (best, a) => (a.last && (!best?.last || a.last > best.last) ? a : best),
    null,
  );

  const docIsLatest = lastDoc && (!latest?.last || lastDoc.updatedAt > latest.last);
  const lastActive = docIsLatest ? lastDoc.updatedAt : latest?.last;
  return (
    <div className={styles.overview}>
      <dl className={styles.facts} data-personal={!documents || undefined}>
        <Fact
          icon={<MemoryIcon />}
          label="Memories"
          value={memories.length}
          hint={`${pinned} pinned`}
          onOpen={() => onPickKind(null)}
        />
        <Fact
          icon={<SessionsIcon />}
          label="Sessions"
          value={sessions.length}
          hint={`${summarized} summarized`}
          onOpen={onSessions}
        />
        {documents && (
          <Fact
            icon={<DocIcon />}
            label="Documents"
            value={documents.length}
            hint={lastDoc ? `Edited ${sinceLabel(lastDoc.updatedAt)}` : "No files yet"}
            onOpen={() => onOpenDoc?.(null)}
          />
        )}
        <Fact
          icon={<ClockIcon />}
          label="Last active"
          value={lastActive ? capital(sinceLabel(lastActive)) : "Not yet"}
          hint={docIsLatest ? "Document edit" : latest ? AGENT_NAME[latest.agent] : undefined}
        />
      </dl>
      <div className={styles.charts}>
        <AddedChart memories={memories} clientOf={clientOf} now={now} onPick={onPickSpan} />
        <MemoryMix kinds={kinds} total={memories.length} onPick={onPickKind} />
      </div>
      <div className={styles.columns}>
        <div className={styles.column}>
          <section className={styles.block} aria-labelledby="agents-h">
            <h3 id="agents-h" className={styles.blockTitle}>
              Agents in this project
            </h3>
            {agents.length === 0 ? (
              <p className={styles.help}>No activity yet.</p>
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
                          <AgentMark agent={a.agent} size={16} />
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

          {documents && (
            <section className={styles.block} aria-labelledby="docs-h">
              <h3 id="docs-h" className={styles.blockTitle}>
                Documents
              </h3>
              {documents.length === 0 ? (
                <p className={styles.help}>No documents yet.</p>
              ) : (
                <ul className={styles.recent}>
                  {recentDocs.map((d) => (
                    <li key={d.path}>
                      <button
                        type="button"
                        className={styles.docRow}
                        onClick={() => onOpenDoc?.(d.path)}
                      >
                        <DocIcon />
                        <span className={styles.recentTitle}>{d.title}</span>
                        <span className={styles.recentWho}>{sinceLabel(d.updatedAt)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {documents.length > RECENT_DOCS && (
                <div>
                  <button type="button" className={styles.quiet} onClick={() => onOpenDoc?.(null)}>
                    All {documents.length} documents
                  </button>
                </div>
              )}
            </section>
          )}
        </div>
        <section className={styles.block} aria-labelledby="recent-h">
          <h3 id="recent-h" className={styles.blockTitle}>
            Recently changed
          </h3>
          {recent.length === 0 ? (
            <p className={styles.help}>No memories yet.</p>
          ) : (
            <ul className={styles.recent}>
              {recent.map((m) => (
                <li key={m.id}>
                  <button
                    type="button"
                    className={styles.recentRow}
                    onClick={() => dispatch({ type: "selectMemory", id: m.id })}
                    {...contextMenu(() => memoryMenu(m))}
                  >
                    <span className={styles.recentKind} title={KIND[m.kind]}>
                      {kindIcon[m.kind]}
                    </span>
                    <span className={styles.recentWords}>
                      <span className={styles.recentTitle}>{m.title}</span>
                      <span className={styles.recentWho}>
                        {KIND[m.kind]} by{" "}
                        {m.source === "user" ? "you" : AGENT_NAME[agentOf(m, clientOf)]}
                      </span>
                    </span>
                    {m.pinned && <PinIcon />}
                    <time dateTime={m.updatedAt} className={styles.recentWho}>
                      {sinceLabel(m.updatedAt)}
                    </time>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

function Fact({
  label,
  value,
  hint,
  icon,
  onOpen,
}: {
  label: string;
  value: number | string;
  hint?: string;
  icon: ReactNode;
  onOpen?: () => void;
}) {
  const text = value.toLocaleString();
  return (
    <div className={styles.fact}>
      <dt>
        {icon}
        {label}
      </dt>
      <dd className={styles.factValue}>
        {onOpen ? (
          <button
            type="button"
            aria-label={`View all ${label.toLowerCase()} (${text})`}
            onClick={onOpen}
          >
            {text}
          </button>
        ) : (
          text
        )}
      </dd>
      {hint && <dd className={styles.hint}>{hint}</dd>}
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
  const total = series.reduce((sum, b) => sum + b.total, 0);
  const previous = useMemo(() => sumRange(memories, range, now, 1), [memories, range, now]);
  const delta = total - previous;
  const average = total / (weekly ? range / 7 : range);
  const bands = CHART_AGENTS.map((agent) => ({
    agent,
    count: series.reduce((n, b) => n + b.counts[agent], 0),
  })).filter((b) => b.count);
  const shown = hover === null ? null : series[hover];

  return (
    <section className={styles.chartBlock} aria-labelledby="added-h">
      <div className={styles.chartHead}>
        <h3 id="added-h" className={styles.blockTitle}>
          Memories added
        </h3>
        <fieldset className={styles.segmented}>
          <legend className={styles.srOnly}>Period</legend>
          {RANGES.map((r) => (
            <button
              type="button"
              key={r}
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
      <div className={styles.readout} aria-live="polite">
        <strong>{total.toLocaleString()}</strong>
        <span>
          {delta === 0 ? (
            "Same as"
          ) : (
            <>
              <span>
                {delta > 0 ? "Up" : "Down"} from {previous.toLocaleString()}
              </span>{" "}
              in
            </>
          )}{" "}
          the previous {range} days
        </span>
      </div>
      <div className={styles.chartArea}>
        <div className={styles.yAxis} aria-hidden="true">
          {[4, 3, 2, 1, 0].map((n) => (
            <span key={n}>{((top * n) / 4).toLocaleString()}</span>
          ))}
        </div>
        <div className={styles.graph}>
          <fieldset className={styles.plot} onMouseLeave={() => setHover(null)}>
            <legend className={styles.srOnly}>
              {`Bar chart: ${memoriesLabel(total)} added in the last ${range} days, ${weekly ? "by week" : "by day"}`}
            </legend>
            {[0, 25, 50, 75, 100].map((pos) => (
              <span
                key={pos}
                className={styles.guide}
                data-base={pos === 100 || undefined}
                style={{ top: `${pos}%` }}
                aria-hidden="true"
              />
            ))}
            {series.map((b, i) => {
              const parts = bands.filter(({ agent }) => b.counts[agent]);
              return (
                <button
                  type="button"
                  key={b.from.getTime()}
                  className={styles.bar}
                  data-on={hover === i || undefined}
                  aria-disabled={!b.total || undefined}
                  tabIndex={b.total ? 0 : -1}
                  aria-label={`${weekly ? "Week of " : ""}${spanLabel(b)}: ${memoriesLabel(b.total)}${b.total ? ". Show them" : ""}`}
                  aria-description={parts
                    .map(({ agent }) => `${AGENT_NAME[agent]} ${b.counts[agent]}`)
                    .join(", ")}
                  onMouseEnter={() => setHover(i)}
                  onFocus={() => setHover(i)}
                  onBlur={() => setHover(null)}
                  onClick={() => {
                    if (b.total) onPick({ from: b.from, days: b.days });
                  }}
                >
                  <span className={styles.stack} style={{ height: `${(100 * b.total) / top}%` }}>
                    {parts.map(({ agent }) => (
                      <span
                        key={agent}
                        className={styles.seg}
                        style={{ flexGrow: b.counts[agent], color: AGENT_COLOR[agent] }}
                      />
                    ))}
                  </span>
                </button>
              );
            })}
            {!total && <span className={styles.noData}>No memories added in this period</span>}
            {shown && shown.total > 0 && hover !== null && (
              <span
                className={styles.tooltip}
                aria-hidden="true"
                style={{ left: `${(100 * (hover + 0.5)) / series.length}%` }}
                data-side={hover < series.length / 2 ? "right" : "left"}
              >
                <strong>{spanLabel(shown)}</strong>
                {bands
                  .filter(({ agent }) => shown.counts[agent])
                  .map(({ agent }) => (
                    <span key={agent}>
                      {AGENT_NAME[agent]} <b>{shown.counts[agent]}</b>
                    </span>
                  ))}
                <span>
                  Total <b>{shown.total}</b>
                </span>
              </span>
            )}
          </fieldset>
          <div className={styles.ticks} aria-hidden="true">
            {series.map((b, i) => {
              const show =
                range === 7 || i === 0 || (i % (weekly ? 3 : 7) === 0 && i < series.length - 3);
              return (
                <span key={b.from.getTime()}>
                  {i === series.length - 1
                    ? "Today"
                    : show
                      ? range === 7
                        ? weekday.format(b.from)
                        : dayShort.format(b.from)
                      : ""}
                </span>
              );
            })}
          </div>
        </div>
      </div>
      <div className={styles.chartFoot}>
        {bands.map(({ agent, count }) => (
          <span key={agent}>
            <i style={{ background: AGENT_COLOR[agent] }} />
            {AGENT_NAME[agent]} <b>{count.toLocaleString()}</b>
          </span>
        ))}
        {total > 0 && (
          <span className={styles.avg}>
            Avg. {average.toFixed(1)} per {weekly ? "week" : "day"}
          </span>
        )}
      </div>
    </section>
  );
}

/** Each slice belongs to its legend button so pointer, touch and keyboard share one target. */
function MemoryMix({
  kinds,
  total,
  onPick,
}: {
  kinds: ReturnType<typeof kindCounts<Memory["kind"]>>;
  total: number;
  onPick: (kind: Memory["kind"]) => void;
}) {
  const [active, setActive] = useState<Memory["kind"] | null>(null);
  const selected = kinds.find((k) => k.kind === active);
  return (
    <section className={styles.mix} aria-labelledby="kinds-h">
      <h3 id="kinds-h" className={styles.blockTitle}>
        Memory types
      </h3>
      {total === 0 ? (
        <p className={styles.help}>Types appear when you save a memory.</p>
      ) : (
        <div className={styles.distribution}>
          <div className={styles.centre} aria-hidden="true">
            <strong>{(selected?.count ?? total).toLocaleString()}</strong>
            <span>
              {selected ? shareLabel(selected.count, total) : total === 1 ? "memory" : "memories"}
            </span>
          </div>
          <ul className={styles.kinds}>
            {kinds.map(({ kind, count }, i) => {
              const start = (kinds.slice(0, i).reduce((sum, k) => sum + k.count, 0) * 100) / total;
              const fraction = (100 * count) / total;
              const gap = kinds.length === 1 ? 0 : Math.min(0.65, fraction * 0.2);
              const tone = `var(${tones[i] ?? "--tertiary"})`;
              const percentText = shareLabel(count, total);
              return (
                <li key={kind}>
                  <button
                    type="button"
                    className={styles.kind}
                    data-on={selected?.kind === kind || undefined}
                    aria-label={`${KINDS_PLURAL[kind]}, ${count}. Show them`}
                    aria-description={`${percentText} of memories`}
                    onMouseEnter={() => setActive(kind)}
                    onMouseLeave={() => setActive(null)}
                    onFocus={() => setActive(kind)}
                    onBlur={() => setActive(null)}
                    onClick={() => onPick(kind)}
                  >
                    <svg
                      viewBox="0 0 112 112"
                      className={styles.arc}
                      aria-hidden="true"
                      focusable="false"
                    >
                      <circle
                        cx="56"
                        cy="56"
                        r="46"
                        pathLength="100"
                        fill="none"
                        style={{ color: tone }}
                        stroke="currentColor"
                        strokeDasharray={`${fraction - gap} 100`}
                        strokeDashoffset={-start - gap / 2}
                        transform="rotate(-90 56 56)"
                      />
                    </svg>
                    <i style={{ background: tone }} aria-hidden="true" />
                    <span className={styles.kindName}>{KINDS_PLURAL[kind]}</span>
                    <span className={styles.count}>{count.toLocaleString()}</span>
                    <span className={styles.pct}>{percentText}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}
