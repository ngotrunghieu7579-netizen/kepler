import type { LinkView, Memory, MemoryListRow, ProjectSummary } from "@kepler/backend/protocol";
import {
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ActionMenu, groupByChoice } from "../components/ActionMenu";
import controls from "../components/controls.module.css";
import {
  ArchiveIcon,
  ChevronIcon,
  ClearIcon,
  ClockIcon,
  ConnectIcon,
  DocIcon,
  EditIcon,
  FilterIcon,
  LinkIcon,
  MemoryIcon,
  MemoryKindIcon,
  PinIcon,
  SearchIcon,
  SessionsIcon,
  SummariesIcon,
} from "../components/icons";
import { contextMenu } from "../components/native";
import { PaneToggle } from "../components/PaneToggle";
import { ProjectIcon } from "../components/ProjectIcon";
import { PaneSplitter } from "../components/ResizeHandle";
import { SearchInput } from "../components/SearchInput";
import {
  clampSize,
  fitSize,
  useElementWidth,
  useStoredOpen,
  useStoredSize,
} from "../components/sizes";
import { useContentChange } from "../components/useContentChange";
import { SortMenu } from "../components/ViewOptions";
import { agentKey, sameAgent } from "../data/agents";
import { useMemoryMenu } from "../data/memory-menu";
import { useMemories, useMemory, useProjects, useSearch } from "../data/queries";
import { FailedWhy } from "../panel/FailedWhy";
import { BY, FAILED, formatDay, KIND, linkLabel, WHO } from "../panel/labels";
import { projectStarIndex } from "../space/galaxy/stellar";
import { panelOpen, useAppState } from "../state/app-state";
import { ABOUT_ME } from "./BulkBar";
import { MemoryBody } from "./docs/MemoryBody";
import { rangeIds, rankHits, type SortKey, sortMemories } from "./list-model";
import styles from "./MemoryBrowser.module.css";
import { useProjectValue } from "./project/ProjectBrowser";
import { useBulkWork } from "./useBulkWork";

/**
 * The Records pane: a scoped memory browser in three panes. The views of one project (or About me)
 * on the left (the briefing's pinned memories, every record, a kind, Archived), the records of the
 * chosen view in the middle (grouped by kind), and the chosen memory on the right. Arrow keys move
 * inside a pane and between panes; Enter or Edit opens the memory in the reading panel, where it
 * is edited with history; `/` searches (keywords and meaning, bodies included).
 *
 * It has no page of its own: it fills the flex container it is put in (a project's Knowledge tab),
 * and shows nothing from outside its scope. `project` is a project id or ABOUT_ME; `ids` narrows
 * it to those memories, archived ones included (the Archived view shows them).
 *
 * Several memories can be ticked (Ctrl-click, Shift-click, Space, Shift-arrows, Ctrl+A) and acted
 * on at once from the bulk bar: move, pin, archive, merge two, and in Archived restore or delete
 * forever. The list sorts, and narrows by who saved a memory and to pinned ones.
 */

type ReaderProject = ProjectSummary & { starIndex: number };
type Kind = Memory["kind"];
type Place =
  | { type: "briefing" }
  | { type: "all" }
  | { type: "kind"; kind: Kind }
  | { type: "archived" };
type PaneName = "nav" | "list" | "read";

const KINDS: Kind[] = ["preference", "decision", "fact", "event", "note", "session_summary"];
// Claude Code and Claude Desktop are one source, Claude (kept under "claude-code").
const SOURCES = (Object.keys(WHO) as MemoryListRow["source"][]).filter((s) => agentKey(s) === s);
const SORTS: { value: SortKey; label: string }[] = [
  { value: "changed", label: "Last changed" },
  { value: "created", label: "Created" },
  { value: "title", label: "Title" },
  { value: "relevance", label: "Relevance" },
];
const NONE: ReadonlySet<string> = new Set();
const placeKey = (p: Place) => (p.type === "kind" ? `k:${p.kind}` : p.type);

/** Default widths of the places and memories panes, and how far each edge may be dragged. */
const NAV = { start: 240, min: 150, max: 360 };
const LIST = { start: 380, min: 300, compact: 268, max: 640 };
/** The memory pane always keeps at least this much. */
const READ_MIN = 300;
/** Where nothing has laid the browser out yet (tests), it is taken to be this wide. */
const UNMEASURED = 1200;

/**
 * How the browser's panes share its width. "three": places, memories and the memory. "two": the
 * memory is read in the reading panel (it is open, or there is no room for a reader). "one": the
 * places stack above the memories, so the memories keep at least LIST.min.
 */
export type ListLayout =
  | { columns: "three"; nav: number; list: number }
  | { columns: "two"; nav: number }
  | { columns: "one" };

