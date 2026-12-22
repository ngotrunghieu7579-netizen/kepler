import type { ProjectSummary } from "@kepler/backend/protocol";
import { useEffect, useMemo, useState } from "react";
import { ProjectIcon, projectIconColor } from "../../components/ProjectIcon";
import { agentKey } from "../../data/agents";
import { useHomeFeed, useProjects, useSessions } from "../../data/queries";
import { useAppState } from "../../state/app-state";
import { useHandoff, useHandoffs } from "../handoffs/api";
import { Continuation } from "../handoffs/Continuation";
import { AgentMark } from "../project/AgentMark";
import { type Agent, clientsById } from "../project-stats";
import styles from "./HomePage.module.css";
import {
  type ActiveProject,
  activeProjects,
  CHART_DAYS,
  type Column,
  chartStart,
  columns,
  dayLabel,
  daysAgo,
  greeting,
  headlines,
  inWords,
  type Note,
} from "./home-data";
import { Learned } from "./Learned";
import { Question } from "./Question";

const plural = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString()} ${n === 1 ? one : many}`;

/**
 * Home (2026-12-22): what your agents learned, what to continue, one question when two notes
 * disagree, and where each project stands. Everything on it comes from the store: the lines about a
 * project are the summary of its last session, never a new AI call.
 */
export function HomePage() {
  const [state] = useAppState();
  const now = useMinuteClock();
  const feed = useHomeFeed(chartStart(now)).data;
  const projectRows = useProjects().data;
  const sessionRows = useSessions({}).data;
  const projects = useMemo(
    () => new Map((projectRows ?? []).map((p) => [p.id, p] as const)),
    [projectRows],
  );
  const clientOf = useMemo(() => clientsById(sessionRows ?? []), [sessionRows]);
  const notes = feed?.recent ?? [];
  const active = useMemo(
    () => activeProjects(projectRows ?? [], sessionRows ?? [], feed?.recent ?? []),
    [projectRows, sessionRows, feed],
  );
  /** A note the opening lines link to: the list opens it. */
  const [asked, ask] = useState<{ id: string } | null>(null);
  // A page over Home: what was answered or archived here is settled when the user comes back.
  const away = state.sheet !== null && state.sheet !== "settings";

  return (
    <main className={styles.page} aria-label="Home">
      <div className={styles.grip} data-caption="" />
      <div className={styles.scroll}>
        <div className={styles.wrap}>
          <header className={styles.top}>
            <div>
              <p className={styles.date}>
                {new Date(now).toLocaleDateString(undefined, {
                  weekday: "long",
                  month: "long",
                  day: "numeric",
                })}
              </p>
              <h1 className={styles.greeting}>{greeting(now)}</h1>
              {feed && (
                <Brief
                  notes={notes}
                  today={feed.saved.filter((m) => daysAgo(m.createdAt, now) <= 0).length}
                  projects={projects}
                  now={now}
                  open={(id) => ask({ id })}
                />
              )}
            </div>
            {!!feed?.saved.length && (
              <Activity days={columns(feed.saved, now)} projects={projects} now={now} />
            )}
          </header>
          <div className={styles.grid}>
            <div className={styles.side}>
              <Continue projects={projects} />
              <Question key={away ? "away" : "here"} projects={projects} now={now} />
            </div>
            <Learned
              key={away ? "away" : "here"}
              feed={feed}
              projects={projects}
              clientOf={clientOf}
              now={now}
              asked={asked}
            />
          </div>
          {active.length > 0 && <Standing active={active} now={now} />}
        </div>
      </div>
    </main>
  );
}

function Brief(props: {
  notes: Note[];
  today: number;
  projects: ReadonlyMap<string, ProjectSummary>;
  now: number;
  open: (id: string) => void;
}) {
  const { notes, today, projects, now } = props;
  const link = (note: Note) => (
    // A real button is one solid block, so a long title could not wrap with the sentence.
    // biome-ignore lint/a11y/useSemanticElements: it has to wrap like text
    <span
      role="button"
      tabIndex={0}
      onClick={() => props.open(note.id)}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        props.open(note.id);
      }}
    >
      {note.title.replace(/\.$/, "")}
    </span>
  );
  const last = notes[0];
  if (!last)
    return (
      <p className={styles.brief}>
        Memento remembers what your agents learn, so you never have to explain it twice. Their first
        notes will appear here.
      </p>
    );
  if (!today)
    return (
      <p className={styles.brief}>
        Nothing new today. The last note was {link(last)},{" "}
        {when(dayLabel(daysAgo(last.createdAt, now), now))}.
      </p>
    );
  return (
    <p className={styles.brief}>
      Memento learned {today === 1 ? "one thing" : `${inWords(today)} things`} today.
      {headlines(notes, now).map((note) => {
        const project = note.projectId ? projects.get(note.projectId) : undefined;
        return (
          <span key={note.id}>
            {" "}
            {project ? `In ${project.name}` : "In General"}: {link(note)}.
          </span>
        );
      })}
    </p>
  );
}

/** A day's label inside a sentence: "yesterday", "on Sunday". */
const when = (label: string) =>
  label === "Yesterday" || label === "Today" ? label.toLowerCase() : `on ${label}`;

/** The chart's height and one note's block, in px. Busier months share the height out instead. */
const CHART = 92;
const BLOCK = 11;
const GAP = 2;
const FITS = Math.floor((CHART + GAP) / (BLOCK + GAP));

function Activity(props: {
  days: Column[];
  projects: ReadonlyMap<string, ProjectSummary>;
  now: number;
}) {
  const { days, projects, now } = props;
  const [over, setOver] = useState<number | null>(null);
  const total = days.reduce((sum, d) => sum + d.total, 0);
  const peak = Math.max(...days.map((d) => d.total));
  const blocks = peak <= FITS;
  const color = (id: string | null) => {
    const project = id ? projects.get(id) : undefined;
    return project ? projectIconColor(project.color) : "var(--tertiary)";
  };
  const day = over === null ? undefined : days[over];
  return (
    <div className={styles.activity}>
      <div
        className={styles.bars}
        role="img"
        aria-label={`${plural(total, "memory", "memories")} saved in the last ${CHART_DAYS} days`}
        onPointerLeave={() => setOver(null)}
      >
        {days.map((d, i) => (
          <span key={d.ago} className={styles.bar} onPointerEnter={() => setOver(i)}>
            {d.total === 0 && <i className={styles.none} />}
            {d.parts.map((part) =>
              blocks ? (
                Array.from({ length: part.count }, (_, n) => (
                  <i
                    // biome-ignore lint/suspicious/noArrayIndexKey: identical blocks, counted
                    key={`${part.projectId}-${n}`}
                    style={{ height: BLOCK, background: color(part.projectId) }}
                  />
                ))
              ) : (
                <i
                  key={part.projectId}
                  style={{
                    height: Math.max(3, (part.count / peak) * CHART - GAP),
                    background: color(part.projectId),
                  }}
                />
              ),
            )}
          </span>
        ))}
      </div>
      <p className={styles.caption} aria-hidden="true">
        <span>{day ? dayLabel(day.ago, now) : `Last ${CHART_DAYS} days`}</span>
        <span>
          {day?.total === 0 ? "Nothing saved" : plural(day?.total ?? total, "memory", "memories")}
        </span>
      </p>
    </div>
  );
}

/** The newest open handoffs, each with its next step and the prompt that continues it. */
function Continue({ projects }: { projects: ReadonlyMap<string, ProjectSummary> }) {
  const [, dispatch] = useAppState();
  const items = useHandoffs("list", { status: "open", limit: 2 }).data?.items;
  return (
    <section className={styles.card} aria-labelledby="home-continue">
      <header className={styles.cardHead}>
        <h2 id="home-continue">Continue</h2>
        <button
          type="button"
          className={styles.link}
          onClick={() => dispatch({ type: "openSheet", sheet: "handoffs" })}
        >
          All handoffs
        </button>
      </header>
      {items?.length === 0 && (
        <p className={styles.quiet}>
          Nothing is waiting. When an agent stops partway, the next step appears here.
        </p>
      )}
      {items?.map((item, i) => (
        <Waiting
          key={item.id}
          item={item}
          primary={i === 0}
          project={item.project_id ? projects.get(item.project_id) : undefined}
          open={() => dispatch({ type: "openSheet", sheet: "handoffs", target: item.id })}
        />
      ))}
    </section>
  );
}

const ATTENTION = {
  question: "Has a question for you",
  blocked: "Blocked",
  failed: "A test failed",
} as const;

function Waiting(props: {
  item: {
    id: string;
    title: string;
    done: number;
    total: number;
    attention?: keyof typeof ATTENTION;
  };
  project?: ProjectSummary;
  primary: boolean;
  open: () => void;
}) {
  const { item, project } = props;
  const detail = useHandoff(item.id).data;
  const next = detail?.tasks?.find((t) => !t.done)?.text ?? detail?.next_steps?.[0];
  return (
    <article className={styles.handoff}>
      <div className={styles.handoffText}>
        <h3>
          <button type="button" onClick={props.open}>
            {item.title}
          </button>
        </h3>
        {next && <p>Next: {next}</p>}
        <div className={styles.meta}>
          <ProjectIcon project={project ?? null} />
          {/* A long list has no room for one mark a task; the words carry it. */}
          {item.total > 0 && item.total <= 8 && (
            <span
              className={styles.steps}
              style={{ color: project ? projectIconColor(project.color) : "var(--tertiary)" }}
              aria-hidden="true"
            >
              {Array.from({ length: item.total }, (_, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: identical marks, counted
                <i key={i} data-done={i < item.done || undefined} />
              ))}
            </span>
          )}
          <span>
            {item.done > 0 ? `${item.done} of ${item.total} done` : "Not started"}
            {item.attention && ` · ${ATTENTION[item.attention]}`}
          </span>
        </div>
      </div>
      {detail && <Continuation d={detail} primary={props.primary} title={item.title} />}
    </article>
  );
}

function Standing({ active, now }: { active: ActiveProject[]; now: number }) {
  const [, dispatch] = useAppState();
  const counts = useHandoffs("list", { status: "open", limit: 2 }).data?.counts;
  const open = new Map<string, number>();
  for (const c of counts ?? [])
    if (c.project_id && (c.status === "open" || c.status === "in_progress"))
      open.set(c.project_id, (open.get(c.project_id) ?? 0) + c.count);
  return (
    <section className={styles.standing} aria-labelledby="home-standing">
      <h2 id="home-standing">Where things stand</h2>
      <ul>
        {active.map(({ project, last, latest, clients }) => {
          const agents = [...new Set(clients.map((c) => agentKey(c) as Agent))].slice(0, 3);
          const handoffs = open.get(project.id) ?? 0;
          return (
            <li key={project.id}>
              <button
                type="button"
                className={styles.project}
                aria-label={`Open ${project.name}`}
                onClick={() => dispatch({ type: "focusProject", id: project.id })}
              >
                <span className={styles.projectHead}>
                  <span
                    className={styles.tile}
                    style={{ "--tile": projectIconColor(project.color) } as React.CSSProperties}
                  >
                    <ProjectIcon project={project} size="md" />
                  </span>
                  <span>
                    <strong>{project.name}</strong>
                    <small>Active {when(dayLabel(daysAgo(last, now), now))}</small>
                  </span>
                </span>
                <span className={styles.status}>
                  {latest?.gist || latest?.title || project.description || "No sessions yet."}
                </span>
                <span className={styles.projectFoot}>
                  <span>{plural(project.memoryCount ?? 0, "memory", "memories")}</span>
                  <span>{handoffs ? plural(handoffs, "handoff") : "No handoffs"}</span>
                  <span>
                    {agents.map((agent) => (
                      <AgentMark key={agent} agent={agent} size={14} />
                    ))}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** The time now, again each minute, so the greeting and the days stay true while the app is open. */
function useMinuteClock() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  return now;
}
