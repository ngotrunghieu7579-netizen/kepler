// biome-ignore-all lint/a11y/useFocusableInteractive: the tree holds the focus and names the active row (aria-activedescendant)
// biome-ignore-all lint/a11y/useKeyWithClickEvents: the tree takes the keys (arrows, Enter) for its active row

import type { ConnectClient, ProjectSummary, SessionRowView } from "@kepler/backend/protocol";
import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { ActionMenu, choices, type MenuEntry } from "../components/ActionMenu";
import { ChevronIcon, ClearIcon, FilterIcon, ProjectsIcon } from "../components/icons";
import { contextMenu } from "../components/native";
import { PaneToggle } from "../components/PaneToggle";
import { ProjectIcon } from "../components/ProjectIcon";
import { ResizeHandle } from "../components/ResizeHandle";
import { useElementWidth, useStoredOpen, useStoredSize } from "../components/sizes";
import { useContentChange } from "../components/useContentChange";
import { agentGroup, agentKey, DISPLAY_CLIENTS, sameAgent } from "../data/agents";
import { clientStatus, getConnectStore } from "../data/connect";
import { useProjects, useSessions } from "../data/queries";
import { useSessionMenu } from "../data/session-actions";
import { projectStarIndex } from "../space/galaxy/stellar";
import { useAppState } from "../state/app-state";
import { SessionPage } from "./SessionPage";
import styles from "./SessionsSheet.module.css";
import { SheetFrame } from "./SheetFrame";
import { AgentGlyph } from "./sessions/AgentGlyph";
import { Disclosure } from "./sessions/Disclosure";
import { EscStep } from "./sessions/EscStep";
import {
  matchingSessions,
  modelName,
  revealSession,
  sessionInset,
  subagentLabel,
} from "./sessions/families";
import { sessionLayout } from "./sessions/layout";
import { buildList, groupIndexOf, heightOf, type Item, type Row } from "./sessions/list-model";
import { ProjectRail, type RailEntry } from "./sessions/ProjectRail";
import { BlankPane, FoldPane, type PaneTab, ReadingPane } from "./sessions/ReadingPane";
import { Toolbar } from "./sessions/Toolbar";
import { rowWhen, STATUS_LABEL, sessionStatus } from "./timeline";
import { useVirtualList } from "./virtual";

/** The "About me" value of the project filter (a project id is never this). */
const ABOUT_ME = "__about_me__";

/** What the sheet keeps while a session's page is open, so coming back finds it as it was. */
interface View {
  client: ConnectClient | "";
  project: string;
  query: string;
  archived: boolean;
  /** The row the user chose (a session's id or a fold's key), kept while a filter hides it. */
  picked: string | null;
  tab: PaneTab;
  openAll: boolean;
  closedGroups: ReadonlySet<string>;
  openFolds: ReadonlySet<string>;
}

const START: View = {
  client: "",
  project: "",
  query: "",
  archived: false,
  picked: null,
  tab: "summary",
  openAll: false,
  closedGroups: new Set(),
  openFolds: new Set(),
};

const toggled = (set: ReadonlySet<string>, key: string) => {
  const next = new Set(set);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
};

/**
 * The Sessions sheet: every session and chat from every agent. A bar of agent chips, the search
 * and Archived; then the projects rail, the list grouped by period (Today, Yesterday, Earlier this
 * week, Last week, then months; each group folds), and a reading pane with the chosen session's
 * summary, transcript and saved memories. Enter, a double-click or Open session goes to the
 * session's own page (`sheetTarget`, so the palette and the reading panel can open one directly).
 */