export function listLayout(
  width: number,
  navStored: number | null,
  listStored: number | null,
  panelOpen: boolean,
  showPlaces = true,
): ListLayout {
  // When only a few pixels are missing, shorten the default rail before losing the reader.
  // A deliberately resized rail keeps the user's width.
  const roomForNav = width - READ_MIN - LIST.min;
  const defaultNav = !panelOpen && roomForNav >= 204 ? Math.min(roomForNav, NAV.start) : NAV.start;
  const wanted = !showPlaces ? 0 : clampSize(navStored ?? defaultNav, NAV.min, NAV.max);
  // At the default minimum there must still be room to drag toward a wider reader.
  const minimum = clampSize(listStored ?? LIST.min, LIST.compact, LIST.min);
  if (!panelOpen && width - wanted - READ_MIN >= minimum) {
    const nav = wanted;
    const list = fitSize(
      listStored ?? LIST.start,
      LIST.compact,
      Math.min(LIST.max, width - nav - READ_MIN),
    );
    return { columns: "three", nav, list };
  }
  if (!showPlaces) return { columns: "two", nav: 0 };
  // The places give up their extra width before the memories lose their column.
  const nav = Math.min(wanted, width - LIST.min);
  if (nav >= NAV.min) return { columns: "two", nav };
  return { columns: "one" };
}

/** Search answers at most this many hits (the host's cap, documents and sessions included). */
const SEARCH_LIMIT = 50;
// Bound the DOM and bulk selection even when the scope includes a long import.
const PAGE_SIZE = 200;

/** Lower case without accents, so "ca phe" finds "cà phê" while the search hasn't answered. */
const fold = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/đ/g, "d");

interface NavItem {
  place: Place;
  label: string;
  count: number;
  icon?: ReactNode;
}

export interface MemoryBrowserProps {
  /** A project's id, or ABOUT_ME for the memories that belong to no project. */
  project: string;
  /** Only these memories, archived ones included. Left out: every memory of the project. */
  ids?: readonly string[];
  section?: string;
}

/** One scope at a time: another project starts a fresh browser (its query, ticks and view). */
export function MemoryBrowser({ project, ids, section }: MemoryBrowserProps) {
  return <RecordsPane key={project} project={project} ids={ids} section={section} />;
}

