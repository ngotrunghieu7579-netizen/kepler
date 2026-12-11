import type { Memory, MemoryListRow, ProjectSummary } from "@kepler/backend/protocol";
import {
  type CSSProperties,
  type ReactNode,
  type Ref,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import controls from "../components/controls.module.css";
import { SearchIcon } from "../components/icons";
import { PaneSplitter } from "../components/ResizeHandle";
import { clampSize, fitSize, useElementWidth, useStoredSize } from "../components/sizes";
import { useMemories, useMemory, useProjects, useSearch } from "../data/queries";
import { BY, KIND, WHO } from "../panel/labels";
import { panelOpen, useAppState } from "../state/app-state";
import { ABOUT_ME } from "./BulkBar";
import { MemoryBody } from "./docs/MemoryBody";
import { rangeIds, rankHits, type SortKey, sortMemories } from "./list-model";
import styles from "./MemoryBrowser.module.css";
import { PlanetSwatch } from "./PlanetSwatch";
import { SheetFrame } from "./SheetFrame";
import { useBulkWork } from "./useBulkWork";

/**
 * The List sheet: a memory browser in three panes. Places and kinds on the left, the memories of
 * the chosen place in the middle (grouped by kind in a place, by place elsewhere), and the chosen
 * memory on the right. Arrow keys move inside a pane and between panes; Enter or Edit opens the
 * memory in the reading panel, where it is edited with history; `/` searches.
 *
 * Several memories can be ticked (Ctrl-click, Shift-click, Space, Shift-arrows, Ctrl+A) and acted
 * on at once from the bulk bar: move, pin, archive, merge two, and in Archived restore or delete
 * forever. The list sorts, and narrows by who saved a memory and to pinned ones.
 */

type Kind = Memory["kind"];
type Place =
  | { type: "briefing" }
  | { type: "all" }
  | { type: "about" }
  | { type: "project"; id: string }
  | { type: "kind"; kind: Kind }
  | { type: "archived" };
type PaneName = "nav" | "list" | "read";

const KINDS: Kind[] = ["preference", "decision", "fact", "event", "note", "session_summary"];
const SOURCES = Object.keys(WHO) as MemoryListRow["source"][];
const SORTS: { value: SortKey; label: string }[] = [
  { value: "changed", label: "Last changed" },
  { value: "created", label: "Created" },
  { value: "title", label: "Title" },
  { value: "relevance", label: "Relevance" },
];
const NONE: ReadonlySet<string> = new Set();
const placeKey = (p: Place) =>
  p.type === "project" ? `p:${p.id}` : p.type === "kind" ? `k:${p.kind}` : p.type;

/** Default widths of the places and memories panes, and how far each edge may be dragged. */
const NAV = { start: 240, min: 150, max: 360 };
const LIST = { start: 380, min: 300, max: 640 };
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
): ListLayout {
  const wanted = clampSize(navStored ?? NAV.start, NAV.min, NAV.max);
  if (!panelOpen && width - wanted - READ_MIN >= LIST.min) {
    const nav = wanted;
    const list = fitSize(
      listStored ?? LIST.start,
      LIST.min,
      Math.min(LIST.max, width - nav - READ_MIN),
    );
    return { columns: "three", nav, list };
  }
  // The places give up their extra width before the memories lose their column.
  const nav = Math.min(wanted, width - LIST.min);
  if (nav >= NAV.min) return { columns: "two", nav };
  return { columns: "one" };
}

/** Search answers at most this many hits (the host's cap, documents and sessions included). */
const SEARCH_LIMIT = 50;

/** Lower case without accents, so "ca phe" finds "cà phê" while the search hasn't answered. */
const fold = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/đ/g, "d");

const shortDay = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
function whenSaved(iso: string): string {
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
  if (days < 1) return "Today";
  if (days < 2) return "Yesterday";
  if (days < 7) return `${days} days ago`;
  return shortDay.format(new Date(iso));
}

/** "Today" and "Yesterday" go mid-sentence in lower case; a date keeps its month's capital. */
const inSentence = (when: string): string =>
  when === "Today" || when === "Yesterday" ? when.toLowerCase() : when;