export function SessionsSheet() {
  const [{ sheetTarget, sessionParent }, dispatch] = useAppState();
  const [view, setView] = useState<View>(START);
  const update = (change: Partial<View>) => setView((v) => ({ ...v, ...change }));
  /** Where the list was scrolled to when a session was opened from it. */
  const scrolled = useRef(0);
  /** A session page has been shown, so the list coming back takes the focus. */
  const leftForPage = useRef(false);
  useEffect(() => {
    if (!sheetTarget) return;
    leftForPage.current = true;
    // Coming back from a page opened elsewhere (the palette, a link) finds that session chosen.
    setView((v) => (v.picked === sheetTarget ? v : { ...v, picked: sheetTarget }));
  }, [sheetTarget]);

  const back = () =>
    dispatch(
      sessionParent
        ? { type: "openSheet", sheet: "projects", target: sessionParent, projectTab: "sessions" }
        : { type: "openSheet", sheet: "sessions" },
    );

  return (
    <SheetFrame title="Sessions" bare={!!sheetTarget} wide>
      {sheetTarget ? (
        <SessionPage key={sheetTarget} id={sheetTarget} onBack={back} />
      ) : (
        <Browser view={view} update={update} scrolled={scrolled} takeFocus={leftForPage.current} />
      )}
    </SheetFrame>
  );
}

