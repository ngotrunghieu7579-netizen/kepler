// biome-ignore-all lint/a11y/useFocusableInteractive: the list holds the focus and names the active row (aria-activedescendant)
// biome-ignore-all lint/a11y/useKeyWithClickEvents: the list takes the keys (arrows, Enter) for its active row
import type { SessionRowView, SessionView } from "@kepler/backend/protocol";
import {
  type CSSProperties,
  type KeyboardEvent,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import controls from "../components/controls.module.css";
import { ChevronIcon, SearchIcon } from "../components/icons";
import { PaneSplitter } from "../components/ResizeHandle";
import { useElementWidth, useStoredSize } from "../components/sizes";
import { useBulk } from "../data/bulk";
import { useArchiveSession, useRestoreSession } from "../data/mutations";
import { useProjects, useSession, useSessions } from "../data/queries";
import { rpc } from "../host";
import { quoted, WHO } from "../panel/labels";
import { useAppState } from "../state/app-state";
import { SessionPage } from "./SessionPage";
import styles from "./SessionsSheet.module.css";
import { SheetFrame } from "./SheetFrame";
import { formatLength, groupByDay, STATUS_LABEL, sessionStatus } from "./timeline";
import { useVirtualRows, type VirtualRows } from "./virtual";

/** Day headings, sessions and folds are all drawn this tall, so the list can be windowed (virtual.ts). */
const ITEM_HEIGHT = 56;
/** The "About me" value of the project filter (a project id is never this). */
const ABOUT_ME = "__about_me__";
/** The list's width: dragged between these, starting here. The preview keeps at least PREVIEW_MIN. */
const LIST = { min: 300, max: 760, start: 460 };
const PREVIEW_MIN = 380;
/** A session under this long, never summarized, is a throwaway: a run of them with one title folds. */
const SHORT_MS = 5 * 60_000;

const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const longDay = new Intl.DateTimeFormat(undefined, {
  weekday: "long",
  day: "numeric",
  month: "long",
});
const plural = (n: number, one: string, many: string) =>
  `${n.toLocaleString()} ${n === 1 ? one : many}`;

type Client = SessionView["client"];
type Project = { id: string; name: string; color: string; archived: boolean };

/** One line of the list: a day's heading, a session (maybe inside an open fold), or a fold. */
type Item =
  | { type: "day"; key: string; label: string; count: number }
  | { type: "session"; key: string; session: SessionRowView; nested: boolean }
  | { type: "fold"; key: string; title: string; sessions: SessionRowView[]; open: boolean };

const isShortThrowaway = (s: SessionView) =>
  s.summaryState === "not_summarized" &&
  s.endedAt !== null &&
  Date.parse(s.endedAt) - Date.parse(s.startedAt) < SHORT_MS;

/** A day's sessions as rows: runs of short, unsummarized sessions with one title fold into one. */
function foldRuns(
  sessions: SessionRowView[],
  open: ReadonlySet<string>,
): Exclude<Item, { type: "day" }>[] {
  const out: Exclude<Item, { type: "day" }>[] = [];
  let run: SessionRowView[] = [];
  const flush = () => {
    const first = run[0];
    if (run.length === 1 && first) {
      out.push({ type: "session", key: first.id, session: first, nested: false });
    } else if (first) {
      const key = `fold-${first.id}`;
      const isOpen = open.has(key);
      out.push({ type: "fold", key, title: first.title, sessions: run, open: isOpen });
      if (isOpen) {
        for (const s of run) out.push({ type: "session", key: s.id, session: s, nested: true });
      }
    }
    run = [];
  };
  for (const s of sessions) {
    if (isShortThrowaway(s) && run[0]?.title === s.title) run.push(s);
    else {
      flush();
      if (isShortThrowaway(s)) run = [s];
      else out.push({ type: "session", key: s.id, session: s, nested: false });
    }
  }
  flush();
  return out;
}

/**
 * The Sessions sheet: every session and chat, newest first by day, as a list and a preview. The
 * list says what each session was about (its summary's first sentence), short throwaway runs fold
 * into one row, and the preview reads the chosen one. Enter, a double-click or Open session goes
 * to the session's own page (`sheetTarget`, so the palette and the reading panel can open one
 * directly). The filters and the choice are kept here, so coming back finds the list as it was.
 */
export function SessionsSheet() {
  const [{ sheetTarget }, dispatch] = useAppState();
  const [client, setClient] = useState<Client | "">("");
  const [project, setProject] = useState("");
  const [query, setQuery] = useState("");
  const [archived, setArchived] = useState(false);
  const [chosen, setChosen] = useState<string | null>(null);
  /** Where the list was scrolled to when a session was opened from it. */
  const scrolled = useRef(0);
  /** A session page has been shown, so the list coming back takes the focus. */
  const leftForPage = useRef(false);
  useEffect(() => {
    if (sheetTarget) leftForPage.current = true;
  }, [sheetTarget]);

  const back = () => dispatch({ type: "openSheet", sheet: "sessions" });

  return (
    <SheetFrame title="Sessions" wide>
      {sheetTarget ? (
        <SessionPage key={sheetTarget} id={sheetTarget} onBack={back} />
      ) : (
        <Browser
          filters={{ client, project, query, archived }}
          set={{ client: setClient, project: setProject, query: setQuery, archived: setArchived }}
          chosen={chosen}
          onChoose={setChosen}
          scrolled={scrolled}
          takeFocus={leftForPage.current}
        />
      )}
    </SheetFrame>
  );
}

interface Filters {
  client: Client | "";
  project: string;
  query: string;
  archived: boolean;
}

function Browser({
  filters,
  set,
  chosen,
  onChoose,
  scrolled,
  takeFocus,
}: {
  filters: Filters;
  set: {
    client(v: Client | ""): void;
    project(v: string): void;
    query(v: string): void;
    archived(v: boolean): void;
  };
  chosen: string | null;
  onChoose(id: string | null): void;
  scrolled: RefObject<number>;
  takeFocus: boolean;
}) {
  const { client, project, query, archived } = filters;
  const [, dispatch] = useAppState();
  const listId = useId();
  const sessions = useSessions(archived ? { include_archived: true } : {});
  const projects = useProjects(true);
  const byId = useMemo(
    () => new Map(((projects.data ?? []) as Project[]).map((p) => [p.id, p])),
    [projects.data],
  );
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());

  const base = useMemo(
    () => ((sessions.data ?? []) as SessionRowView[]).filter((s) => s.archived === archived),
    [sessions.data, archived],
  );
  const counts = useMemo(() => {
    const c: Record<string, number> = { "": base.length };
    for (const s of base) c[s.client] = (c[s.client] ?? 0) + 1;
    return c;
  }, [base]);

  const shown = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    return base.filter(
      (s) =>
        (client === "" || s.client === client) &&
        (project === "" ||
          (project === ABOUT_ME ? s.projectId === null : s.projectId === project)) &&
        (q === "" || `${s.title} ${s.gist ?? ""}`.toLocaleLowerCase().includes(q)),
    );
  }, [base, client, project, query]);

  // Rebuilt when the day turns over only if something else re-renders: "Today" is fixed at render.
  const items = useMemo<Item[]>(
    () =>
      groupByDay(shown, new Date()).flatMap((d) => [
        { type: "day" as const, key: `day-${d.day}`, label: d.label, count: d.sessions.length },
        ...foldRuns(d.sessions, open),
      ]),
    [shown, open],
  );

  // ---- Windowing, the cursor and the list's width ----
  const list = useRef<HTMLDivElement>(null);
  const [panesEl, panes] = useState<HTMLDivElement | null>(null);
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as the list appears
  useEffect(() => {
    if (takeFocus) list.current?.focus({ preventScroll: true });
  }, [scroller]);
  // Before the windowing measures the element: the list comes back to where it was left.
  useLayoutEffect(() => {
    if (scroller) scroller.scrollTop = scrolled.current;
  }, [scroller, scrolled]);
  const virtual = useVirtualRows(scroller, items.length, ITEM_HEIGHT);
  const openSession = (id: string) =>
    dispatch({ type: "openSheet", sheet: "sessions", target: id });
  const toggle = (key: string) =>
    setOpen((was) => {
      const next = new Set(was);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const listKey = [client, project, query, archived].join("|");
  const cursor = useCursor({
    items,
    virtual,
    chosen,
    onChoose,
    onOpen: openSession,
    onToggle: toggle,
    listKey,
    onNewList: () => {
      scrolled.current = 0;
    },
  });
  // The list never takes the preview's last PREVIEW_MIN: fitted again whenever the panes resize.
  const panesWidth = useElementWidth(panesEl) ?? 1200;
  const listMax = Math.max(LIST.min, Math.min(LIST.max, panesWidth - PREVIEW_MIN));
  const [stored, setListW, resetListW] = useStoredSize("sessions.list", {
    min: LIST.min,
    max: listMax,
  });
  const listW = stored ?? Math.min(LIST.start, listMax);

  // ---- What there is to say instead of rows ----
  const filtering = client !== "" || project !== "" || query.trim() !== "";
  let empty: { title?: string; text: string } | null = null;
  if (sessions.isError) {
    empty = { text: `Couldn't reach Kepler's back end. ${sessions.error.message}` };
  } else if (sessions.isPending) empty = { text: "Loading sessions…" };
  else if (shown.length === 0) {
    if (filtering) empty = { text: "No sessions match." };
    else if (archived)
      empty = { title: "Nothing archived", text: "Archived sessions appear here." };
    else {
      empty = {
        title: "No sessions yet",
        text: "When you use Claude Code, Claude Desktop or Codex, sessions appear here.",
      };
    }
  }

  const current = items[cursor.index];
  const activeId =
    current && current.type !== "day" && cursor.index >= virtual.start && cursor.index < virtual.end
      ? `${listId}-${current.key}`
      : undefined;

  const clients: [Client | "", string][] = [
    ["", "All"],
    ["claude-code", WHO["claude-code"]],
    ["claude-desktop", WHO["claude-desktop"]],
    ["codex", WHO.codex],
  ];
  const activeProjects = ((projects.data ?? []) as Project[]).filter((p) => !p.archived);

  return (
    <div className={styles.browser}>
      <div className={styles.bar}>
        <fieldset className={styles.segments} aria-label="Client">
          {clients.map(([value, label]) => (
            <button
              key={value || "all"}
              type="button"
              aria-pressed={client === value}
              className={styles.segment}
              onClick={() => set.client(value)}
            >
              {label}
              <span className={styles.segmentCount}>{(counts[value] ?? 0).toLocaleString()}</span>
            </button>
          ))}
        </fieldset>
        <select
          className={controls.select}
          aria-label="Project"
          value={project}
          onChange={(e) => set.project(e.target.value)}
        >
          <option value="">All projects</option>
          <option value={ABOUT_ME}>About me</option>
          {activeProjects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <label className={styles.search}>
          <SearchIcon />
          <input
            type="search"
            placeholder="Find a session"
            aria-label="Find a session"
            value={query}
            onChange={(e) => set.query(e.target.value)}
            onKeyDown={(e) => {
              // Esc clears the field first, as in the List; with it empty, Esc is the window's again.
              if (e.key === "Escape" && query !== "") {
                e.stopPropagation();
                set.query("");
              }
            }}
          />
        </label>
        <p className={styles.count} role="status">
          {sessions.data
            ? shown.length === base.length
              ? plural(base.length, "session", "sessions")
              : `${shown.length.toLocaleString()} of ${base.length.toLocaleString()}`
            : ""}
        </p>
        <button
          type="button"
          className={`${controls.button} ${styles.archived}`}
          aria-pressed={archived}
          onClick={() => set.archived(!archived)}
        >
          Archived
        </button>
      </div>

      {empty ? (
        <div className={styles.empty}>
          {empty.title && <p className={styles.emptyTitle}>{empty.title}</p>}
          <p>{empty.text}</p>
        </div>
      ) : (
        <div
          ref={panes}
          className={styles.panes}
          style={{ "--list-w": `${listW}px` } as CSSProperties}
        >
          <div
            ref={list}
            className={styles.list}
            role="listbox"
            aria-label="Sessions"
            aria-activedescendant={activeId}
            tabIndex={0}
            onKeyDown={cursor.onKeyDown}
            // Chromium makes a scrolling box a Tab stop of its own; the scroller is taken out of
            // the Tab order, and a click that lands on it hands the focus (and the arrows) here.
            onFocus={(e) => {
              if (e.target.hasAttribute("data-scroller"))
                list.current?.focus({ preventScroll: true });
            }}
          >
            <div
              ref={setScroller}
              className={styles.scroller}
              data-scroller=""
              tabIndex={-1}
              onScroll={() => {
                scrolled.current = scroller?.scrollTop ?? 0;
                virtual.onScroll();
              }}
            >
              <div className={styles.spacer} style={{ height: virtual.totalHeight }}>
                {items.slice(virtual.start, virtual.end).map((item, offset) => {
                  const index = virtual.start + offset;
                  const top = index * ITEM_HEIGHT;
                  if (item.type === "day") {
                    return (
                      <div
                        key={item.key}
                        role="presentation"
                        className={styles.dayHead}
                        style={{ top }}
                      >
                        <span>{item.label}</span>
                        <span className={styles.dayCount}>{item.count.toLocaleString()}</span>
                      </div>
                    );
                  }
                  const selected = index === cursor.index;
                  if (item.type === "fold") {
                    return (
                      <div
                        key={item.key}
                        id={`${listId}-${item.key}`}
                        role="option"
                        aria-selected={selected}
                        data-open={item.open ? "" : undefined}
                        className={styles.foldRow}
                        style={{ top }}
                        onClick={() => {
                          onChoose(item.key);
                          toggle(item.key);
                        }}
                      >
                        <span className={styles.chevron} aria-hidden="true">
                          <ChevronIcon />
                        </span>
                        <span className={styles.text}>
                          <span className={styles.foldTitle}>{item.title}</span>
                          <span className={styles.line}>
                            {plural(item.sessions.length, "short session", "short sessions")}
                          </span>
                        </span>
                        <span className={styles.when}>
                          <span className={styles.time}>
                            {clock.format(new Date(item.sessions[0]?.startedAt ?? 0))}
                          </span>
                        </span>
                      </div>
                    );
                  }
                  return (
                    <SessionRow
                      key={item.key}
                      id={`${listId}-${item.key}`}
                      session={item.session}
                      nested={item.nested}
                      top={top}
                      selected={selected}
                      project={
                        item.session.projectId ? byId.get(item.session.projectId) : undefined
                      }
                      onChoose={() => onChoose(item.session.id)}
                      onOpen={() => openSession(item.session.id)}
                    />
                  );
                })}
              </div>
            </div>
          </div>

          <PaneSplitter
            pane={list}
            width={listW}
            min={LIST.min}
            max={listMax}
            onChange={setListW}
            onReset={resetListW}
            label="Resize the session list"
            className={styles.splitter}
          />
          <Preview item={current} byId={byId} onOpen={openSession} />
        </div>
      )}
    </div>
  );
}

function Dot({ project }: { project: Project | undefined }) {
  return project ? (
    <span
      className={styles.dot}
      aria-hidden="true"
      style={{ background: `var(--ramp-${project.color}-mid)` }}
    />
  ) : (
    <span className={styles.dot} data-about="" aria-hidden="true" />
  );
}

function SessionRow({
  id,
  session,
  nested,
  top,
  selected,
  project,
  onChoose,
  onOpen,
}: {
  id: string;
  session: SessionRowView;
  nested: boolean;
  top: number;
  selected: boolean;
  project: Project | undefined;
  onChoose(): void;
  onOpen(): void;
}) {
  const status = sessionStatus(session);
  const length =
    session.client !== "claude-desktop" ? formatLength(session.startedAt, session.endedAt) : null;
  return (
    <div
      id={id}
      role="option"
      aria-selected={selected}
      data-nested={nested ? "" : undefined}
      className={styles.row}
      style={{ top }}
      onClick={onChoose}
      onDoubleClick={onOpen}
    >
      <Dot project={project} />
      <span className={styles.text}>
        <span className={styles.title}>{session.title}</span>
        {status === "summarized" && session.gist ? (
          <span className={styles.line}>{session.gist}</span>
        ) : status === "summarized" ? (
          <span className={styles.line}>{WHO[session.client]}</span>
        ) : (
          <span className={styles.state} data-status={status}>
            {STATUS_LABEL[status]}
          </span>
        )}
      </span>
      <span className={styles.when}>
        <time className={styles.time} dateTime={session.startedAt}>
          {clock.format(new Date(session.startedAt))}
        </time>
        {length && <span className={styles.length}>{length}</span>}
      </span>
    </div>
  );
}

function Preview({
  item,
  byId,
  onOpen,
}: {
  item: Item | undefined;
  byId: Map<string, Project>;
  onOpen(id: string): void;
}) {
  if (!item || item.type === "day") {
    return <aside className={styles.preview} aria-label="Session" />;
  }
  if (item.type === "fold") return <FoldPreview title={item.title} sessions={item.sessions} />;
  return (
    <SessionPreview
      key={item.session.id}
      session={item.session}
      project={item.session.projectId ? byId.get(item.session.projectId) : undefined}
      onOpen={onOpen}
    />
  );
}

function FoldPreview({ title, sessions }: { title: string; sessions: SessionRowView[] }) {
  // One bulk, one Undo for the whole group (UI-19).
  const { run, progress } = useBulk();
  const [error, setError] = useState<string | null>(null);
  const archiveAll = async () => {
    setError(null);
    const result = await run(sessions, (s) => rpc.call("archiveSession", { id: s.id }), {
      label: (done) =>
        done.length === 1
          ? `Archived ${quoted(done[0]?.title ?? "")}`
          : `Archived ${done.length} sessions`,
      undoOne: (s) => rpc.call("restoreSession", { id: s.id }),
    });
    if (result.failed > 0) {
      setError(
        `Couldn't archive ${result.failed} of ${sessions.length}. ${result.error ?? ""}`.trim(),
      );
    }
  };
  return (
    <aside className={styles.preview} aria-label={title}>
      <p className={styles.kicker}>{plural(sessions.length, "short session", "short sessions")}</p>
      <h2 className={styles.heading}>{title}</h2>
      <p className={styles.quiet}>
        Each ran under five minutes and was never summarized. Open the group to look at them one by
        one, or archive them together.
      </p>
      {error && (
        <p className={controls.error} role="alert">
          {error}
        </p>
      )}
      <div className={styles.actions}>
        <button
          type="button"
          className={controls.button}
          disabled={progress !== null}
          onClick={() => void archiveAll()}
        >
          {progress
            ? `Archiving ${progress.done} of ${progress.total}…`
            : `Archive all ${sessions.length}`}
        </button>
      </div>
    </aside>
  );
}

const PENDING_TEXT: Record<Exclude<ReturnType<typeof sessionStatus>, "summarized">, string> = {
  failed: "The summarizer stopped on this one. Try again from the session page.",
  queued: "Kepler is writing the summary in the background.",
  waiting_for_claude: "Kepler will write the summary when Claude is available.",
  not_summarized: "There's no summary yet. Open the session to read it, or to have it summarized.",
};

function SessionPreview({
  session: s,
  project,
  onOpen,
}: {
  session: SessionRowView;
  project: Project | undefined;
  onOpen(id: string): void;
}) {
  // Only a session with a summary is fetched: opening one without queues its summary (getSession).
  const detail = useSession(s.summarized ? s.id : null);
  const archive = useArchiveSession();
  const restore = useRestoreSession();
  const [error, setError] = useState<string | null>(null);
  const status = sessionStatus(s);
  const length = s.client !== "claude-desktop" ? formatLength(s.startedAt, s.endedAt) : null;
  const summary = detail.data?.summary ?? null;
  const saved = detail.data?.memories ?? [];

  const act = async (what: "archive" | "restore") => {
    setError(null);
    try {
      await (what === "archive" ? archive : restore).mutateAsync({ id: s.id });
    } catch (err) {
      setError(`Couldn't ${what} it. ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (
    <aside className={styles.preview} aria-label={s.title}>
      <p className={styles.where}>
        <Dot project={project} />
        {/* A session of a project whose name hasn't loaded yet is not "About me". */}
        {s.projectId ? (project?.name ?? "") : "About me"}
      </p>
      <h2 className={styles.heading}>{s.title}</h2>
      <dl className={styles.facts}>
        <div>
          <dt>Client</dt>
          <dd>{WHO[s.client]}</dd>
        </div>
        <div>
          <dt>Started</dt>
          <dd>
            {longDay.format(new Date(s.startedAt))}, {clock.format(new Date(s.startedAt))}
          </dd>
        </div>
        {length && (
          <div>
            <dt>Length</dt>
            <dd>{length}</dd>
          </div>
        )}
        {s.cwd && (
          <div>
            <dt>Folder</dt>
            <dd className={styles.mono} title={s.cwd}>
              {s.cwd}
            </dd>
          </div>
        )}
      </dl>

      {summary ? (
        <div className={styles.summary}>
          <h3 className={styles.subhead}>Summary</h3>
          <p>{summary.body}</p>
        </div>
      ) : status !== "summarized" ? (
        <div className={styles.pending}>
          <span className={styles.state} data-status={status}>
            {STATUS_LABEL[status]}
          </span>
          <p className={styles.quiet}>{PENDING_TEXT[status]}</p>
        </div>
      ) : detail.isError ? (
        <p className={styles.quiet}>Couldn't load the summary. {detail.error.message}</p>
      ) : null}

      {saved.length > 0 && (
        <div className={styles.saved}>
          <h3 className={styles.subhead}>Saved from this session</h3>
          <ul>
            {saved.map((m) => (
              <li key={m.id}>{m.title}</li>
            ))}
          </ul>
        </div>
      )}

      {error && (
        <p className={controls.error} role="alert">
          {error}
        </p>
      )}
      <div className={styles.actions}>
        <button type="button" className={controls.primary} onClick={() => onOpen(s.id)}>
          Open session
        </button>
        {s.archived ? (
          <button
            type="button"
            className={controls.button}
            aria-label={`Restore ${quoted(s.title)}`}
            disabled={restore.isPending}
            onClick={() => void act("restore")}
          >
            Restore
          </button>
        ) : (
          <button
            type="button"
            className={controls.button}
            disabled={archive.isPending}
            onClick={() => void act("archive")}
          >
            Archive
          </button>
        )}
      </div>
    </aside>
  );
}

/** The row nearest to `from` in `direction` that can be chosen (headings are skipped). */
function nearestRow(items: readonly Item[], from: number, direction: 1 | -1): number {
  for (let i = from; i >= 0 && i < items.length; i += direction) {
    if (items[i]?.type !== "day") return i;
  }
  for (let i = from; i >= 0 && i < items.length; i -= direction) {
    if (items[i]?.type !== "day") return i;
  }
  return -1;
}

/**
 * Which row is chosen, kept by key so a live update that adds or removes rows never moves it onto
 * another. Arrows, Page Up and Down, Home and End move it past the day headings (the preview
 * follows); Enter opens a session or opens and closes a fold, Right and Left open and close one.
 * A different list (a filter, a search) starts again at the top.
 */
function useCursor({
  items,
  virtual,
  chosen,
  onChoose,
  onOpen,
  onToggle,
  listKey,
  onNewList,
}: {
  items: readonly Item[];
  virtual: VirtualRows;
  chosen: string | null;
  onChoose(key: string | null): void;
  onOpen(id: string): void;
  onToggle(key: string): void;
  listKey: string;
  onNewList(): void;
}) {
  const { reveal } = virtual;
  // Not on first showing: the list may be coming back to where it was left.
  const shownKey = useRef(listKey);
  useEffect(() => {
    if (shownKey.current === listKey) return;
    shownKey.current = listKey;
    onChoose(null);
    onNewList();
    reveal(0);
  }, [listKey, reveal, onNewList, onChoose]);

  const found = chosen === null ? -1 : items.findIndex((item) => item.key === chosen);
  const index = found >= 0 ? found : nearestRow(items, 0, 1);

  const goTo = (target: number, direction: 1 | -1) => {
    const next = nearestRow(items, Math.max(0, Math.min(target, items.length - 1)), direction);
    const item = items[next];
    if (!item || item.type === "day") return;
    onChoose(item.key);
    // The first row of a day brings its heading into view too.
    if (items[next - 1]?.type === "day") reveal(next - 1);
    reveal(next);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }
    const move = (target: number, direction: 1 | -1) => {
      event.preventDefault();
      goTo(target, direction);
    };
    const item = items[index];
    switch (event.key) {
      case "ArrowDown":
        return move(index + 1, 1);
      case "ArrowUp":
        return move(index - 1, -1);
      case "PageDown":
        return move(index + virtual.pageSize, 1);
      case "PageUp":
        return move(index - virtual.pageSize, -1);
      case "Home":
        return move(0, 1);
      case "End":
        return move(items.length - 1, -1);
      case "Enter":
        if (!item || item.type === "day") return;
        event.preventDefault();
        if (item.type === "fold") onToggle(item.key);
        else onOpen(item.session.id);
        return;
      case "ArrowRight":
      case "ArrowLeft":
        if (item?.type !== "fold") return;
        event.preventDefault();
        if ((event.key === "ArrowRight") !== item.open) onToggle(item.key);
        return;
    }
  };

  return { index, onKeyDown };
}
