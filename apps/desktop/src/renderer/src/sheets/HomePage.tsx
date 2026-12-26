import type { ProjectSummary, SessionRowView } from "@kepler/backend/protocol";
import { useEffect, useMemo, useRef, useState } from "react";
import { ActionMenu, groupByChoice, type MenuEntry } from "../components/ActionMenu";
import controls from "../components/controls.module.css";
import { useIconPicker } from "../components/IconPicker";
import {
  ActivityIcon,
  ChevronIcon,
  ClearIcon,
  ClockIcon,
  DisplayIcon,
  FailedIcon,
  FilterIcon,
  HandoffIcon,
  ListIcon,
  MemoryIcon,
  PlusIcon,
  ProjectsIcon,
  SearchIcon,
  SessionsIcon,
  ViewsIcon,
} from "../components/icons";
import { contextMenu } from "../components/native";
import { ProjectIcon } from "../components/ProjectIcon";
import { SearchInput } from "../components/SearchInput";
import { SelectionGlide } from "../components/SelectionGlide";
import { AGENT_INFO, agentKey, agentName, sameAgent } from "../data/agents";
import { useDockCounts, useProjects, useReviewCounts, useSessions } from "../data/queries";
import { useSessionMenu } from "../data/session-actions";
import { ConflictReview } from "../shell/ConflictReview";
import { projectMenu } from "../shell/projectMenu";
import { NEW_PROJECT, useAppState } from "../state/app-state";
import { useProjectFavorites } from "../state/project-favorites";
import styles from "./HomePage.module.css";
import { relativeTime, useWorkSummary } from "./handoffs/api";
import { Status } from "./handoffs/Marks";
import { AgentGlyph } from "./sessions/AgentGlyph";
import { families } from "./sessions/families";

const DAY = 86_400_000;
const DAYS = 7;
const LATEST = 6;

/**
 * All projects (redesign 2026-12-18): what needs the user, a sortable project list, and the
 * latest sessions. Everything shown comes from the store; nothing is invented to fill space.
 */
