import type { HandoffResults, ProjectOverview, SessionRowView } from "@kepler/backend/protocol";
import { type CSSProperties, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { ActionMenu, choices } from "../../components/ActionMenu";
import {
  ActivityIcon,
  ChevronIcon,
  ClearIcon,
  ClockIcon,
  CommitIcon,
  ConnectIcon,
  DisplayIcon,
  DocIcon,
  FilterIcon,
  HistoryIcon,
  PlusIcon,
  SkillsIcon,
} from "../../components/icons";
import { SideHandle } from "../../components/ResizeHandle";
import { useElementWidth, useStoredSize } from "../../components/sizes";
import { AGENT_INFO, agentKey, agentName } from "../../data/agents";
import { useDoc, useSkill } from "../../data/queries";
import { useSessionMenu } from "../../data/session-actions";
import { formatMoment } from "../../panel/labels";
import { useAppState } from "../../state/app-state";
import { MemoryBody } from "../docs/MemoryBody";
import { labels, relativeTime, useHandoff } from "../handoffs/api";
import { Branch, Check, OpenTask, PullLink, Status } from "../handoffs/Marks";
import { SessionPage } from "../SessionPage";
import { AgentGlyph } from "../sessions/AgentGlyph";
import { Disclosure } from "../sessions/Disclosure";
import {
  families,
  matchingSessions,
  modelName,
  revealSession,
  subagentLabel,
  walk,
} from "../sessions/families";
import { Digest } from "./knowledge/Understanding";
import ov from "./Overview.module.css";
import { type Entry, ProjectBrowser, Search, useProjectValue } from "./ProjectBrowser";
import s from "./Workspace.module.css";

type Project = string | null;
type Sessions = { project: Project; sessions: SessionRowView[] };
type Work = HandoffResults["list"]["items"];
const age = (date: string) => relativeTime(date, Date.now(), "compact");
function WorkPreview({ id }: { id: string }) {
  const { data: d, error } = useHandoff(id);
  if (!d)
    return <p className={s.empty}>{error ? "Couldn’t load this handoff." : "Opening handoff…"}</p>;
  return (
    <article className={s.read}>
      <p className={s.prose}>{d.objective}</p>
      {!!d.tasks.length && (
        <section className={s.tasks}>
          <h3>Tasks</h3>
          {d.tasks.map((t) => (
            <div key={t.id} data-done={t.done}>
              {t.done ? <Check /> : <OpenTask />}
              {t.text}
            </div>
          ))}
        </section>
      )}
      {d.summary && (
        <>
          <h3>Work so far</h3>
          <p>{d.summary}</p>
        </>
      )}
      {d.pulls?.map((p) => (
        <PullLink key={p.href} pull={p} variant="detail" />
      ))}
    </article>
  );
}
function DocumentPreview({ project, path }: { project: string; path: string }) {
  const doc = useDoc(project, path);
  return (
    <article className={s.read}>
      <div className={s.kicker}>
        <DocIcon />
        {path}
      </div>
      {doc.data ? (
        <MemoryBody body={doc.data.content} className={s.prose} />
      ) : (
        <p>{doc.error ? "Document unavailable." : "Opening…"}</p>
      )}
    </article>
  );
}

export function Overview({
  inspector,
  project,
  sessions,
  hasMemories,
  work,
  workStatus,
  docs,
  summary,
  go,
}: Sessions & {
  inspector: boolean;
  hasMemories: boolean;
  work: Work;
  workStatus: string;
  docs: ProjectOverview["documents"];
  summary: ReactNode;
  go: (tab: "sessions" | "knowledge" | "handoffs" | "docs", id?: string) => void;
}) {
  const [, dispatch] = useAppState();
  const entries: Entry[] = [];
  for (const h of work)
    entries.push({
      id: `h${h.id}`,
      group: "Open work",
      icon: <Status value={h.status} compact />,
      title: h.title,
      subtitle: h.attention ? `${labels[h.status]} (${h.attention})` : labels[h.status],
      meta: h.total ? `${h.done}/${h.total}` : age(h.updated_at),
      action: "Open handoff",
      open: () => go("handoffs", h.id),
      detail: <WorkPreview id={h.id} />,
    });
  for (const r of families(sessions)
    .slice(0, 4)
    .map((root) => root.session))
    entries.push({
      id: `s${r.id}`,
      group: "Recent sessions",
      title: r.title || "Untitled session",
      icon: <AgentGlyph client={r.client} />,
      subtitle: AGENT_INFO[r.client] ? agentName(r.client) : undefined,
      meta: age(r.startedAt),
      action: "Open session",
      open: () => go("sessions", r.id),
      detail: <SessionPage id={r.id} embedded onBack={() => go("sessions")} />,
    });
  for (const d of docs.filter((d) => !d.recycled).slice(0, 4))
    if (project)
      entries.push({
        id: `d${d.path}`,
        group: "Recent documents",
        title: d.title || d.path,
        subtitle: d.path,
        icon: <DocIcon />,
        action: "Open document",
        open: () => go("docs", d.path),
        detail: <DocumentPreview project={project} path={d.path} />,
      });
  const links: Record<string, ["sessions" | "knowledge" | "handoffs" | "docs", string]> = {
    "Open work": ["handoffs", "All handoffs"],
    "Recent sessions": ["sessions", "All sessions"],
    "Recent documents": ["docs", "All documents"],
  };
  const [expanded, choose] = useProjectValue<string | null>(project, "overview.expanded", null);
  const [collapsed, fold] = useProjectValue<string[]>(project, "overview.folded", []);
  const [position] = useProjectValue(project, "overview.position", { top: 0 });
  const active = expanded ?? entries.find((e) => e.group === "Open work")?.id;
  const scroll = useRef<HTMLDivElement>(null);
  const resources = useRef<HTMLElement>(null);
  const [layout, measure] = useState<HTMLDivElement | null>(null);
  const sideMax = Math.max(260, Math.min(560, (useElementWidth(layout) ?? 1200) - 460));
  const [side, resizeSide, resetSide] = useStoredSize("project.resources", {
    min: 260,
    max: sideMax,
  });
  const populated = entries.length > 0;
  useLayoutEffect(() => {
    if (scroll.current && populated) scroll.current.scrollTop = position.top;
  }, [position, populated]);
  return (
    <div
      className={ov.viewport}
      ref={scroll}
      onScroll={(e) => {
        position.top = e.currentTarget.scrollTop;
      }}
    >
      <div
        ref={measure}
        className={ov.layout}
        data-inspector={inspector || undefined}
        style={side ? ({ "--side-width": `${side}px` } as CSSProperties) : undefined}
      >
        <div className={ov.page}>
          {summary}
          {workStatus === "error" && <p role="alert">Open work unavailable</p>}
          {!entries.length && !hasMemories && (
            <div className={ov.empty}>
              <p>
                {workStatus === "pending"
                  ? "Loading project…"
                  : "No activity yet. Save a memory or create a handoff to get started."}
              </p>
              <button
                type="button"
                className={ov.action}
                onClick={() => dispatch({ type: "newMemory", projectId: project })}
              >
                <PlusIcon />
                New memory
              </button>
            </div>
          )}
          {renderSections(false)}
        </div>
        <aside ref={resources} aria-label="Project resources" className={ov.resources}>
          <Digest project={project} open={() => go("knowledge")} />
          {renderSections(true)}
        </aside>
        {inspector && (
          <SideHandle
            pane={resources}
            min={260}
            max={sideMax}
            onChange={resizeSide}
            onReset={resetSide}
            label="Resize the project resources"
          />
        )}
      </div>
    </div>
  );

  function renderSections(resources: boolean) {
    return Object.entries(links).map(([name, [tab, link]]) => {
      if (resources !== (tab === "docs")) return null;
      const items = entries.filter((entry) => entry.group === name);
      if (!items.length) return null;
      const closed = collapsed.includes(name);
      return (
        <section className={ov.section} data-work={name === "Open work" || undefined} key={tab}>
          <div className={ov.head}>
            <h3>
              <button
                className={ov.disclosure}
                type="button"
                aria-expanded={!closed}
                onClick={() =>
                  fold(closed ? collapsed.filter((v) => v !== name) : [...collapsed, name])
                }
              >
                {name}
                <ChevronIcon />
              </button>
            </h3>
            <button type="button" className={ov.action} onClick={() => go(tab)}>
              {link}
              <ChevronIcon />
            </button>
          </div>
          {!closed &&
            items.map((item) => {
              const open = item.id === active;
              return (
                <div key={item.id} className={ov.entry}>
                  <button
                    type="button"
                    className={ov.row}
                    title={item.title}
                    aria-expanded={open}
                    onClick={() => choose(open ? "" : item.id)}
                    onKeyDown={(e) => {
                      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
                      const rows = Array.from(
                        scroll.current?.querySelectorAll<HTMLButtonElement>(
                          "button[data-record]",
                        ) ?? [],
                      );
                      const at = rows.indexOf(e.currentTarget);
                      e.preventDefault();
                      rows[
                        e.key === "Home"
                          ? 0
                          : e.key === "End"
                            ? rows.length - 1
                            : at + (e.key === "ArrowDown" ? 1 : -1)
                      ]?.focus();
                    }}
                    data-record=""
                  >
                    <span className={ov.icon}>{item.icon}</span>
                    <span className={ov.title}>{item.title}</span>
                    <span className={ov.note}>{item.subtitle}</span>
                    <span className={ov.meta}>{item.meta}</span>
                    <ChevronIcon />
                  </button>
                  {open && (
                    <div data-arrive="preview" className={ov.preview}>
                      <button type="button" className={ov.action} onClick={item.open}>
                        {item.action}
                        <ChevronIcon />
                      </button>
                      <div className={ov.body}>{item.detail}</div>
                    </div>
                  )}
                </div>
              );
            })}
        </section>
      );
    });
  }
}

export function SessionsView({ project, sessions }: Sessions) {
  const [query, search] = useProjectValue(project, "sessions.query", "");
  const [dateOrder, orderSessions] = useProjectValue(project, "sessions.order", "recent");
  const [agent, setAgent] = useProjectValue(project, "sessions.agent", "");
  const [expanded, setExpanded] = useProjectValue(project, "sessions.expanded", new Set<string>());
  const [selected, select] = useProjectValue(project, "sessions.selected", "");
  const [, dispatch] = useAppState();
  const sessionMenu = useSessionMenu((id) =>
    dispatch({ type: "openSheet", sheet: "sessions", target: id }),
  );
  const filtered = matchingSessions(sessions, agent, query, true).sort((a, b) =>
    dateOrder === "recent"
      ? b.startedAt.localeCompare(a.startedAt)
      : a.startedAt.localeCompare(b.startedAt),
  );
  const revealed = revealSession(filtered, selected, expanded);
  const entries = families(filtered).flatMap((root) =>
    Array.from(walk(root, revealed))
      .filter((row) => row.visible)
      .map(({ node, depth, open }) => {
        const r = node.session;
        return {
          id: r.id,
          depth,
          leading: (
            <Disclosure
              count={node.children.length}
              open={open}
              toggle={() => {
                if (
                  open &&
                  Array.from(walk(node, revealed)).some((row) => row.node.session.id === selected)
                )
                  select(r.id);
                const next = new Set(revealed);
                if (open) next.delete(r.id);
                else next.add(r.id);
                setExpanded(next);
              }}
            />
          ),
          group: new Date(root.session.startedAt).toLocaleDateString(undefined, {
            month: "short",
            day: "numeric",
            year: "numeric",
          }),
          icon: <AgentGlyph client={r.client} />,
          title: r.title || "Untitled session",
          subtitle: (
            <>
              {!!node.children.length && (
                <span aria-hidden="true">{subagentLabel(node.children.length)} · </span>
              )}
              {r.gist ||
                modelName(r.model) ||
                (AGENT_INFO[r.client] ? agentName(r.client) : undefined)}
            </>
          ),
          meta: age(r.startedAt),
          detail: <SessionPage id={r.id} embedded onBack={() => search("")} />,
          menu: () => sessionMenu(r),
        };
      }),
  );
  return (
    <ProjectBrowser
      name="sessions"
      selected={selected}
      onSelect={select}
      project={project}
      entries={entries}
      tools={
        <>
          <Search name="Search sessions" value={query} change={search} />
          {agent && (
            <button
              data-filter=""
              type="button"
              aria-label="Remove agent filter"
              onClick={() => setAgent("")}
            >
              {AGENT_INFO[agent as keyof typeof AGENT_INFO]
                ? agentName(agent as keyof typeof AGENT_INFO)
                : agent}
              <ClearIcon />
            </button>
          )}
        </>
      }
      actions={
        <>
          <ActionMenu
            name="Filter sessions"
            icon={<FilterIcon />}
            active={!!agent}
            entries={choices(agent, setAgent, [
              { value: "", label: "All agents", icon: <ConnectIcon /> },
              ...Array.from(new Set(sessions.map((r) => agentKey(r.client))), (a) => ({
                value: a,
                label: AGENT_INFO[a] ? agentName(a) : a,
                icon: <AgentGlyph client={a} />,
              })),
            ])}
          />
          <ActionMenu
            name="Display sessions"
            icon={<DisplayIcon />}
            entries={choices(dateOrder, orderSessions, [
              { value: "recent", label: "Newest first", icon: <ClockIcon /> },
              { value: "old", label: "Oldest first", icon: <HistoryIcon /> },
            ])}
          />
        </>
      }
      empty={sessions.length ? "No matching sessions." : "No sessions recorded here yet."}
    />
  );
}

function SessionLink({ row, go }: { row: SessionRowView; go: (id: string) => void }) {
  return (
    <button type="button" className={s.sessionLink} onClick={() => go(row.id)}>
      <AgentGlyph client={row.client} />
      {row.title || "Untitled session"}
      <small>{age(row.startedAt)}</small>
    </button>
  );
}
export function Code({ project, sessions, go }: Sessions & { go: (id: string) => void }) {
  const [query, search] = useProjectValue(project, "code.query", "");
  const [filter, setFilter] = useProjectValue(project, "code.kind", "");
  const entries: Entry[] = [];
  for (const r of sessions)
    for (const [i, c] of (r.code ?? []).entries()) {
      if (
        (filter && filter !== c.kind) ||
        ![c.ref, c.title, c.repo, r.title]
          .join(" ")
          .toLowerCase()
          .includes(query.trim().toLowerCase())
      )
        continue;
      const pr = c.kind === "pr";
      const ref = pr ? `#${c.ref}` : c.ref.slice(0, 9);
      const pull =
        pr &&
        c.repo &&
        c.url === `https://github.com/${c.repo}/pull/${c.ref}` &&
        /^[\w.-]+\/[\w.-]+$/.test(c.repo) &&
        /^\d+$/.test(c.ref)
          ? { repo: c.repo, number: c.ref, href: c.url, index: i }
          : null;
      entries.push({
        id: `${r.id}:${i}:${c.ref}`,
        group: pr ? "Pull requests" : "Commits",
        title: c.title || ref,
        subtitle: c.repo || r.title,
        icon: pr ? <Branch /> : <CommitIcon />,
        meta: ref,
        action: "Open session",
        open: () => go(r.id),
        detail: (
          <article className={s.read}>
            <div className={s.kicker}>
              {pr ? "Pull request" : "Commit"} <code>{ref}</code>
            </div>
            <h2>{c.title || ref}</h2>
            {pull && <PullLink pull={pull} variant="detail" />}
            <dl className={s.props}>
              {c.repo && (
                <>
                  <dt>Repository</dt>
                  <dd>{c.repo}</dd>
                </>
              )}
              <dt>Reference</dt>
              <dd>
                <code>{c.ref}</code>
              </dd>
              <dt>Recorded</dt>
              <dd>{formatMoment(c.at ?? r.startedAt)}</dd>
            </dl>
            <h3>Source session</h3>
            <SessionLink row={r} go={go} />
            <p>{r.gist}</p>
          </article>
        ),
      });
    }
  return (
    <ProjectBrowser
      name="code"
      project={project}
      tools={
        <>
          <Search name="Search code activity" value={query} change={search} />
          {filter && (
            <button
              type="button"
              data-filter=""
              aria-label="Remove activity filter"
              onClick={() => setFilter("")}
            >
              {filter === "pr" ? "Pull requests" : "Commits"}
              <ClearIcon />
            </button>
          )}
        </>
      }
      actions={
        <ActionMenu
          name="Filter code activity"
          active={!!filter}
          icon={<FilterIcon />}
          entries={choices(filter, setFilter, [
            { value: "", label: "Everything", icon: <ActivityIcon /> },
            { value: "pr", label: "Pull requests", icon: <Branch /> },
            { value: "commit", label: "Commits", icon: <CommitIcon /> },
          ])}
        />
      }
      entries={entries}
      empty={
        query || filter
          ? "No matching activity."
          : "No commits or pull requests recorded in this project’s sessions."
      }
    />
  );
}
function SkillPreview({
  id,
  name,
  rows,
  go,
}: {
  id: string | null;
  name: string;
  rows: SessionRowView[];
  go: (id: string) => void;
}) {
  const skill = useSkill(id);
  return (
    <article className={s.read}>
      <div className={s.kicker}>
        <SkillsIcon />
        Project skill
      </div>
      <h2>{name}</h2>
      <p>{skill.data?.description}</p>
      {skill.data?.body ? (
        <details>
          <summary>Instructions</summary>
          <MemoryBody body={skill.data.body} />
        </details>
      ) : (
        <p>
          {id && skill.isPending ? "Loading instructions…" : "No local instructions available."}
        </p>
      )}
      <h3>
        Used in {rows.length} {rows.length === 1 ? "session" : "sessions"}
      </h3>
      {rows.map((r) => (
        <SessionLink key={r.id} row={r} go={go} />
      ))}
    </article>
  );
}
export function ProjectSkills({ project, sessions, go }: Sessions & { go: (id: string) => void }) {
  const [, dispatch] = useAppState();
  const [query, search] = useProjectValue(project, "skills.query", "");
  const used = new Map<string, { id: string | null; name: string; rows: SessionRowView[] }>();
  for (const row of sessions)
    for (const skill of row.skills ?? []) {
      const key = skill.skillId ?? skill.name;
      const entry = used.get(key) ?? {
        id: skill.skillId,
        name: skill.name,
        rows: [] as SessionRowView[],
      };
      if (entry.rows.at(-1) !== row) entry.rows.push(row);
      used.set(key, entry);
    }
  const entries: Entry[] = [];
  for (const [key, { id, name, rows }] of used) {
    if (!name.toLowerCase().includes(query.trim().toLowerCase())) continue;
    entries.push({
      id: key,
      title: name,
      icon: <SkillsIcon />,
      group: "Used here",
      meta: rows[0] ? age(rows[0].startedAt) : undefined,
      subtitle: rows.length + (rows.length === 1 ? " session" : " sessions"),
      action: id ? "Open in library" : undefined,
      open: id ? () => dispatch({ type: "openSheet", sheet: "skills", target: id }) : undefined,
      detail: <SkillPreview id={id} name={name} rows={rows} go={go} />,
    });
  }
  return (
    <ProjectBrowser
      name="skills"
      project={project}
      entries={entries}
      tools={<Search name="Search project skills" value={query} change={search} />}
      actions={
        <button
          type="button"
          title="Skill library"
          aria-label="Skill library"
          onClick={() => dispatch({ type: "openSheet", sheet: "skills" })}
        >
          <SkillsIcon />
        </button>
      }
      empty={query ? "No matching skills." : "No skills recorded in this project’s sessions yet."}
    />
  );
}
