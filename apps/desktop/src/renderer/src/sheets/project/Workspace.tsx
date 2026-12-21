import type {
  HandoffResults,
  MemoryListRow,
  ProjectOverview,
  SessionRowView,
} from "@kepler/backend/protocol";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { ActionMenu, choices, groupByChoice } from "../../components/ActionMenu";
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
  ListIcon,
  MemoryIcon,
  memoryGlyphs,
  PinIcon,
  PlusIcon,
  SkillsIcon,
  ViewsIcon,
} from "../../components/icons";
import { AGENT_INFO, agentKey, agentName, sameAgent } from "../../data/agents";
import { useDoc, useMemory, useSkill } from "../../data/queries";
import { rpc } from "../../host";
import { Connections, SupersedesNotice } from "../../panel/Connections";
import { History } from "../../panel/History";
import { BY, formatMoment, KIND, WHO } from "../../panel/labels";
import { FromSession } from "../../panel/ReadingPanel";
import { useAppState } from "../../state/app-state";
import { MemoryBody } from "../docs/MemoryBody";
import { labels, relativeTime, useHandoff } from "../handoffs/api";
import { Branch, Check, OpenTask, PullLink, Status } from "../handoffs/Marks";
import { SessionPage } from "../SessionPage";
import { AgentGlyph } from "../sessions/AgentGlyph";
import ov from "./Overview.module.css";
import { type Entry, ProjectBrowser, Search, useProjectValue } from "./ProjectBrowser";
import s from "./Workspace.module.css";