export function HomePage() {
  const [, dispatch] = useAppState();
  const counts = useDockCounts();
  const projects = useProjects().data ?? [];
  const sessions = useSessions({}).data ?? [];
  const review = useReviewCounts().data;
  const handoffs = useWorkSummary().data;
  const needs = handoffs?.items ?? [];
  const openBy = new Map<string, number>();
  let open = 0;
  for (const c of handoffs?.counts ?? []) {
    if (c.status !== "open" && c.status !== "in_progress") continue;
    open += c.count;
    if (c.project_id) openBy.set(c.project_id, (openBy.get(c.project_id) ?? 0) + c.count);
  }
  const icons = useIconPicker();
  const [reviewing, setReviewing] = useState(false);
  const now = useMinuteClock();

  const byProject = useMemo(() => groupSessions(sessions, now), [sessions, now]);
  const weeklySessions = sessions.filter((row) => {
    const age = now - Date.parse(row.startedAt);
    return age >= 0 && age < DAYS * DAY;
  });
  const thisWeek = weeklySessions.length;
  const activeIds = new Set(
    weeklySessions.flatMap((row) => (row.projectId ? [row.projectId] : [])),
  );
  const activeProjects = activeIds.size;
  const names = new Map(projects.map((p) => [p.id, p]));
  const [query, search] = useState("");
  const [order, setOrder] = useState("recent");
  const [reverse, setReverse] = useState(false);
  const sort = (key: string) => {
    setOrder(key);
    setReverse(false);
  };
  function heading(key: string, label: string) {
    const active = order === key;
    const descending = (key !== "name") !== reverse;
    return (
      <span>
        <button
          type="button"
          className={styles.order}
          aria-label={
            active
              ? `${label}, sorted ${descending ? "descending" : "ascending"}`
              : `Sort by ${label}`
          }
          onClick={() => (active ? setReverse(!reverse) : sort(key))}
        >
          {label}
          {active && (
            <span data-desc={descending}>
              <ChevronIcon />
            </span>
          )}
        </button>
      </span>
    );
  }
  const [scope, filter] = useState("all");
  const [needsClosed, foldNeeds] = useState(false);
  const [sessionsClosed, foldSessions] = useState(false);
  const [hideDetails, toggleDetails] = useState(false);
  const [symbol, setSymbol] = useState("");
  const agents = Array.from(new Set(sessions.map((r) => agentKey(r.client))));
  const agentProjects = new Set(
    sessions.filter((row) => sameAgent(row.client, symbol)).map((row) => row.projectId),
  );
  const scopes = [
    { value: "all", label: "All projects", icon: <ProjectsIcon /> },
    { value: "active", label: "Active", icon: <ActivityIcon /> },
    { value: "open", label: "Open handoffs", icon: <HandoffIcon /> },
  ];
  const visible = projects
    .filter((p) => {
      if (scope === "active" && !activeIds.has(p.id)) return false;
      if (symbol && !agentProjects.has(p.id)) return false;
      if (scope === "open" && !openBy.has(p.id)) return false;
      return p.name.toLowerCase().includes(query.trim().toLowerCase());
    })
    .sort((a, b) =>
      order === "name"
        ? a.name.localeCompare(b.name)
        : order === "memories"
          ? (b.memoryCount ?? 0) - (a.memoryCount ?? 0)
          : (byProject.get(b.id)?.last ?? "").localeCompare(byProject.get(a.id)?.last ?? ""),
    );
  if (reverse) visible.reverse();
  const alerts = review?.alerts ?? 0;

  const openProject = (id: string) => dispatch({ type: "focusProject", id });
  const favorites = useProjectFavorites();
  const sessionMenu = useSessionMenu((id) =>
    dispatch({ type: "openSheet", sheet: "sessions", target: id }),
  );

  return (
    <div className={styles.page}>
      <header className={styles.head} data-caption="">
        <div className={styles.lead}>
          <h1 className={styles.title}>
            <ProjectsIcon />
            All projects
          </h1>
          <span className={styles.total}>{projects.length}</span>
        </div>
        <button
          type="button"
          className={styles.newProject}
          onClick={() => dispatch({ type: "openSheet", sheet: "projects", target: NEW_PROJECT })}
        >
          <PlusIcon /> New project
        </button>
        <button
          type="button"
          className={styles.newHandoff}
          onClick={() => dispatch({ type: "openSheet", sheet: "handoffs", target: "new:general" })}
        >
          <HandoffIcon />
          New handoff
        </button>
      </header>
      <div className={styles.toolbar}>
        <fieldset className={styles.views} aria-label="Project views">
          {scopes.map((o) => (
            <button
              type="button"
              key={o.value}
              aria-pressed={scope === o.value}
              onClick={() => filter(o.value)}
            >
              {o.label}
            </button>
          ))}
          <SelectionGlide />
        </fieldset>
        <label className={styles.search}>
          <SearchIcon />
          <SearchInput
            layout="group"
            type="search"
            value={query}
            onValue={search}
            placeholder="Find a project"
            aria-label="Find a project"
          />
        </label>
        <ActionMenu
          name="Filter projects"
          active={scope !== "all" || !!symbol}
          icon={<FilterIcon />}
          entries={[
            groupByChoice("Activity", <ActivityIcon />, scope, filter, scopes),
            groupByChoice("Agent", <SessionsIcon />, symbol, setSymbol, [
              { value: "", label: "All agents" },
              ...agents.map((a) => ({
                value: a,
                label: AGENT_INFO[a] ? agentName(a) : a,
                icon: <AgentGlyph client={a} />,
              })),
            ]),
            ...(symbol || scope !== "all"
              ? [
                  {
                    label: "Clear filters",
                    separator: true,
                    run: () => {
                      setSymbol("");
                      filter("all");
                    },
                  },
                ]
              : []),
          ]}
        />
        <ActionMenu
          name="Display projects"
          icon={<DisplayIcon />}
          entries={[
            groupByChoice("Ordering", <ListIcon />, order, sort, [
              { value: "recent", label: "Last session", icon: <ClockIcon /> },
              { value: "name", label: "Name", icon: <ProjectsIcon /> },
              { value: "memories", label: "Memories", icon: <MemoryIcon /> },
            ]),
            {
              label: "Session summaries",
              checked: !hideDetails,
              icon: <ViewsIcon />,
              separator: true,
              run: () => toggleDetails(!hideDetails),
            },
          ]}
        />
      </div>
      <div className={styles.scroll}>
        <section className={styles.section} aria-label="Projects">
          {symbol && (
            <button
              className={styles.filter}
              type="button"
              aria-label="Remove agent filter"
              onClick={() => setSymbol("")}
            >
              <AgentGlyph client={symbol as keyof typeof AGENT_INFO} />
              {AGENT_INFO[symbol as keyof typeof AGENT_INFO]
                ? agentName(symbol as keyof typeof AGENT_INFO)
                : symbol}{" "}
              <ClearIcon />
            </button>
          )}
          {projects.length === 0 ? (
            <p className={styles.empty}>
              No projects yet. A project appears when an agent works in a folder, or when you add
              one.
            </p>
          ) : (
            <>
              {visible.length === 0 && (
                <p className={styles.empty}>
                  No projects match.{" "}
                  <button
                    type="button"
                    className={controls.secondary}
                    onClick={() => {
                      search("");
                      filter("all");
                      setSymbol("");
                    }}
                  >
                    Clear filters
                  </button>
                </p>
              )}
              {visible.length > 0 && (
                <div className={styles.columns}>
                  {heading("name", "Name")}
                  <span>Latest session</span>
                  {heading("memories", "Memories")}
                  <span>Sessions</span>
                  <span>Open work</span>
                  <span>Last 7 days</span>
                  {heading("recent", "Last active")}
                </div>
              )}
              <ul className={styles.projects}>
                {visible.map((p) => (
                  <ProjectRow
                    key={p.id}
                    project={p}
                    days={byProject.get(p.id)?.days ?? new Array(DAYS).fill(0)}
                    sessions={byProject.get(p.id)?.total ?? 0}
                    latest={byProject.get(p.id)?.latest}
                    last={byProject.get(p.id)?.last}
                    handoffs={openBy.get(p.id) ?? 0}
                    now={now}
                    onOpen={() => openProject(p.id)}
                    onIcon={(el) => icons.open(p, el)}
                    menu={(icon) =>
                      projectMenu(p, {
                        favorite: favorites.ids.includes(p.id),
                        open: (projectTab) =>
                          dispatch({
                            type: "openSheet",
                            sheet: "projects",
                            target: p.id,
                            projectTab,
                          }),
                        onFavorite: () => favorites.toggle(p.id),
                        onIcon: () => icons.open(p, icon),
                      })
                    }
                  />
                ))}
              </ul>
            </>
          )}
        </section>

        {(alerts > 0 || needs.length > 0) && (
          <section className={styles.section} aria-labelledby="home-needs">
            <h2 id="home-needs" className={styles.h2}>
              <button
                type="button"
                className={styles.fold}
                aria-expanded={!needsClosed}
                onClick={() => foldNeeds(!needsClosed)}
              >
                <ChevronIcon />
                <FailedIcon />
                Needs you
              </button>{" "}
              <span className={styles.total} aria-hidden="true">
                {needs.length + alerts}
              </span>
            </h2>
            <ul className={styles.needs} hidden={needsClosed}>
              {alerts > 0 && (
                <li>
                  <button type="button" className={styles.need} onClick={() => setReviewing(true)}>
                    <span className={`${styles.badge} ${styles.warn}`}>
                      <FailedIcon />
                    </span>
                    <span className={styles.needText}>
                      {alerts} {alerts === 1 ? "memory pair" : "memory pairs"} to review
                    </span>
                    <span className={styles.go}>Review</span>
                  </button>
                </li>
              )}
              {needs.map((h) => {
                const project = h.project_id ? names.get(h.project_id) : undefined;
                const reason =
                  h.status === "draft"
                    ? "Draft handoff"
                    : h.attention === "question"
                      ? "Open question"
                      : h.attention === "blocked"
                        ? "Blocked"
                        : "Test failed";
                return (
                  <li key={h.id}>
                    <button
                      type="button"
                      className={styles.need}
                      aria-label={`${reason} — ${h.title}${project ? ` in ${project.name}` : ""}`}
                      onClick={() =>
                        dispatch({ type: "openSheet", sheet: "handoffs", target: h.id })
                      }
                    >
                      <Status value={h.status} compact />
                      <span className={styles.needText}>{h.title}</span>
                      <span className={styles.reason}>{reason}</span>
                      {project && (
                        <span className={styles.sessionProject}>
                          <ProjectIcon project={project} size="sm" />
                          <span>{project.name}</span>
                        </span>
                      )}
                      <time className={styles.when} dateTime={h.updated_at}>
                        {relativeTime(h.updated_at, now)}
                      </time>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {sessions.length > 0 && (
          <section className={styles.section} aria-labelledby="home-sessions">
            <div className={styles.h2row}>
              <h2 id="home-sessions" className={styles.h2}>
                <button
                  type="button"
                  className={styles.fold}
                  aria-expanded={!sessionsClosed}
                  onClick={() => foldSessions(!sessionsClosed)}
                >
                  <ChevronIcon />
                  <SessionsIcon />
                  Latest sessions
                </button>
              </h2>
              <button
                type="button"
                className={styles.link}
                onClick={() => dispatch({ type: "openSheet", sheet: "sessions" })}
              >
                All sessions
              </button>
            </div>
            <ul className={styles.sessions} hidden={sessionsClosed}>
              {families(sessions)
                .slice(0, LATEST)
                .map(({ session: s }) => {
                  const project = s.projectId ? names.get(s.projectId) : undefined;
                  return (
                    <li key={s.id}>
                      <button
                        type="button"
                        className={styles.session}
                        {...contextMenu(() => sessionMenu(s))}
                        onClick={() =>
                          dispatch({ type: "openSheet", sheet: "sessions", target: s.id })
                        }
                      >
                        {AGENT_INFO[s.client] && <AgentGlyph client={s.client} />}
                        <span className={styles.sessionTitle}>
                          {s.title || "Untitled session"}
                          {!hideDetails && s.gist && (
                            <span className={styles.gist}>
                              <ChevronIcon />
                              {s.gist}
                            </span>
                          )}
                        </span>
                        <span className={styles.sessionProject}>
                          {project ? (
                            <>
                              <ProjectIcon project={project} size="sm" />
                              <span>{project.name}</span>
                            </>
                          ) : (
                            "General"
                          )}
                        </span>
                        <time className={styles.when} dateTime={s.startedAt}>
                          {relativeTime(s.startedAt, now)}
                        </time>
                      </button>
                    </li>
                  );
                })}
            </ul>
          </section>
        )}
        <div className={styles.stats}>
          <span>
            {thisWeek} {thisWeek === 1 ? "session" : "sessions"} in the last 7 days
          </span>
          <span>
            {activeProjects} active {activeProjects === 1 ? "project" : "projects"}
          </span>
          <span>{counts.memories ?? 0} memories saved</span>
          <span>
            {open} open {open === 1 ? "handoff" : "handoffs"}
          </span>
        </div>
      </div>
      {icons.picker}
      {reviewing && <ConflictReview close={() => setReviewing(false)} />}
    </div>
  );
}

function ProjectRow(props: {
  project: ProjectSummary;
  days: number[];
  sessions: number;
  last: string | undefined;
  latest?: SessionRowView;
  handoffs: number;
  now: number;
  onOpen: () => void;
  onIcon: (anchor: HTMLElement) => void;
  menu: (icon: HTMLElement) => MenuEntry[];
}) {
  const icon = useRef<HTMLButtonElement>(null);
  const { project, days, sessions, last, handoffs, now } = props;
  const memories = project.memoryCount ?? 0;
  const peak = Math.max(1, ...days);
  const week = days.reduce((a, b) => a + b, 0);
  return (
    <li
      className={styles.project}
      {...contextMenu(() => (icon.current ? props.menu(icon.current) : []))}
    >
      <button
        ref={icon}
        type="button"
        className={styles.projectIcon}
        aria-label={`Change the icon of ${project.name}`}
        onClick={(e) => props.onIcon(e.currentTarget)}
      >
        <ProjectIcon project={project} size="sm" />
      </button>
      <button type="button" className={styles.projectOpen} onClick={props.onOpen}>
        <span className={styles.projectName} title={project.name}>
          {project.name}
        </span>
        <span className={styles.projectDesc}>
          {props.latest ? (
            <>
              <AgentGlyph client={props.latest.client} />
              <span>{props.latest.title || "Untitled session"}</span>
            </>
          ) : (
            "No sessions yet"
          )}
        </span>
        <span className={styles.number}>
          <span className={controls.hidden}>Memories </span>
          {memories.toLocaleString()}
        </span>
        <span className={styles.number}>
          <span className={controls.hidden}>Sessions </span>
          {sessions.toLocaleString()}
        </span>
        <span className={styles.number}>
          {handoffs > 0 && <HandoffIcon />}
          {handoffs || "–"}
          {handoffs > 0 && (
            <span className={controls.hidden}> open {handoffs === 1 ? "handoff" : "handoffs"}</span>
          )}
        </span>
        <span
          className={styles.strip}
          role="img"
          aria-label={`${week} ${week === 1 ? "session" : "sessions"} in the last 7 days`}
        >
          {days.map((n, i) => (
            <span
              // biome-ignore lint/suspicious/noArrayIndexKey: one bar per day, fixed order
              key={i}
              className={styles.bar}
              data-empty={n === 0 ? "" : undefined}
              style={{ height: `${n === 0 ? 2 : 4 + (n / peak) * 14}px` }}
            />
          ))}
        </span>
        <span className={styles.when}>{last ? relativeTime(last, now) : "No sessions"}</span>
      </button>
    </li>
  );
}

/** The time now, again each minute, so "5m ago" and the 7-day strips stay true while open. */
function useMinuteClock() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  return now;
}

/** Per project: sessions on each of the last 7 days (oldest first), the total and the latest start. */
function groupSessions(sessions: SessionRowView[], now: number) {
  const out = new Map<
    string,
    { days: number[]; total: number; last: string; latest: SessionRowView }
  >();
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const start = today.getTime() - (DAYS - 1) * DAY;
  for (const s of sessions) {
    if (!s.projectId) continue;
    let g = out.get(s.projectId);
    if (!g) {
      g = { days: new Array(DAYS).fill(0), total: 0, last: s.startedAt, latest: s };
      out.set(s.projectId, g);
    }
    g.total++;
    if (Date.parse(s.startedAt) > Date.parse(g.last)) {
      g.last = s.startedAt;
      g.latest = s;
    }
    const day = Math.floor((Date.parse(s.startedAt) - start) / DAY);
    if (day >= 0 && day < DAYS) g.days[day] = (g.days[day] ?? 0) + 1;
  }
  return out;
}