function placeFromTarget(target: string | undefined): Place {
  if (target === "archived") return { type: "archived" };
  if (target === "all") return { type: "all" };
  if (target === ABOUT_ME) return { type: "about" };
  if (target) return { type: "project", id: target };
  return { type: "briefing" };
}

interface NavItem {
  place: Place;
  label: string;
  count: number;
  icon?: ReactNode;
}

export function MemoryBrowser() {
  const [state, dispatch] = useAppState();
  const { sheet, sheetTarget, sheetSeq } = state;
  const active = useMemories({});
  const archived = useMemories({ archived: true });
  const projects = useProjects(false);

  const [place, setPlace] = useState<Place>(() => placeFromTarget(sheetTarget));
  // The palette or the Projects sheet can point the open sheet somewhere else, the same place
  // again included (`sheetSeq`).
  // biome-ignore lint/correctness/useExhaustiveDependencies: sheetSeq is the trigger
  useEffect(() => {
    if (sheetTarget) setPlace(placeFromTarget(sheetTarget));
  }, [sheetTarget, sheetSeq]);
  const [query, setQuery] = useState("");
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
  const layout = listLayout(width, navStored, listStored, panelOpen(state));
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

  const rows = active.data ?? [];
  const projectList = projects.data ?? [];
  const projectById = useMemo(
    () => new Map<string, ProjectSummary>(projectList.map((p) => [p.id, p])),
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
            label: "In every briefing",
            count: count((m) => m.pinned),
          },
          { place: { type: "all" }, label: "All memories", count: rows.length },
        ],
      },
      {
        heading: "Places",
        items: [
          {
            place: { type: "about" },
            label: "About me",
            count: count((m) => m.projectId === null),
            icon: <PlanetSwatch ramp="sun" size={12} />,
          },
          ...projectList.map((p) => ({
            place: { type: "project", id: p.id } as Place,
            label: p.name,
            count: count((m) => m.projectId === p.id),
            icon: <PlanetSwatch ramp={p.color} size={12} />,
          })),
        ],
      },
      {
        heading: "Kinds",
        items: KINDS.map((k) => ({
          place: { type: "kind", kind: k } as Place,
          label: KIND[k],
          count: count((m) => m.kind === k),
        })).filter((i) => i.count > 0),
      },
      {
        heading: null,
        items: [
          { place: { type: "archived" }, label: "Archived", count: archived.data?.length ?? 0 },
        ],
      },
    ];
    return navGroups;
  }, [rows, projectList, archived.data]);
  const navItems = groups.flatMap((g) => g.items);
  // A place that is no longer in the list (its kind emptied, its project archived) keeps a name.
  const placeLabel =
    navItems.find((i) => placeKey(i.place) === placeKey(place))?.label ??
    (place.type === "kind"
      ? KIND[place.kind]
      : place.type === "project"
        ? "This project"
        : "Memories");

  const searching = query.trim() !== "";
  // Keyword and meaning search, the same as Ctrl+K, over memories only (documents and sessions
  // would take places in its 50). Until it answers for what is typed, a plain word match stands
  // in. In Archived the word match is the search: the host's ranks would favour active memories,
  // which that place doesn't show (UI-12, UI-13).
  const archivedPlace = place.type === "archived";
  const hits = useSearch(archivedPlace ? "" : query, { limit: SEARCH_LIMIT, kinds: KINDS });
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
    const pool = (place.type === "archived" ? (archived.data ?? []) : rows).filter(
      (m) => (source === "" || m.source === source) && (!pinnedOnly || m.pinned),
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
        case "about":
          return m.projectId === null;
        case "project":
          return m.projectId === place.id;
        case "kind":
          return m.kind === place.kind;
        default:
          return true;
      }
    });
    return sortMemories(inPlace, sort);
  }, [place, rows, archived.data, query, searching, ranks, sort, source, pinnedOnly]);

  // In a place, memories are grouped by kind; everywhere else, by place.
  const byKind = !searching && (place.type === "project" || place.type === "about");
  const sections = useMemo(() => {
    const order: string[] = byKind ? KINDS : ["about", ...projectList.map((p) => p.id)];
    const map = new Map<string, { label: string; icon?: ReactNode; rows: MemoryListRow[] }>();
    for (const m of shown) {
      const key = byKind ? m.kind : (m.projectId ?? "about");
      if (!map.has(key)) {
        const project = m.projectId ? projectById.get(m.projectId) : undefined;
        map.set(key, {
          label: byKind ? KIND[m.kind] : (project?.name ?? "About me"),
          icon: byKind ? undefined : <PlanetSwatch ramp={project?.color ?? "sun"} size={10} />,
          rows: [],
        });
      }
      map.get(key)?.rows.push(m);
    }
    return [...map.entries()]
      .sort(([a], [b]) => order.indexOf(a) - order.indexOf(b))
      .map(([key, s]) => ({ key, ...s }));
  }, [shown, byKind, projectList, projectById]);
  const ordered = sections.flatMap((s) => s.rows);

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
  const placeKeyNow = placeKey(place);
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
    listBox.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (!chosen) return;
    const rowEl = [...(listPane.current?.querySelectorAll<HTMLElement>("[data-id]") ?? [])].find(
      (el) => el.dataset.id === chosen,
    );
    rowEl?.scrollIntoView?.({ block: "nearest" });
  }, [chosen]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    // While the sheet folds away it is still on screen for a moment: its keys are no longer live.
    if (sheet !== "list") return;
    // A dialog or a control inside the panes keeps its own keys.
    const target = e.target as HTMLElement;
    if (target.closest("select, button:not([role='option']), [role='dialog']")) return;
    if (focusPane === "list" && document.activeElement !== search.current) {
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
    if (document.activeElement === search.current) {
      if (e.key === "ArrowDown" || e.key === "Enter") {
        e.preventDefault();
        moveTo("list");
      }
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
      moveTo(focusPane === "read" ? "list" : "nav");
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (focusPane === "nav") moveTo("list");
      else open(chosen);
    }
  };

  return (
    <SheetFrame title="Memories" wide>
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
        <div ref={navPane} className={styles.nav} data-active={focusPane === "nav"}>
          <label className={styles.search}>
            <SearchIcon />
            <input
              ref={search}
              type="search"
              placeholder="Search memories"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                // Esc clears the field first; with it empty, Esc is the window's again.
                if (e.key === "Escape" && query !== "") {
                  e.stopPropagation();
                  setQuery("");
                }
              }}
              aria-label="Search memories"
              onFocus={() => setFocusPane("nav")}
            />
            {!searching && <kbd>/</kbd>}
          </label>
          <div
            ref={navBox}
            className={styles.box}
            role="listbox"
            aria-label="Places"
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
          label="Resize the places"
          className={styles.navSplitter}
        />
        <div ref={listPane} className={styles.list} data-active={focusPane === "list"}>
          <header className={styles.listHeader}>
            {tickedRows.length > 0 ? (
              work.bar
            ) : (
              <div className={styles.listTitle}>
                <h2>{searching ? `Matching “${query.trim()}”` : placeLabel}</h2>
                <span className={styles.count}>{shown.length}</span>
              </div>
            )}
            <div className={styles.listTools}>
              <select
                className={`${controls.select} ${styles.tool}`}
                aria-label="Sort by"
                value={sort}
                onChange={(e) => setSortChoice(e.target.value as SortKey)}
              >
                {SORTS.filter((o) => o.value !== "relevance" || searching).map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
              <select
                className={`${controls.select} ${styles.tool}`}
                aria-label="Saved by"
                value={source}
                onChange={(e) => setSource(e.target.value as typeof source)}
              >
                <option value="">Anyone</option>
                {SOURCES.map((o) => (
                  <option key={o} value={o}>
                    {WHO[o]}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className={`${controls.button} ${styles.tool} ${styles.toggle}`}
                aria-pressed={pinnedOnly}
                onClick={() => setPinnedOnly((on) => !on)}
              >
                Pinned only
              </button>
            </div>
            {work.note}
            {capped && (
              <p className={styles.capped}>
                {`The best ${SEARCH_LIMIT} matches. Add a word to find the others.`}
              </p>
            )}
          </header>
          {ordered.length === 0 && (
            <p className={styles.empty}>
              {searching
                ? "Nothing matches. Try fewer words."
                : source !== "" || pinnedOnly
                  ? "No memories here match these filters."
                  : place.type === "briefing"
                    ? "Nothing is pinned yet. Pin a memory and Claude reads it at the start of every session."
                    : "No memories here yet."}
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
                  {s.icon}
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
                    }}
                    onDoubleClick={() => open(m.id)}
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
                        <span className={styles.pin} role="img" aria-label="In every briefing" />
                      )}
                      <span className={styles.rowTitleText}>{m.title}</span>
                    </span>
                    <span className={styles.rowSnippet}>{m.snippet}</span>
                    {!byKind && <span className={styles.tag}>{KIND[m.kind]}</span>}
                  </button>
                ))}
              </div>
            ))}
          </div>
        </div>
        <PaneSplitter
          pane={listPane}
          width={listW}
          min={LIST.min}
          max={Math.min(LIST.max, width - READ_MIN - navW)}
          onChange={setList}
          onReset={resetList}
          label="Resize the memory list"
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
      </div>
      {work.dialogs}
    </SheetFrame>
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
  ref: Ref<HTMLElement>;
  id: string | null;
  active: boolean;
  onFocus: () => void;
  projectById: Map<string, ProjectSummary>;
  onEdit: () => void;
  /** An archived memory is restored or deleted forever here, not edited. */
  archived: boolean;
  busy: boolean;
  onRestore: () => void;
  onDelete: () => void;
}) {
  const detail = useMemory(id);
  const memory = detail.data?.memory;
  const project = memory?.projectId ? projectById.get(memory.projectId) : undefined;
  const links = detail.data?.links.length ?? 0;
  return (
    <article
      ref={ref}
      className={styles.read}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the memory pane is the third stop of the arrow keys
      tabIndex={0}
      aria-label="Memory"
      data-active={active}
      onFocus={onFocus}
    >
      {memory ? (
        <>
          <div className={styles.readTop}>
            <span className={styles.where}>
              <PlanetSwatch ramp={project?.color ?? "sun"} size={10} />
              {project?.name ?? "About me"}
            </span>
            {archived ? (
              <span className={styles.readActions}>
                <button type="button" className={styles.edit} disabled={busy} onClick={onRestore}>
                  Restore
                </button>
                <button type="button" className={styles.edit} disabled={busy} onClick={onDelete}>
                  Delete forever
                </button>
              </span>
            ) : (
              <button type="button" className={styles.edit} onClick={onEdit}>
                Edit
              </button>
            )}
          </div>
          <h2 className={styles.readTitle}>{memory.title}</h2>
          <div className={styles.body}>
            <MemoryBody body={memory.body} />
          </div>
          <dl className={styles.facts}>
            <dt>Kind</dt>
            <dd>{KIND[memory.kind]}</dd>
            <dt>Saved by</dt>
            <dd>
              {BY[memory.source] ?? memory.source}, {inSentence(whenSaved(memory.createdAt))}
            </dd>
            {memory.updatedAt !== memory.createdAt && (
              <>
                <dt>Changed</dt>
                <dd>{whenSaved(memory.updatedAt)}</dd>
              </>
            )}
            <dt>Briefing</dt>
            <dd>{memory.pinned ? "Goes into every briefing" : "Only when it's relevant"}</dd>
          </dl>
          {links > 0 && (
            <p className={styles.linksNote}>
              {links} linked {links === 1 ? "memory" : "memories"}
            </p>
          )}
        </>
      ) : (
        <p className={styles.empty}>
          {!id
            ? "Choose a memory to read it here."
            : detail.isError
              ? "Couldn't open this memory. Choose it again to retry."
              : "Opening…"}
        </p>
      )}
    </article>
  );
}