function Browser({
  view,
  update,
  scrolled,
  takeFocus,
}: {
  view: View;
  update(change: Partial<View>): void;
  scrolled: RefObject<number>;
  takeFocus: boolean;
}) {
  const { client, project, query, archived, picked, tab, openAll, closedGroups, openFolds } = view;
  const [, dispatch] = useAppState();
  const treeId = useId();
  const [grid, setGrid] = useState<HTMLDivElement | null>(null);
  const [railPref, setRail, resetRail] = useStoredSize("sessions.projects");
  const [listPref, setList, resetList] = useStoredSize("sessions.list");
  const [showRail, reveal] = useState(railPref !== null);
  const [preview, setPreview] = useStoredOpen("sessions.preview");
  const layout = sessionLayout(
    useElementWidth(grid) ?? 1200,
    railPref,
    listPref,
    showRail,
    preview,
  );
  const sessions = useSessions(archived ? { include_archived: true } : {});
  const projects = useProjects(true);
  // Read only: the status chip starts the store and keeps it current.
  const connectStore = getConnectStore();
  const { status } = useSyncExternalStore(connectStore.subscribe, connectStore.getSnapshot);
  const all = (sessions.data ?? []) as SessionRowView[];
  // "Today" is fixed when the list was last read (a day turning over shows on the next change).
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  const now = useMemo(() => new Date(), [sessions.data]);

  const byId = useMemo(() => new Map((projects.data ?? []).map((p) => [p.id, p])), [projects.data]);

  // ---- The filters, each count leaving its own filter out ----
  const q = query.trim().toLocaleLowerCase();
  const base = useMemo(() => all.filter((s) => s.archived === archived), [all, archived]);
  const matchProject = (s: SessionRowView) =>
    project === "" || (project === ABOUT_ME ? s.projectId === null : s.projectId === project);
  const scoped = base.filter(matchProject);
  const forAgents = matchingSessions(scoped, "", q);
  const forProjects = matchingSessions(base, client, q);
  const shown = project === "" ? forProjects : matchingSessions(scoped, client, q);

  // ---- Agent chips: those with sessions here, most used first; "+N" for connected ones with none ----
  const totals = new Map<ConnectClient, number>();
  for (const s of base) totals.set(agentKey(s.client), (totals.get(agentKey(s.client)) ?? 0) + 1);
  const ever = new Set(all.map((s) => agentKey(s.client)));
  const chipAgents = DISPLAY_CLIENTS.filter(
    (c) => (totals.get(c) ?? 0) > 0 || sameAgent(c, client),
  ).sort((a, b) => (totals.get(b) ?? 0) - (totals.get(a) ?? 0));
  const idle = status
    ? DISPLAY_CLIENTS.filter(
        (c) =>
          !ever.has(c) &&
          !sameAgent(c, client) &&
          agentGroup(c).some((g) => clientStatus(status, g).state !== "not_connected"),
      )
    : [];
  const agentCounts: Partial<Record<ConnectClient, number>> = {};
  for (const s of forAgents) {
    const key = agentKey(s.client);
    agentCounts[key] = (agentCounts[key] ?? 0) + 1;
  }

  // ---- The projects rail ----
  const rail = useMemo<RailEntry[]>(() => {
    const entry = (
      value: string,
      name: string,
      swatch: RailEntry["swatch"],
      list: SessionRowView[],
      heading?: string,
    ): RailEntry => {
      const newest = [...list].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
      return {
        value,
        name,
        swatch,
        count: list.length,
        last: newest[0]?.startedAt ?? null,
        agents: [...new Set(newest.map((s) => agentKey(s.client)))].slice(0, 4),
        heading,
      };
    };
    // Most recently active first, over every session here (not the filters, so rows don't jump).
    const lastOf = new Map<string, number>();
    for (const s of base) {
      if (s.projectId)
        lastOf.set(s.projectId, Math.max(lastOf.get(s.projectId) ?? 0, Date.parse(s.startedAt)));
    }
    // Assign active stars in Space order before sorting the rail by session activity.
    // Archived projects have no current orbit, so use their original list position.
    let active = 0;
    const listed = (projects.data ?? [])
      .map((p, i) => ({ p, index: projectStarIndex(p.archived ? i : active++) }))
      .filter(({ p }) => !p.archived || lastOf.has(p.id))
      .sort((a, b) => (lastOf.get(b.p.id) ?? 0) - (lastOf.get(a.p.id) ?? 0));
    // About me comes first, as in the List and the Projects sheet.
    return [
      entry("", "All projects", "all", forProjects),
      entry(
        ABOUT_ME,
        "About me",
        "sun",
        forProjects.filter((s) => s.projectId === null),
        "Projects",
      ),
      ...listed.map(({ p, index }) =>
        entry(
          p.id,
          p.name,
          { index, ramp: p.color, surface: p.surface, memories: p.memoryCount },
          forProjects.filter((s) => s.projectId === p.id),
        ),
      ),
    ];
  }, [forProjects, base, projects.data]);

  // ---- The list ----
  const { items, rows } = useMemo(
    () => buildList(shown, now, closedGroups, revealSession(shown, picked, openFolds)),
    [shown, now, closedGroups, openFolds, picked],
  );
  const sizes = useMemo(() => items.map(heightOf), [items]);
  const list = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const virtual = useVirtualList(scroller, sizes);
  const [cursorKey, setCursorKey] = useState<string | null>(picked);

  const firstRow = items.findIndex((i) => i.type !== "group");
  let index = cursorKey === null ? -1 : items.findIndex((i) => i.key === cursorKey);
  if (index < 0 && picked !== null) index = items.findIndex((i) => i.key === picked);
  if (index < 0) index = firstRow;
  const current = items[index];
  // The pane shows the row under the cursor; on a group's heading, the row chosen last (even in a
  // closed group), else the first row. Only a different row remounts it.
  const paneRow: Row | undefined =
    current && current.type !== "group"
      ? current
      : ((picked !== null ? rows.get(picked) : undefined) ?? (items[firstRow] as Row | undefined));

  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as the list appears
  useEffect(() => {
    if (takeFocus) list.current?.focus({ preventScroll: true });
  }, [scroller]);
  // Before the windowing measures the element: the list comes back to where it was left.
  useLayoutEffect(() => {
    if (scroller) scroller.scrollTop = scrolled.current;
  }, [scroller, scrolled]);
  // A different list (a filter, the search): the chosen row is brought into view.
  const listKey = [client, project, q, archived].join("|");
  const shownKey = useRef(listKey);
  useEffect(() => {
    if (shownKey.current === listKey) return;
    shownKey.current = listKey;
    scrolled.current = 0;
    if (index <= firstRow) {
      if (scroller) scroller.scrollTop = 0;
      virtual.onScroll();
    } else virtual.reveal(index);
  }, [listKey, index, firstRow, scroller, virtual, scrolled]);

  const goTo = (target: number) => {
    const at = Math.max(0, Math.min(target, items.length - 1));
    const item = items[at];
    if (!item) return;
    setCursorKey(item.key);
    if (item.type !== "group") update({ picked: item.key });
    // The first row of a group brings its heading into view too.
    if (items[at - 1]?.type === "group") virtual.reveal(at - 1);
    virtual.reveal(at);
  };
  const toggleGroup = (key: string) => {
    const group = key.slice("group-".length);
    update({ closedGroups: toggled(closedGroups, group) });
  };
  const toggleFold = (key: string) =>
    update({ openFolds: toggled(revealSession(shown, picked, openFolds), key) });
  const openPage = (id: string) => dispatch({ type: "openSheet", sheet: "sessions", target: id });
  const focusList = () => list.current?.focus({ preventScroll: true });

  // After Archive or Restore the row leaves this list: the next one is chosen and the list keeps
  // the focus, so the arrows go on working.
  const afterGone = (key: string) => {
    const at = items.findIndex((i) => i.key === key);
    const after = items.slice(at + 1).find((i) => i.type !== "group" && i.key !== key);
    const before = [...items.slice(0, Math.max(0, at))]
      .reverse()
      .find((i) => i.type !== "group" && i.key !== key);
    const next = at >= 0 ? (after ?? before) : undefined;
    if (next) {
      setCursorKey(next.key);
      update({ picked: next.key });
    }
    focusList();
  };
  const sessionMenu = useSessionMenu(openPage, afterGone);

  const onTreeKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }
    const item = items[index];
    const move = (target: number) => {
      event.preventDefault();
      goTo(target);
    };
    switch (event.key) {
      case "ArrowDown":
        return move(index + 1);
      case "ArrowUp":
        return move(index - 1);
      case "PageDown":
        return move(index + virtual.pageSize);
      case "PageUp":
        return move(index - virtual.pageSize);
      case "Home":
        return move(0);
      case "End":
        return move(items.length - 1);
      case "Enter":
      case " ":
        if (!item) return;
        event.preventDefault();
        if (item.type === "group") toggleGroup(item.key);
        else if (item.type === "fold") toggleFold(item.key);
        else if (event.key === "Enter") openPage(item.session.id);
        else if (item.childCount) toggleFold(item.key);
        return;
      case "ArrowRight":
        if (!item || (item.type === "session" && !item.childCount)) return;
        event.preventDefault();
        if (!item.open) {
          if (item.type === "group") toggleGroup(item.key);
          else toggleFold(item.key);
        } else goTo(index + 1);
        return;
      case "ArrowLeft": {
        if (!item) return;
        event.preventDefault();
        if (item.open) {
          if (item.type === "group") toggleGroup(item.key);
          else toggleFold(item.key);
          return;
        }
        if (item.type === "session" && item.nested) {
          for (let i = index - 1; i >= 0; i--) {
            if (items[i]?.type === "fold" || items[i]?.key === item.session.parentSessionId)
              return goTo(i);
          }
        }
        if (item.type !== "group") goTo(groupIndexOf(items, index));
        return;
      }
    }
  };

  // ---- "/" and "t", anywhere in the sheet (the sheet itself has the focus when it opens) ----
  const focusPanel = useRef(false);
  const canTranscript =
    paneRow?.type === "session" && ["claude-code", "codex"].includes(paneRow.session.client);
  const keys = useRef({ canTranscript, tab, update });
  keys.current = { canTranscript, tab, update };
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey
      ) {
        return;
      }
      if (event.key !== "/" && event.key !== "t") return;
      const target = event.target instanceof Element ? event.target : null;
      // Only from inside this sheet (or nowhere), and never while typing.
      const sheet = root.current?.closest("main") ?? root.current;
      if (target && target !== document.body && !sheet?.contains(target)) return;
      if (target?.closest("input, textarea, select, [contenteditable]")) return;
      const k = keys.current;
      if (event.key === "/") {
        event.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      } else if (k.canTranscript) {
        event.preventDefault();
        // From inside the pane, the focus moves to the panel, since what had it may go.
        focusPanel.current = target?.closest("[data-reading-pane]") != null;
        k.update({ tab: k.tab === "transcript" ? "summary" : "transcript" });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the tab has changed
  useEffect(() => {
    if (!focusPanel.current) return;
    focusPanel.current = false;
    root.current?.querySelector<HTMLElement>("[data-pane-panel]")?.focus({ preventScroll: true });
  }, [tab]);

  // ---- What there is to say instead of rows ----
  let empty: { title?: string; text: string } | null = null;
  if (sessions.isError) {
    empty = { text: `Couldn't reach Memento's back end. ${sessions.error.message}` };
  } else if (sessions.isPending) empty = { text: "Loading sessions…" };
  else if (base.length === 0) {
    empty = archived
      ? { text: "Nothing archived." }
      : { title: "No sessions yet", text: "Use a connected agent and its sessions appear here." };
  }
  let noMatch: { title: string; text: string } | null = null;
  if (!empty && shown.length === 0) {
    if (q !== "" && client === "" && project === "") {
      noMatch = {
        title: `Nothing matches “${query.trim()}”`,
        text: "Try other words.",
      };
    } else {
      noMatch = { title: "No sessions match", text: "Clear a filter." };
    }
  }

  const pane = useRef<HTMLDivElement>(null);
  useContentChange(pane, paneRow && `${paneRow.key}:${tab}`);
  const activeId =
    current && index >= virtual.start && index < virtual.end
      ? `${treeId}-${current.key}`
      : undefined;
  const projectOf = (s: SessionRowView) =>
    s.projectId === null ? null : byId.has(s.projectId) ? byId.get(s.projectId) : undefined;

  return (
    <div ref={root} className={styles.browser}>
      {query !== "" && <EscStep onEsc={() => update({ query: "" })} />}
      <Toolbar
        projectTools={
          <>
            {project && !showRail && (
              <button
                type="button"
                className={styles.projectFilter}
                onClick={() => update({ project: "" })}
                title="Clear project filter"
              >
                <span>{rail.find((r) => r.value === project)?.name ?? "Project"}</span>
                <ClearIcon />
              </button>
            )}
            <ActionMenu
              name="Filter sessions by project"
              search="Find a project"
              icon={<FilterIcon />}
              active={!!project}
              entries={choices(
                project,
                (value) => update({ project: value }),
                rail.map((r) => ({
                  value: r.value,
                  label: r.name,
                  hint: String(r.count),
                  icon:
                    r.value === "" ? (
                      <ProjectsIcon />
                    ) : (
                      <ProjectIcon project={byId.get(r.value) ?? null} />
                    ),
                })),
              )}
            />
            {!empty && (
              <PaneToggle name="Session projects" side="left" open={showRail} toggle={reveal} />
            )}
            {!empty && layout.roomForReader && (
              <PaneToggle name="Session preview" open={preview} toggle={setPreview} />
            )}
          </>
        }
        agents={chipAgents}
        counts={agentCounts}
        total={forAgents.length}
        idle={idle}
        client={client}
        onClient={(c) => update({ client: c })}
        query={query}
        onQuery={(value) => update({ query: value })}
        found={shown.length}
        archived={archived}
        onArchived={(a) => update({ archived: a })}
        searchRef={searchRef}
      />

      {empty ? (
        <div className={styles.empty}>
          {empty.title && <p className={styles.emptyTitle}>{empty.title}</p>}
          <p>{empty.text}</p>
        </div>
      ) : (
        <div
          ref={setGrid}
          className={styles.body}
          data-list-only={!layout.showReader || undefined}
          style={
            {
              "--rail-size": `${layout.rail.width}px`,
              "--list-size": `${layout.list.width}px`,
            } as CSSProperties
          }
        >
          {showRail && (
            <ProjectRail
              entries={rail}
              value={project}
              onChange={(v) => update({ project: v })}
              now={now}
            />
          )}
          {layout.rail.resizable && (
            <ResizeHandle
              edge="left"
              label="Resize session projects"
              className={styles.railEdge}
              x={{
                measure: () => layout.rail.width,
                min: layout.rail.min,
                max: () => layout.rail.max,
                grow: 1,
                onChange: setRail,
              }}
              onReset={resetRail}
            />
          )}
          <div
            ref={list}
            style={{ gridColumn: 2 }}
            className={styles.list}
            role="tree"
            aria-label="Sessions"
            aria-activedescendant={activeId}
            tabIndex={0}
            onKeyDown={onTreeKey}
            // Chromium makes a scrolling box a Tab stop of its own; the scroller is taken out of
            // the Tab order, and a click that lands on it hands the focus (and the arrows) here.
            onFocus={(e) => {
              if (e.target.hasAttribute("data-scroller")) focusList();
            }}
          >
            {noMatch ? (
              <div className={styles.noMatch}>
                <p className={styles.noMatchTitle}>{noMatch.title}</p>
                <p>{noMatch.text}</p>
              </div>
            ) : (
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
                    const at = virtual.start + offset;
                    return (
                      <Line
                        key={item.key}
                        id={`${treeId}-${item.key}`}
                        item={item}
                        top={virtual.offsetOf(at)}
                        selected={at === index}
                        now={now}
                        showProject={project === ""}
                        projectOf={projectOf}
                        query={q}
                        onClick={() => {
                          goTo(at);
                          if (item.type === "group") toggleGroup(item.key);
                          else if (item.type === "fold") toggleFold(item.key);
                          else if (!layout.showReader) return openPage(item.session.id);
                          focusList();
                        }}
                        onToggle={() => {
                          goTo(at);
                          toggleFold(item.key);
                          focusList();
                        }}
                        onOpen={() => item.type === "session" && openPage(item.session.id)}
                        menu={() => {
                          goTo(at);
                          return item.type === "session" ? sessionMenu(item.session) : [];
                        }}
                      />
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {layout.list.resizable && (
            <ResizeHandle
              edge="left"
              label="Resize the session list"
              className={styles.listEdge}
              x={{
                measure: () => layout.list.width,
                min: layout.list.min,
                max: () => layout.list.max,
                grow: 1,
                onChange: setList,
              }}
              onReset={resetList}
            />
          )}
          <div ref={pane} className={styles.paneSlot} data-reading-pane="">
            {noMatch || !paneRow ? (
              <BlankPane text="Nothing to read here." />
            ) : paneRow.type === "fold" ? (
              <FoldPane
                key={paneRow.key}
                title={paneRow.title}
                sessions={paneRow.sessions}
                onGone={() => afterGone(paneRow.key)}
              />
            ) : (
              <ReadingPane
                key={paneRow.key}
                session={paneRow.session}
                project={(() => {
                  const p = projectOf(paneRow.session);
                  return p === null
                    ? null
                    : p
                      ? { name: p.name, ramp: p.color, surface: p.surface }
                      : undefined;
                })()}
                tab={tab}
                onTab={(t) => update({ tab: t })}
                openAll={openAll}
                onOpenAll={(o) => update({ openAll: o })}
                onOpenPage={openPage}
                onGone={() => afterGone(paneRow.key)}
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** One line of the tree: a group's heading, a session, or a fold of short sessions. */
function Line({
  id,
  item,
  top,
  selected,
  now,
  showProject,
  projectOf,
  query,
  onClick,
  onOpen,
  onToggle,
  menu,
}: {
  id: string;
  item: Item;
  top: number;
  selected: boolean;
  now: Date;
  showProject: boolean;
  projectOf(s: SessionRowView): ProjectSummary | null | undefined;
  query: string;
  onClick(): void;
  onOpen(): void;
  onToggle(): void;
  menu(): MenuEntry[];
}) {
  if (item.type === "group") {
    return (
      <div
        id={id}
        role="treeitem"
        aria-level={1}
        aria-expanded={item.open}
        aria-selected={selected}
        className={styles.group}
        style={{ top }}
        onClick={onClick}
      >
        <span className={styles.chevron} aria-hidden="true">
          <ChevronIcon />
        </span>
        {item.label}
        <span className={styles.num}>{item.count.toLocaleString()}</span>
      </div>
    );
  }
  if (item.type === "fold") {
    const first = item.sessions[0];
    return (
      <div
        id={id}
        role="treeitem"
        aria-level={2}
        aria-expanded={item.open}
        aria-selected={selected}
        className={styles.row}
        data-fold=""
        style={{ top }}
        onClick={onClick}
      >
        <span className={styles.chevron} aria-hidden="true">
          <ChevronIcon />
        </span>
        <span className={styles.rowTitle} data-quiet="">
          <Highlighted text={item.title} query={query} />
        </span>
        <span className={styles.rowMeta}>
          <span className={styles.num}>{first ? rowWhen(first.startedAt, now) : ""}</span>
        </span>
        <span className={styles.rowLine}>
          {`${item.sessions.length.toLocaleString()} short sessions`}
        </span>
      </div>
    );
  }
  const s = item.session;
  const status = sessionStatus(s);
  const p = projectOf(s);
  // A subagent sits under its session, so its model says more than the project they share. Any
  // other row names its model only when that is what the search found; the reader always does.
  const model = modelName(s.model);
  const showModel =
    !!model &&
    (!!item.depth ||
      (query !== "" && model.toLocaleLowerCase().includes(query.toLocaleLowerCase())));
  return (
    <div
      id={id}
      role="treeitem"
      aria-level={2 + (item.depth ?? (item.nested ? 1 : 0))}
      aria-expanded={item.open}
      aria-selected={selected}
      className={styles.row}
      data-nested={item.nested || undefined}
      data-session=""
      data-child={!!item.depth || undefined}
      style={{ top, paddingLeft: sessionInset(item.depth ?? (item.nested ? 1 : 0)) }}
      onClick={onClick}
      onDoubleClick={onOpen}
      {...contextMenu(menu)}
    >
      <Disclosure tree count={item.childCount ?? 0} open={!!item.open} toggle={onToggle} />
      <span className={styles.rowAgent}>
        <AgentGlyph client={s.client} />
      </span>
      <span className={styles.rowTitle} title={s.title}>
        <Highlighted text={s.title} query={query} />
      </span>
      <span className={styles.rowMeta}>
        <time className={styles.num} dateTime={s.startedAt}>
          {rowWhen(s.startedAt, now)}
        </time>
      </span>
      <span className={styles.rowLine}>
        {showModel && (
          <span className={styles.model} title={model}>
            <Highlighted text={model} query={query} />
          </span>
        )}
        {showProject && !item.depth && (
          <span className={styles.rowProject}>
            <ProjectIcon project={p ?? null} />
            <span>{p === null ? "About me" : (p?.name ?? "")}</span>
          </span>
        )}
        {!!item.childCount && (
          <span className={styles.count}>{subagentLabel(item.childCount)}</span>
        )}
        {status === "summarized" ? (
          <span className={styles.gist}>
            <Highlighted text={s.gist ?? ""} query={query} />
          </span>
        ) : (
          <span
            className={styles.state}
            data-status={status}
            hidden={!!item.childCount && status === "not_summarized"}
          >
            <span>{STATUS_LABEL[status]}</span>
          </span>
        )}
      </span>
    </div>
  );
}

/** The text with each match of the search marked, as text nodes (never markup from the data). */
function Highlighted({ text, query }: { text: string; query: string }) {
  if (query === "") return text;
  const lower = text.toLocaleLowerCase();
  const out: ReactNode[] = [];
  let from = 0;
  for (let at = lower.indexOf(query); at >= 0; at = lower.indexOf(query, from)) {
    if (at > from) out.push(text.slice(from, at));
    out.push(<mark key={at}>{text.slice(at, at + query.length)}</mark>);
    from = at + query.length;
  }
  out.push(text.slice(from));
  return out;
}