function RecordsPane({ project, ids, section }: MemoryBrowserProps) {
  const [state, dispatch] = useAppState();
  const aboutMe = project === ABOUT_ME;
  // The host narrows to the project; the checks below keep the scope whatever it answers.
  const scope = aboutMe ? null : project;
  const active = useMemories({ project: scope });
  const archived = useMemories({ archived: true, project: scope });
  const projects = useProjects(false);

  // The ids as a set that only changes when its members do (a caller's new array is no change).
  const idKey = ids ? ids.join("\n") : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: idKey stands for the ids' contents
  const idSet = useMemo(() => (ids ? new Set(ids) : null), [idKey]);
  const inScope = useMemo(
    () => (m: MemoryListRow) =>
      (aboutMe ? m.projectId === null : m.projectId === project) &&
      (idSet === null || idSet.has(m.id)),
    [aboutMe, project, idSet],
  );

  const [place, setPlaceNow] = useState<Place>({ type: "all" });
  // Once a view is chosen (by hand or by key), nothing moves the person to another.
  const placeChosen = useRef(false);
  const setPlace = (next: Place) => {
    placeChosen.current = true;
    setPlaceNow(next);
  };
  const [query, setQuery] = useProjectValue(project, "records.query", "");
  const [chosen, setChosen] = useState<string | null>(null);
  const [sortChoice, setSortChoice] = useState<SortKey | null>(null);
  const [source, setSource] = useState<MemoryListRow["source"] | "">("");
  const [pinnedOnly, setPinnedOnly] = useState(false);
  // The ticked memories, by id, and where a Shift range starts.
  const [ticked, setTicked] = useState<ReadonlySet<string>>(NONE);
  const anchor = useRef<string | null>(null);
  const [focusPane, setFocusPane] = useState<PaneName>("list");

  const [navStored, setNav, resetNav] = useStoredSize("list.places");
  const [listStored, setList, resetList] = useStoredSize("list.memories");
  const [browser, setBrowser] = useState<HTMLDivElement | null>(null);
  const width = useElementWidth(browser) ?? UNMEASURED;
  const [placesOverride, setPlaces] = useState<boolean>();
  const places = placesOverride ?? (width >= 1040 || navStored !== null || focusPane === "nav");
  const [preview, setPreview] = useStoredOpen("list.preview");
  const roomy = listLayout(width, navStored, listStored, panelOpen(state), places);
  const layout = preview ? roomy : listLayout(width, navStored, listStored, true, places);
  // The reader stepped aside (the panel opened, the sheet narrowed): the keys go back to the list.
  const readerShown = layout.columns === "three";
  useEffect(() => {
    if (!readerShown && focusPane === "read") setFocusPane("list");
  }, [readerShown, focusPane]);
  const navW = layout.columns === "one" ? 0 : layout.nav;
  const listW = layout.columns === "three" ? layout.list : 0;
  const columns =
    layout.columns === "three"
      ? `${navW}px ${listW}px minmax(0, 1fr)`
      : layout.columns === "two"
        ? `${navW}px minmax(0, 1fr)`
        : "minmax(0, 1fr)";

  const rows = useMemo(() => (active.data ?? []).filter(inScope), [active.data, inScope]);
  const archivedRows = useMemo(
    () => (archived.data ?? []).filter(inScope),
    [archived.data, inScope],
  );
  const projectList = projects.data ?? [];

  // A section made only of archived memories opens on them, not on an empty "All records".
  const archivedOnly = idSet !== null && rows.length === 0 && archivedRows.length > 0;
  useEffect(() => {
    if (archivedOnly && !placeChosen.current) setPlaceNow({ type: "archived" });
  }, [archivedOnly]);
  const projectById = useMemo(
    () =>
      new Map<string, ReaderProject>(
        projectList.map((p, i) => [p.id, { ...p, starIndex: projectStarIndex(i) }]),
      ),
    [projectList],
  );

  const groups = useMemo(() => {
    const count = (test: (m: MemoryListRow) => boolean) => rows.filter(test).length;
    const navGroups: { heading: string | null; items: NavItem[] }[] = [
      {
        heading: null,
        items: [
          {
            place: { type: "briefing" },
            label: "Always in the briefing",
            count: count((m) => m.pinned),
            icon: <PinIcon />,
          },
          {
            place: { type: "all" },
            label: "All records",
            count: rows.length,
            icon: <MemoryIcon />,
          },
        ],
      },
      {
        heading: "Kinds",
        items: KINDS.map((k) => ({
          place: { type: "kind", kind: k } as Place,
          label: KIND[k],
          count: count((m) => m.kind === k),
          icon: <MemoryKindIcon kind={k} />,
        })).filter((i) => i.count > 0),
      },
      {
        heading: null,
        items: [
          {
            place: { type: "archived" },
            label: "Archived",
            count: archivedRows.length,
            icon: <ArchiveIcon />,
          },
        ],
      },
    ];
    return navGroups;
  }, [rows, archivedRows]);
  const navItems = groups.flatMap((g) => g.items);
  // A place that is no longer in the list (its kind emptied, its project archived) keeps a name.
  const placeLabel =
    navItems.find((i) => placeKey(i.place) === placeKey(place))?.label ??
    (place.type === "kind" ? KIND[place.kind] : "Records");

  const searching = query.trim() !== "";
  // Keyword and meaning search, the same as Ctrl+K, over memories only (documents and sessions
  // would take places in its 50). Until it answers for what is typed, a plain word match stands
  // in. In Archived the word match is the search: the host's ranks would favour active memories,
  // which that place doesn't show (UI-12, UI-13).
  const archivedPlace = place.type === "archived";
  const hits = useSearch(archivedPlace ? "" : query, {
    limit: SEARCH_LIMIT,
    section: section ?? "all",
    include_superseded: true,
    kinds: KINDS,
    ...(aboutMe ? {} : { project }),
  });
  const ranks = useMemo(
    () => (searching && hits.data && !hits.stale ? rankHits(hits.data) : null),
    [searching, hits.data, hits.stale],
  );
  // The search gives the best 50: past that, the list says it shows the first ones only.
  const capped = ranks !== null && (hits.data?.length ?? 0) >= SEARCH_LIMIT;
  // Typing a query sorts by relevance until a sort is chosen; with no query it isn't offered.
  const sort: SortKey = searching
    ? (sortChoice ?? "relevance")
    : sortChoice && sortChoice !== "relevance"
      ? sortChoice
      : "changed";
  const shown = useMemo(() => {
    const pool = (place.type === "archived" ? archivedRows : rows).filter(
      (m) => (source === "" || sameAgent(m.source, source)) && (!pinnedOnly || m.pinned),
    );
    if (searching) {
      if (ranks)
        return sortMemories(
          pool.filter((m) => ranks.has(m.id)),
          sort,
          ranks,
        );
      const words = fold(query).trim().split(/\s+/).filter(Boolean);
      const found = pool.filter((m) =>
        words.every((w) => fold(`${m.title} ${m.snippet}`).includes(w)),
      );
      return sortMemories(found, sort === "relevance" ? "changed" : sort);
    }
    const inPlace = pool.filter((m) => {
      switch (place.type) {
        case "briefing":
          return m.pinned;
        case "kind":
          return m.kind === place.kind;
        default:
          return true;
      }
    });
    return sortMemories(inPlace, sort);
  }, [place, rows, archivedRows, query, searching, ranks, sort, source, pinnedOnly]);

  // Records are grouped by kind; a search is one list, so its best match stays first.
  const groupsByKind = useMemo(() => {
    if (searching) {
      return shown.length ? [{ key: "matches", label: "Matches", rows: shown }] : [];
    }
    const map = new Map<string, { label: string; rows: MemoryListRow[] }>();
    for (const m of shown) {
      if (!map.has(m.kind)) map.set(m.kind, { label: KIND[m.kind], rows: [] });
      map.get(m.kind)?.rows.push(m);
    }
    return [...map.entries()]
      .sort(([a], [b]) => KINDS.indexOf(a as Kind) - KINDS.indexOf(b as Kind))
      .map(([key, s]) => ({ key, ...s }));
  }, [shown, searching]);
  const pageKey = JSON.stringify([section, placeKey(place), query, source, pinnedOnly, sort]);
  const [cursor, setCursor] = useState({ key: pageKey, page: 0 });
  const pages = Math.ceil(shown.length / PAGE_SIZE);
  const page = cursor.key === pageKey ? Math.max(0, Math.min(pages - 1, cursor.page)) : 0;
  const start = page * PAGE_SIZE;
  const sections = useMemo(() => {
    let at = 0;
    return groupsByKind.flatMap((g) => {
      const from = at;
      at += g.rows.length;
      return at <= start || from >= start + PAGE_SIZE
        ? []
        : [{ ...g, rows: g.rows.slice(Math.max(0, start - from), start + PAGE_SIZE - from) }];
    });
  }, [groupsByKind, start]);
  const ordered = useMemo(() => sections.flatMap((s) => s.rows), [sections]);

  // ---- Ticking several ----
  // Only what is shown can be acted on: a memory filtered out is never changed by accident.
  const tickedRows = useMemo(() => ordered.filter((m) => ticked.has(m.id)), [ordered, ticked]);
  const clearTicks = () => {
    anchor.current = null;
    setTicked(NONE);
  };
  const toggleTick = (id: string) => {
    anchor.current = id;
    const next = new Set(ticked);
    if (!next.delete(id)) next.add(id);
    setTicked(next);
  };
  const tickRange = (id: string) => {
    const from = anchor.current ?? chosen ?? id;
    anchor.current = from;
    setTicked(new Set([...ticked, ...rangeIds(ordered, from, id)]));
  };
  // Another place is another list: what was ticked there is let go.
  const placeKeyNow = JSON.stringify([placeKey(place), section, page]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the place is what says it is a different list
  useEffect(() => {
    anchor.current = null;
    setTicked(NONE);
  }, [placeKeyNow]);
  const inArchived = place.type === "archived";
  const work = useBulkWork({
    chosen: tickedRows,
    archived: inArchived,
    projects: projectList,
    clear: clearTicks,
  });

  const memoryMenu = useMemoryMenu();

  // The chosen memory stays chosen while it is shown; otherwise the first one is.
  useEffect(() => {
    if (!ordered.some((m) => m.id === chosen)) setChosen(ordered[0]?.id ?? null);
  }, [ordered, chosen]);

  const navPane = useRef<HTMLDivElement>(null);
  const listPane = useRef<HTMLDivElement>(null);
  const readPane = useRef<HTMLElement>(null);
  // What takes the focus in each pane: the listbox itself, not the scrolling pane around it, so
  // the pane can hold the search field and the tools without them being "options".
  const navBox = useRef<HTMLDivElement>(null);
  const listBox = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  // Each option has an id, and each listbox names its selected one (aria-activedescendant): DOM
  // focus stays on the listbox, and a screen reader hears the option the arrows reach (C-I1).
  const uid = useId();
  const optionId = (part: string, key: string) =>
    `${uid}-${part}-${key.replace(/[^A-Za-z0-9_-]/g, (c) => `_${c.charCodeAt(0)}`)}`;
  const activePlace =
    !searching && navItems.some((i) => placeKey(i.place) === placeKey(place))
      ? optionId("place", placeKey(place))
      : undefined;
  const activeMemory =
    chosen && ordered.some((m) => m.id === chosen) ? optionId("m", chosen) : undefined;
  // A click on an option never leaves DOM focus on it (it would keep a ring the arrows leave
  // behind): the mouse-down is stopped, and the click focuses the listbox.
  const keepOnBox = (e: React.MouseEvent) => e.preventDefault();

  const moveTo = (pane: PaneName) => {
    setFocusPane(pane);
    (pane === "nav" ? navBox : pane === "list" ? listBox : readPane).current?.focus({
      preventScroll: true,
    });
  };
  const open = (id: string | null, intent?: "edit") => {
    if (id) dispatch({ type: "selectMemory", id, intent });
  };

  useEffect(() => {
    if (!chosen) return;
    const rowEl = [...(listPane.current?.querySelectorAll<HTMLElement>("[data-id]") ?? [])].find(
      (el) => el.dataset.id === chosen,
    );
    rowEl?.scrollIntoView?.({ block: "nearest" });
  }, [chosen]);

  const turnPage = (delta: number) => {
    const next = page + delta;
    if (next < 0 || next >= pages) return;
    clearTicks();
    setCursor({ key: pageKey, page: next });
    if (listPane.current) listPane.current.scrollTop = 0;
    moveTo("list");
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    // A dialog or a control inside the panes keeps its own keys.
    const target = e.target as HTMLElement;
    if (target.closest("select, button:not([role='option']), [role='dialog']")) return;
    if (focusPane === "list" && document.activeElement !== search.current) {
      if (pages > 1 && (e.key === "PageDown" || e.key === "PageUp")) {
        e.preventDefault();
        turnPage(e.key === "PageDown" ? 1 : -1);
        return;
      }
      const row = ordered.find((m) => m.id === chosen);
      if (e.key === "Escape" && tickedRows.length > 0) {
        e.preventDefault();
        e.stopPropagation();
        clearTicks();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
        e.preventDefault();
        setTicked(new Set(ordered.map((m) => m.id)));
        return;
      }
      if (e.key === " " && row) {
        e.preventDefault();
        toggleTick(row.id);
        return;
      }
      if (e.key === "Delete" && row && inArchived) {
        e.preventDefault();
        work.askDelete(tickedRows.length > 0 ? [...tickedRows] : [row]);
        return;
      }
      if (e.shiftKey && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
        e.preventDefault();
        const at = ordered.findIndex((m) => m.id === chosen);
        const next =
          ordered[Math.min(ordered.length - 1, Math.max(0, at + (e.key === "ArrowDown" ? 1 : -1)))];
        if (!next) return;
        if (anchor.current === null && row) anchor.current = row.id;
        const from = anchor.current ?? next.id;
        setTicked(new Set(rangeIds(ordered, from, next.id)));
        setChosen(next.id);
        return;
      }
    }
    if (e.key === "/" && document.activeElement !== search.current) {
      e.preventDefault();
      search.current?.focus();
      return;
    }
    const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
    if (focusPane === "nav" && step) {
      e.preventDefault();
      const at = navItems.findIndex((i) => placeKey(i.place) === placeKey(place));
      const next = navItems[Math.min(navItems.length - 1, Math.max(0, at + step))];
      if (next) setPlace(next.place);
    } else if (focusPane === "list" && step) {
      e.preventDefault();
      const at = ordered.findIndex((m) => m.id === chosen);
      const next = ordered[Math.min(ordered.length - 1, Math.max(0, at + step))];
      if (next) {
        // A plain move starts any later Shift range from here.
        anchor.current = next.id;
        setChosen(next.id);
      }
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      // The reader is only a stop while it is on screen (three columns).
      if (focusPane === "nav") moveTo("list");
      else if (layout.columns === "three") moveTo("read");
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      if (focusPane === "list" && !places) {
        setPlaces(true);
        requestAnimationFrame(() => moveTo("nav"));
      } else moveTo(focusPane === "read" ? "list" : "nav");
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (focusPane === "nav") moveTo("list");
      else open(chosen);
    }
  };

  return (
    <section className={styles.records} aria-label="Records">
      <div className={styles.toolbar}>
        <PaneToggle
          name="Record views"
          side="left"
          open={places}
          toggle={(next) => {
            setPlaces(next);
            if (!next) setFocusPane("list");
          }}
        />
        <label className={styles.search}>
          <SearchIcon />
          <SearchInput
            arrows
            layout="group"
            ref={search}
            type="search"
            placeholder="Search records"
            value={query}
            onValue={setQuery}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" || e.key === "Enter") {
                e.preventDefault();
                moveTo("list");
                return;
              }
              // Esc clears the field first; with it empty, Esc is the window's again.
              if (e.key === "Escape" && query !== "") {
                e.stopPropagation();
                setQuery("");
              }
            }}
            aria-label="Search records"
          />
          {!searching && <kbd data-shortcut="">/</kbd>}
        </label>
        {roomy.columns === "three" && (
          <PaneToggle name="Memory preview" open={preview} toggle={setPreview} />
        )}
      </div>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the keys move between the three panes, each of which is focusable */}
      <div
        ref={setBrowser}
        className={styles.browser}
        // With the reading panel open, or no room for a reader, the memory is read in the panel;
        // with less room still, the places stack above the memories (listLayout).
        data-columns={layout.columns}
        style={
          {
            "--nav-w": `${navW}px`,
            "--list-w": `${listW}px`,
            gridTemplateColumns: columns,
          } as CSSProperties
        }
        onKeyDown={onKeyDown}
      >
        {places && (
          <>
            <div ref={navPane} className={styles.nav} data-active={focusPane === "nav"}>
              <div
                ref={navBox}
                className={styles.box}
                role="listbox"
                aria-label="Views"
                aria-activedescendant={activePlace}
                tabIndex={0}
                onFocus={() => setFocusPane("nav")}
              >
                {groups.map((g, i) => (
                  <div
                    key={g.heading ?? i}
                    className={styles.navGroup}
                    {...(g.heading
                      ? { role: "group", "aria-label": g.heading }
                      : { role: "presentation" })}
                  >
                    {g.heading && (
                      <div className={styles.navHeading} aria-hidden="true">
                        {g.heading}
                      </div>
                    )}
                    {g.items.map((item) => {
                      const selected = !searching && placeKey(item.place) === placeKey(place);
                      return (
                        <button
                          key={placeKey(item.place)}
                          id={optionId("place", placeKey(item.place))}
                          type="button"
                          role="option"
                          aria-selected={selected}
                          tabIndex={-1}
                          className={styles.navItem}
                          onMouseDown={keepOnBox}
                          onClick={() => {
                            setQuery("");
                            setPlace(item.place);
                            moveTo("nav");
                          }}
                        >
                          <span className={styles.navIcon}>{item.icon}</span>
                          <span className={styles.navLabel}>{item.label}</span>
                          <span className={styles.count}>{item.count}</span>
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>
            <PaneSplitter
              pane={navPane}
              width={navW}
              min={NAV.min}
              max={Math.min(
                NAV.max,
                layout.columns === "three" ? width - READ_MIN - listW : width - LIST.min,
              )}
              onChange={setNav}
              onReset={resetNav}
              label="Resize the views"
              className={styles.navSplitter}
            />
          </>
        )}
        <div
          ref={listPane}
          style={!places ? { gridColumn: 2 } : undefined}
          className={styles.list}
          data-active={focusPane === "list"}
        >
          <header className={styles.listHeader}>
            <div className={styles.listToolbar}>
              <div className={styles.listTitle}>
                <h2>{searching ? `Matching “${query.trim()}”` : placeLabel}</h2>
                <span className={styles.count}>{shown.length}</span>
              </div>
              <ActionMenu
                name="Memory filters"
                icon={<FilterIcon />}
                active={!!source || pinnedOnly}
                entries={[
                  groupByChoice("Saved by", <ConnectIcon />, source, setSource, [
                    { value: "", label: "Anyone" },
                    ...SOURCES.map((o) => ({ value: o, label: WHO[o] })),
                  ]),
                  {
                    label: "Pinned only",
                    icon: <PinIcon />,
                    checked: pinnedOnly,
                    run: () => setPinnedOnly(!pinnedOnly),
                  },
                  ...(source || pinnedOnly
                    ? [
                        {
                          label: "Clear filters",
                          icon: <ClearIcon />,
                          separator: true,
                          run: () => {
                            setSource("");
                            setPinnedOnly(false);
                          },
                        },
                      ]
                    : []),
                ]}
              />
              <SortMenu
                name="Sort by"
                value={sort}
                change={setSortChoice}
                options={SORTS.filter((o) => o.value !== "relevance" || searching)}
              />
            </div>
            {(source || pinnedOnly) && (
              <div className={styles.listTools}>
                {source && (
                  <button
                    className={controls.secondary}
                    type="button"
                    onClick={() => setSource("")}
                  >
                    Saved by {WHO[source]} <ClearIcon />
                  </button>
                )}
                {pinnedOnly && (
                  <button
                    type="button"
                    className={controls.secondary}
                    onClick={() => setPinnedOnly(false)}
                  >
                    <PinIcon />
                    Pinned only
                    <ClearIcon />
                  </button>
                )}
              </div>
            )}
            {pages > 1 && (
              <div className={styles.listTools}>
                <button
                  type="button"
                  className={controls.button}
                  disabled={page === 0}
                  onClick={() => turnPage(-1)}
                >
                  Previous
                </button>
                <span className={styles.count} aria-live="polite">
                  {start + 1}–{start + ordered.length} / {shown.length}
                </span>
                <button
                  type="button"
                  className={controls.button}
                  disabled={page + 1 >= pages}
                  onClick={() => turnPage(1)}
                >
                  Next
                </button>
              </div>
            )}
            {work.note}
            {capped && (
              <p className={styles.capped}>
                {`First ${SEARCH_LIMIT} shown. Add a word to narrow.`}
              </p>
            )}
          </header>
          {ordered.length === 0 && (
            <p className={styles.empty}>
              {searching
                ? "Nothing matches. Try fewer words."
                : source !== "" || pinnedOnly
                  ? "No match. Clear a filter."
                  : place.type === "briefing"
                    ? "Nothing pinned. Pin a memory to keep it in the briefing."
                    : "No records here yet."}
            </p>
          )}
          <div
            ref={listBox}
            className={styles.box}
            role="listbox"
            aria-label={searching ? "Search results" : placeLabel}
            aria-activedescendant={activeMemory}
            tabIndex={0}
            onFocus={() => setFocusPane("list")}
          >
            {sections.map((s) => (
              // biome-ignore lint/a11y/useSemanticElements: a listbox's groups are role=group; a fieldset would bring its own box
              <div key={s.key} className={styles.group} role="group" aria-label={s.label}>
                <div className={styles.groupHeading} aria-hidden="true">
                  {s.label}
                  <span className={styles.count}>{s.rows.length}</span>
                </div>
                {s.rows.map((m) => (
                  <button
                    key={m.id}
                    id={optionId("m", m.id)}
                    data-id={m.id}
                    type="button"
                    role="option"
                    aria-selected={m.id === chosen}
                    aria-checked={ticked.has(m.id)}
                    tabIndex={-1}
                    className={styles.row}
                    data-ticking={tickedRows.length > 0 ? "" : undefined}
                    onMouseDown={keepOnBox}
                    onClick={(e) => {
                      // Ctrl or Cmd ticks one, Shift ticks a range; a plain click chooses it.
                      if (e.ctrlKey || e.metaKey) toggleTick(m.id);
                      else if (e.shiftKey) tickRange(m.id);
                      else anchor.current = m.id;
                      setChosen(m.id);
                      moveTo("list");
                      // With no reader beside the list, the memory opens in the reading panel.
                      if (layout.columns !== "three" && !e.ctrlKey && !e.metaKey && !e.shiftKey)
                        open(m.id);
                    }}
                    onDoubleClick={() => open(m.id)}
                    {...contextMenu(() => {
                      setChosen(m.id);
                      moveTo("list");
                      return inArchived
                        ? [
                            { label: "Open", run: () => open(m.id) },
                            { label: "Restore", separator: true, run: () => work.restore([m]) },
                            { label: "Delete forever…", run: () => work.askDelete([m]) },
                          ]
                        : memoryMenu(m);
                    })}
                  >
                    <span className={styles.rowTitle}>
                      <span
                        className={styles.tick}
                        aria-hidden="true"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (e.shiftKey) tickRange(m.id);
                          else toggleTick(m.id);
                          setChosen(m.id);
                          moveTo("list");
                        }}
                      >
                        <svg
                          viewBox="0 0 12 12"
                          width="10"
                          height="10"
                          fill="none"
                          aria-hidden="true"
                        >
                          <path d="M2.5 6.2 5 8.6l4.5-5" stroke="currentColor" strokeWidth="1.6" />
                        </svg>
                      </span>
                      {m.pinned && (
                        <span
                          className={styles.pin}
                          role="img"
                          aria-label="Always in the briefing"
                        />
                      )}
                      <span className={styles.rowTitleText}>{m.title}</span>
                    </span>
                    <span className={styles.rowSnippet}>{m.snippet}</span>
                    {(m.failedWhy || searching) && (
                      <span className={styles.tag}>{m.failedWhy ? FAILED : KIND[m.kind]}</span>
                    )}
                  </button>
                ))}
              </div>
            ))}
          </div>
        </div>
        <PaneSplitter
          pane={listPane}
          width={listW}
          min={LIST.compact}
          max={Math.min(LIST.max, width - READ_MIN - navW)}
          onChange={setList}
          onReset={resetList}
          label="Resize the record list"
          className={styles.listSplitter}
        />
        <MemoryPane
          ref={readPane}
          id={chosen}
          active={focusPane === "read"}
          onFocus={() => setFocusPane("read")}
          projectById={projectById}
          onEdit={() => open(chosen, "edit")}
          archived={inArchived}
          busy={work.busy}
          onRestore={() => {
            const row = ordered.find((m) => m.id === chosen);
            if (row) work.restore([row]);
          }}
          onDelete={() => {
            const row = ordered.find((m) => m.id === chosen);
            if (row) work.askDelete([row]);
          }}
        />
        {tickedRows.length > 0 && work.bar}
      </div>
      {work.dialogs}
    </section>
  );
}

function MemoryPane({
  ref,
  id,
  active,
  onFocus,
  projectById,
  onEdit,
  archived,
  busy,
  onRestore,
  onDelete,
}: {
  ref: RefObject<HTMLElement | null>;
  id: string | null;
  active: boolean;
  onFocus: () => void;
  projectById: Map<string, ReaderProject>;
  onEdit: () => void;
  /** An archived memory is restored or deleted forever here, not edited. */
  archived: boolean;
  busy: boolean;
  onRestore: () => void;
  onDelete: () => void;
}) {
  useContentChange(ref, id);
  // Keep keyboard focus on the reader, but start each new memory at its title.
  useLayoutEffect(() => {
    if (ref.current && id) ref.current.scrollTop = 0;
  }, [ref, id]);
  const detail = useMemory(id);
  const memory = detail.data?.memory;
  const project = memory?.projectId ? projectById.get(memory.projectId) : undefined;
  const links = detail.data?.links ?? [];
  const owner =
    project?.name ?? detail.data?.project?.name ?? (memory?.projectId ? "Project" : "About me");
  return (
    <article
      ref={ref}
      className={`${styles.read} ${styles.reader}`}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the memory pane is the third stop of the arrow keys
      tabIndex={0}
      aria-label="Memory"
      data-active={active}
      onFocus={onFocus}
    >
      {memory ? (
        <>
          <header className={styles.readerHeader}>
            <div className={styles.location}>
              {project ? (
                <ProjectIcon project={project} />
              ) : memory.projectId ? (
                <ArchiveIcon />
              ) : (
                <ProjectIcon project={null} />
              )}
              <span title={owner}>{owner}</span>
            </div>
            {archived ? (
              <div className={styles.readActions}>
                <button
                  type="button"
                  className={controls.secondary}
                  disabled={busy}
                  onClick={onRestore}
                >
                  Restore
                </button>
                <button
                  type="button"
                  className={controls.secondary}
                  disabled={busy}
                  onClick={onDelete}
                >
                  Delete forever
                </button>
              </div>
            ) : (
              <button type="button" className={controls.secondary} onClick={onEdit}>
                <EditIcon /> Edit
              </button>
            )}
          </header>
          <div className={styles.page}>
            <div className={styles.context}>
              <span>
                <MemoryKindIcon kind={memory.kind} /> {KIND[memory.kind]}
              </span>
              {memory.failedWhy && <span>{FAILED}</span>}
              <span>
                {memory.pinned ? <PinIcon /> : <SummariesIcon />}
                {memory.pinned ? "Always in the briefing" : "Briefing when relevant"}
              </span>
            </div>
            <h2 className={styles.headline}>{memory.title}</h2>
            {memory.failedWhy && <FailedWhy why={memory.failedWhy} />}
            <MemoryBody body={memory.body} className={styles.prose} />
            <dl className={styles.byline}>
              <div>
                <dt>
                  <ClockIcon />
                  Saved by
                </dt>
                <dd>
                  {BY[memory.source] ?? memory.source},{" "}
                  <time dateTime={memory.createdAt}>{formatDay(memory.createdAt)}</time>
                </dd>
              </div>
              {memory.updatedAt !== memory.createdAt && (
                <div>
                  <dt>Changed</dt>
                  <dd>
                    <time dateTime={memory.updatedAt}>{formatDay(memory.updatedAt)}</time>
                  </dd>
                </div>
              )}
            </dl>
            {links.length > 0 && <Connections links={links} projectById={projectById} />}
          </div>
        </>
      ) : (
        <p className={styles.empty}>
          {!id
            ? "Choose a memory."
            : detail.isError
              ? "Couldn't open this memory. Choose it again to retry."
              : "Opening…"}
        </p>
      )}
    </article>
  );
}

/**
 * A memory's links. A linked memory may belong to another project than the one browsed, so where
 * each one lives comes from all the memory rows, fetched only once there is a link to name.
 */
function Connections({
  links,
  projectById,
}: {
  links: LinkView[];
  projectById: Map<string, ReaderProject>;
}) {
  const [, dispatch] = useAppState();
  const everything = useMemories({});
  const destinations = useMemo(() => {
    const ids = new Set(links.filter((l) => l.type === "memory").map((l) => l.id));
    return new Map(
      ids.size
        ? (everything.data ?? []).filter((row) => ids.has(row.id)).map((row) => [row.id, row])
        : [],
    );
  }, [everything.data, links]);
  function openLink(link: LinkView) {
    if (link.type === "memory") dispatch({ type: "selectMemory", id: link.id });
    if (link.type === "session")
      dispatch({ type: "openSheet", sheet: "sessions", target: link.id });
  }
  return (
    <section className={styles.connections} aria-label="Links">
      <h3>
        <LinkIcon /> Links <span className={styles.count}>{links.length}</span>
      </h3>
      <ul>
        {links.map((link) => {
          const row = link.type === "memory" ? destinations.get(link.id) : undefined;
          const target = row?.projectId ? projectById.get(row.projectId) : undefined;
          const location = row ? (target?.name ?? (row.projectId ? "Project" : "About me")) : null;
          const relation = linkLabel(link);
          const content = (
            <>
              {target ? (
                <ProjectIcon project={target} />
              ) : row?.projectId === null ? (
                <ProjectIcon project={null} />
              ) : link.type === "session" ? (
                <SessionsIcon />
              ) : link.type === "document" ? (
                <DocIcon />
              ) : (
                <MemoryIcon />
              )}
              <span className={styles.destination}>
                <span>{link.title}</span>
                {location && <small>{location}</small>}
              </span>
              <span className={styles.relation}>{relation}</span>
            </>
          );
          return (
            <li key={`${link.type}-${link.id}-${link.kind}-${link.direction}`}>
              {link.type === "document" ? (
                <div className={styles.connection}>{content}</div>
              ) : (
                <button
                  type="button"
                  className={styles.connection}
                  aria-label={[link.title, location, relation].filter(Boolean).join(", ")}
                  onClick={() => openLink(link)}
                >
                  {content}
                  <ChevronIcon />
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