type Project = string | null;
type SourceSession = (id: string) => boolean;
type Sessions = { project: Project; sessions: SessionRowView[] };
type Work = HandoffResults["list"]["items"];
const age = (date: string) => relativeTime(date, Date.now(), "compact");
function Kind({ row }: { row: MemoryListRow }) {
  const Glyph = row.pinned ? PinIcon : (memoryGlyphs[row.kind] ?? MemoryIcon);
  return <Glyph />;
}
function MemoryPreview({
  row,
  also = [],
  topic,
  related = [],
  sourceSession,
}: {
  row: MemoryListRow;
  also?: string[];
  topic?: (name: string) => void;
  related?: MemoryListRow[];
  sourceSession: SourceSession;
}) {
  const { data, error } = useMemory(row.id);
  const [{ selectedMemoryId }, dispatch] = useAppState();
  const [history, setHistory] = useState(false);
  const memory = data?.memory;
  return (
    <article className={s.read}>
      <div className={s.kicker}>
        <Kind row={row} />
        {KIND[row.kind]}
        {row.pinned && " (pinned)"}
        <span className={s.spacer} />
        <button type="button" aria-pressed={history} onClick={() => setHistory(!history)}>
          <HistoryIcon />
          History
        </button>
        <button
          type="button"
          onClick={() => dispatch({ type: "selectMemory", id: row.id, intent: "edit" })}
        >
          Edit
        </button>
      </div>
      <h2>{row.title}</h2>
      {!memory || !data ? (
        <p role="status">{error ? "Couldn’t load the full memory." : "Opening memory…"}</p>
      ) : history ? (
        <History memory={memory} />
      ) : (
        <>
          <SupersedesNotice links={data.links} />
          <MemoryBody body={memory.body} className={s.prose} />
          <dl className={s.props}>
            {row.topic && (
              <>
                <dt>Topic</dt>
                <dd>
                  {topic ? (
                    <button type="button" onClick={() => topic(row.topic ?? "")}>
                      {row.topic}
                    </button>
                  ) : (
                    row.topic
                  )}
                </dd>
              </>
            )}
            {!!also.length && (
              <>
                <dt>Also in</dt>
                <dd>
                  {also.map((name) => (
                    <button type="button" key={name} onClick={() => topic?.(name)}>
                      {name}
                    </button>
                  ))}
                </dd>
              </>
            )}
            <dt>Saved by</dt>
            <dd>{BY[row.source]}</dd>
            <dt>Updated</dt>
            <dd>{formatMoment(row.updatedAt)}</dd>
          </dl>
          <FromSession detail={data} openSession={sourceSession} />
          {selectedMemoryId !== row.id && <Connections detail={data} />}
          {!!related.length && (
            <section className={s.related}>
              <h3>More in {row.topic}</h3>
              {related.map((m) => (
                <button
                  type="button"
                  key={m.id}
                  onClick={() => dispatch({ type: "selectMemory", id: m.id })}
                >
                  <Kind row={m} />
                  {m.title}
                </button>
              ))}
            </section>
          )}
        </>
      )}
    </article>
  );
}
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
  rows,
  work,
  workStatus,
  docs,
  summary,
  sourceSession,
  go,
}: Sessions & {
  inspector: boolean;
  rows: MemoryListRow[];
  work: Work;
  workStatus: string;
  docs: ProjectOverview["documents"];
  summary: ReactNode;
  sourceSession: SourceSession;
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
  for (const r of sessions.slice(0, 4))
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
  const facts = rows.filter((r) => r.kind !== "session_summary");
  const ordered = [...facts].sort(
    (a, b) =>
      Number(b.pinned) - Number(a.pinned) ||
      Number(b.updatedAt !== b.createdAt) - Number(a.updatedAt !== a.createdAt),
  );
  for (const m of ordered.slice(0, 6))
    entries.push({
      id: `m${m.id}`,
      group: "Project knowledge",
      icon: <Kind row={m} />,
      title: m.title,
      subtitle: m.topic ?? KIND[m.kind],
      meta: m.pinned ? "Pinned" : age(m.updatedAt),
      open: () => go("knowledge", m.id),
      action: "Open in Knowledge",
      detail: <MemoryPreview row={m} sourceSession={sourceSession} />,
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
    "Project knowledge": ["knowledge", "All knowledge"],
    "Recent documents": ["docs", "All documents"],
  };
  const [expanded, choose] = useProjectValue<string | null>(project, "overview.expanded", null);
  const [collapsed, fold] = useProjectValue<string[]>(project, "overview.folded", []);
  const [position] = useProjectValue(project, "overview.position", { top: 0 });
  const active = expanded ?? entries.find((e) => e.group === "Open work")?.id;
  const scroll = useRef<HTMLDivElement>(null);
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
      <div className={ov.layout} data-inspector={inspector || undefined}>
        <div className={ov.page}>
          {summary}
          {workStatus === "error" && <p role="alert">Open work unavailable</p>}
          {!entries.length && (
            <div className={ov.empty}>
              <p>
                {workStatus === "pending"
                  ? "Loading project…"
                  : "No activity yet. Save a memory or create a handoff to get started."}
              </p>
              <button
                type="button"
                className={ov.action}
                onClick={() => dispatch({ type: "newMemory" })}
              >
                <PlusIcon />
                New memory
              </button>
            </div>
          )}
          {renderSections(false)}
        </div>
        <aside aria-label="Project resources" className={ov.resources}>
          {renderSections(true)}
        </aside>
      </div>
    </div>
  );

  function renderSections(resources: boolean) {
    return Object.entries(links).map(([name, [tab, link]]) => {
      if (resources !== (tab === "knowledge" || tab === "docs")) return null;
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
            {tab === "knowledge" && (
              <button
                type="button"
                className={ov.action}
                title="New memory"
                aria-label="New memory"
                onClick={() => dispatch({ type: "newMemory" })}
              >
                <PlusIcon />
              </button>
            )}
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

export function Knowledge({
  project,
  rows,
  sourceSession,
}: {
  project: Project;
  rows: MemoryListRow[];
  sourceSession: SourceSession;
}) {
  const [, dispatch] = useAppState();
  const [query, search] = useProjectValue(project, "knowledge.query", "");
  const [author, by] = useProjectValue(project, "knowledge.author", "");
  const [ordering, setOrdering] = useProjectValue(project, "knowledge.ordering", "updated");
  const [grouping, setGrouping] = useProjectValue(project, "knowledge.grouping", "topic");
  const [kind, filter] = useProjectValue(project, "knowledge.kind", "");
  const [topic, pick] = useProjectValue(project, "knowledge.topic", "");
  const [hide, toggle] = useProjectValue(project, "knowledge.hide", true);
  const topics = useQuery({
    queryKey: ["memories", "topics", project],
    queryFn: () => rpc.call("listTopics", project ? { project } : {}),
    retry: false,
  });
  const names = new Map(topics.data?.topics.map((t) => [t.id, t.name]));
  const secondary = new Map(
    topics.data?.memories.map((m) => [m.id, m.also.flatMap((id) => names.get(id) ?? [])]),
  );
  const counts = new Map<string, number>();
  const needle = query.trim().toLowerCase();
  const entries: Entry[] = [];
  const groups = new Map<string, MemoryListRow[]>();
  const memberships = (r: MemoryListRow) => [r.topic ?? "Unsorted", ...(secondary.get(r.id) ?? [])];
  for (const m of rows) {
    const all = memberships(m);
    for (const name of all) counts.set(name, (counts.get(name) ?? 0) + 1);
    if (
      (topic && !all.includes(topic)) ||
      (author && !sameAgent(author, m.source)) ||
      (kind &&
        !(kind === "pinned"
          ? m.pinned
          : kind === "changed"
            ? m.updatedAt !== m.createdAt
            : m.kind === kind)) ||
      ![m.title, m.snippet, ...all].join(" ").toLowerCase().includes(needle)
    )
      continue;
    const group =
      grouping === "type"
        ? KIND[m.kind]
        : grouping === "author"
          ? WHO[m.source]
          : grouping === "none"
            ? "All knowledge"
            : topic || all[0] || "Unsorted";
    const items = groups.get(group) ?? [];
    items.push(m);
    groups.set(group, items);
  }
  for (const [group, items] of Array.from(groups).sort(
    ([a], [b]) => Number(a === "Unsorted") - Number(b === "Unsorted") || a.localeCompare(b),
  ))
    for (const m of items.sort((a, b) =>
      ordering === "title"
        ? a.title.localeCompare(b.title)
        : ordering === "created"
          ? b.createdAt.localeCompare(a.createdAt)
          : b.updatedAt.localeCompare(a.updatedAt),
    ))
      entries.push({
        id: m.id,
        group,
        title: m.title,
        subtitle: m.snippet || KIND[m.kind],
        icon: <Kind row={m} />,
        meta: age(m.updatedAt),
        action: "Open memory",
        open: () => dispatch({ type: "selectMemory", id: m.id }),
        detail: (
          <MemoryPreview
            row={m}
            sourceSession={sourceSession}
            also={secondary.get(m.id)}
            topic={pick}
            related={
              m.topic
                ? items
                    .slice(0, 4)
                    .filter((other) => other.id !== m.id && other.topic === m.topic)
                    .slice(0, 3)
                : []
            }
          />
        ),
      });
  const options = [
    ["", rows.length] as const,
    ...Array.from(counts).sort(([a], [b]) => a.localeCompare(b)),
  ];
  const clear = () => {
    search("");
    by("");
    filter("");
    pick("");
  };
  const typeOptions = [
    { value: "", label: "All types", icon: <ViewsIcon /> },
    { value: "pinned", label: "Pinned", icon: <PinIcon /> },
    { value: "changed", label: "Changed", icon: <HistoryIcon /> },
    ...Array.from(new Set(rows.map((m) => m.kind)), (k) => {
      const Glyph = memoryGlyphs[k];
      return { value: k, label: KIND[k], icon: <Glyph /> };
    }),
  ];
  const authorOptions = [
    { value: "", label: "Everyone" },
    ...Array.from(new Set(rows.map((m) => agentKey(m.source))), (a) => ({
      value: a,
      label: WHO[a],
    })),
  ];
  const topicOptions = options.map(([name, n]) => ({
    value: name,
    label: name || "All topics",
    hint: String(n),
  }));
  const filtered = !!(topic || kind || author);
  return (
    <ProjectBrowser
      name="knowledge"
      project={project}
      entries={entries}
      tools={
        <>
          <Search name="Search knowledge" value={query} change={search} />
          {topic && (
            <button
              type="button"
              data-filter=""
              aria-label="Remove topic filter"
              onClick={() => pick("")}
            >
              {topic}
              <ClearIcon />
            </button>
          )}
          {kind && (
            <button
              type="button"
              data-filter=""
              aria-label="Remove type filter"
              onClick={() => filter("")}
            >
              {typeOptions.find((k) => k.value === kind)?.label}
              <ClearIcon />
            </button>
          )}
          {author && (
            <button
              type="button"
              data-filter=""
              aria-label="Remove author filter"
              onClick={() => by("")}
            >
              {WHO[author as keyof typeof WHO]}
              <ClearIcon />
            </button>
          )}
        </>
      }
      actions={
        <>
          <button
            type="button"
            title="New memory"
            aria-label="New memory"
            onClick={() => dispatch({ type: "newMemory" })}
          >
            <PlusIcon />
          </button>
          <ActionMenu
            name="Knowledge filters"
            search="Add filter"
            icon={<FilterIcon />}
            active={filtered}
            entries={[
              groupByChoice("Type", <MemoryIcon />, kind, filter, typeOptions),
              groupByChoice("Topic", <ListIcon />, topic, pick, topicOptions),
              groupByChoice("Saved by", <ConnectIcon />, author, by, authorOptions),
              ...(filtered
                ? [{ label: "Clear filters", icon: <ClearIcon />, separator: true, run: clear }]
                : []),
            ]}
          />
          <ActionMenu
            name="Display knowledge"
            icon={<DisplayIcon />}
            entries={[
              groupByChoice("Grouping", <ViewsIcon />, grouping, setGrouping, [
                { value: "topic", label: "Topic" },
                { value: "type", label: "Type" },
                { value: "author", label: "Saved by" },
                { value: "none", label: "None" },
              ]),
              groupByChoice("Ordering", <ListIcon />, ordering, setOrdering, [
                { value: "updated", label: "Last changed" },
                { value: "created", label: "Newest" },
                { value: "title", label: "Title" },
              ]),
              {
                label: "Show topic sidebar",
                checked: !hide,
                icon: <ListIcon />,
                run: () => toggle(!hide),
                separator: true,
              },
            ]}
          />
        </>
      }
      explorer={
        !hide && (
          <nav aria-label="Knowledge topics" className={s.topics}>
            <h3>Topics</h3>
            {options.map(([t, n]) => (
              <button type="button" key={t} aria-pressed={topic === t} onClick={() => pick(t)}>
                <span>{t || "All knowledge"}</span>
                <small>{n}</small>
              </button>
            ))}
          </nav>
        )
      }
      empty={
        rows.length ? (
          <>
            No matching memories.
            <button type="button" onClick={clear}>
              Clear filters
            </button>
          </>
        ) : (
          "No knowledge saved yet."
        )
      }
    />
  );
}

export function SessionsView({ project, sessions }: Sessions) {
  const [query, search] = useProjectValue(project, "sessions.query", "");
  const [dateOrder, orderSessions] = useProjectValue(project, "sessions.order", "recent");
  const [agent, setAgent] = useProjectValue(project, "sessions.agent", "");
  const entries = sessions
    .filter(
      (r) =>
        (!agent || sameAgent(agent, r.client)) &&
        [r.title, r.gist, r.cwd].join(" ").toLowerCase().includes(query.trim().toLowerCase()),
    )
    .sort((a, b) =>
      dateOrder === "recent"
        ? b.startedAt.localeCompare(a.startedAt)
        : a.startedAt.localeCompare(b.startedAt),
    )
    .map((r) => ({
      id: r.id,
      group: new Date(r.startedAt).toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
        year: "numeric",
      }),
      icon: <AgentGlyph client={r.client} />,
      title: r.title || "Untitled session",
      subtitle: r.gist || (AGENT_INFO[r.client] ? agentName(r.client) : undefined),
      meta: age(r.startedAt),
      detail: <SessionPage id={r.id} embedded onBack={() => search("")} />,
    }));
  return (
    <ProjectBrowser
      name="sessions"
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
