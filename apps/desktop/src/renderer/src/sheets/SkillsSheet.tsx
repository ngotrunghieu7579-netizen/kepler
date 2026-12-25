import type { ConnectClient, SkillDetail, SkillEntry } from "@kepler/backend/protocol";
import { useQueryClient } from "@tanstack/react-query";
import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ConfirmDialog } from "../components/ConfirmDialog";
import controls from "../components/controls.module.css";
import {
  AllSkillsIcon,
  ArchiveIcon,
  BackIcon,
  ChevronIcon,
  ChosenIcon,
  ClockIcon,
  CopiesIcon,
  GoneIcon,
  MoreIcon,
  OwnSkillsIcon,
  PluginIcon,
  RescanIcon,
  RestoreIcon,
  SearchIcon,
  SkillCategoryIcon,
  SortedIcon,
  TrashIcon,
} from "../components/icons";
import { PaneToggle } from "../components/PaneToggle";
import { PaneSplitter } from "../components/ResizeHandle";
import { ListGlide, SelectionGlide } from "../components/SelectionGlide";
import { fitSize, useElementWidth, useStoredOpen, useStoredSize } from "../components/sizes";
import { useContentChange } from "../components/useContentChange";
import { SortMenu } from "../components/ViewOptions";
import { currentPlatform } from "../data/platform";
import { keys, useSessions, useSkill, useSkillSearch, useSkills } from "../data/queries";
import { useUndo } from "../data/undo";
import { rpc } from "../host";
import { errorSentence } from "../rpc";
import { useBackStep } from "../shell/back-steps";
import { reducedMotion } from "../shell/useLinger";
import { useMenuPresence } from "../shell/useMenuPresence";
import { useAppState } from "../state/app-state";
import lb from "./MemoryBrowser.module.css";
import { SheetFrame } from "./SheetFrame";
import styles from "./SkillsSheet.module.css";
import { AgentGlyph } from "./sessions/AgentGlyph";
import {
  AGENT_NAME,
  ago,
  CATEGORIES,
  CATEGORY_LABEL,
  type DiffLine,
  dayTime,
  folderOf,
  groupSkills,
  inPlace,
  lineDiff,
  type MdBlock,
  matchRanges,
  type Place,
  parseInline,
  parseMarkdown,
  placeKey,
  placeLabel,
  pluginsOf,
  readingView,
  SKILL_AGENTS,
  SORTED_BY,
  splitHits,
  UNSORTED,
} from "./skills/model";
import { type SharedSkill, SkillSharing, SyncMark, useSkillSharing } from "./skills/SkillSharing";

/**
 * The Skills sheet: the skills every coding agent has installed, sorted by what they do. Places |
 * skills | the skill, like the List sheet. With the skill's pane closed (or no room for it), a
 * chosen skill opens over the list and Back returns to it. The places pane folds to icons when dragged narrow
 * (or with Ctrl+B); both splitters remember their place. Only Skill sync writes to personal folders.
 * archive, restore and Delete forever change Kepler's copy, never a file.
 */

/** Pane widths: the places fold to RAIL below SNAP; the skill keeps READ_MIN. */
const NAV = { start: 212, min: 165, max: 340 };
const RAIL = 60;
const SNAP = 150;
const LIST = { start: 300, min: 280, max: 620 };
const READ_MIN = 300;
/** The skill sits beside the list from this width; under it, a skill opens over the list. */
const BESIDE = 700;
const UNMEASURED = 1200;
const FOLD_KEY = "kepler.skills.folded";

type Tab = "overview" | "file" | "history";

export function SkillsSheet() {
  const skillsQuery = useSkills();
  const sharing = useSkillSharing();
  const shared = (s: SkillEntry | null) =>
    s && !s.namespace && !s.removed ? sharing.byName.get(s.name) : undefined;
  const skills = skillsQuery.data ?? [];
  const [place, setPlace] = useState<Place>({ type: "all" });
  const [query, setQuery] = useState("");
  const [showWeak, setShowWeak] = useState(false);
  const [{ sheetTarget }] = useAppState();
  const [chosen, setChosen] = useState<string | null>(sheetTarget ?? null);
  /** Read over the list, while the skill has no pane of its own. */
  const [reading, setReading] = useState(!!sheetTarget);
  const [agent, setAgent] = useState("");
  const [order, setOrder] = useState("used");
  const sessions = useSessions().data;
  const usage = useMemo(() => {
    const counts = new Map<string, number>();
    for (const row of sessions ?? [])
      for (const used of row.skills ?? []) {
        if (used.skillId) counts.set(used.skillId, (counts.get(used.skillId) ?? 0) + 1);
      }
    return counts;
  }, [sessions]);
  useEffect(() => {
    if (sheetTarget) {
      setChosen(sheetTarget);
      setReading(true);
      setQuery("");
      setAgent("");
      setPlace({ type: "all" });
    }
  }, [sheetTarget]);
  const [tab, setTab] = useState<Tab>("overview");
  const [scanning, setScanning] = useState(false);
  const [scannedAt, setScannedAt] = useState(() => new Date().toISOString());
  const [confirm, setConfirm] = useState<SkillEntry | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const shownMenu = useMenuPresence(menu);
  // On Mac a closing menu is still there when the next one opens. Each opening is its own menu,
  // so it grows from its own trigger and gives focus back to it.
  const opening = useRef<{ menu: MenuState | null; count: number }>({ menu: null, count: 0 });
  if (shownMenu && opening.current.menu !== shownMenu)
    opening.current = { menu: shownMenu, count: opening.current.count + 1 };
  const { push, notify } = useUndo();
  const client = useQueryClient();

  const search = useSkillSearch(query, place.type === "archived");
  const searching = query.trim() !== "";
  const hits = useMemo(() => splitHits(search.data ?? []), [search.data]);
  const byId = useMemo(() => new Map(skills.map((s) => [s.id, s])), [skills]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new search starts folded
  useEffect(() => setShowWeak(false), [query]);

  const matches: SkillEntry[] = useMemo(() => {
    if (!searching) return skills.filter((s) => inPlace(s, place));
    const ids = (showWeak ? [...hits.close, ...hits.weak] : hits.close).map((h) => h.id);
    return ids.map((id) => byId.get(id)).filter((s): s is SkillEntry => !!s && inPlace(s, place));
  }, [searching, skills, place, hits, showWeak, byId]);
  const shown = useMemo(() => {
    const filtered = matches.filter((s) => !agent || s.agents.includes(agent));
    if (searching || order === "category") return filtered;
    return filtered.sort(
      (a, b) =>
        (order === "used"
          ? (usage.get(b.id) ?? 0) - (usage.get(a.id) ?? 0)
          : order === "changed"
            ? b.updatedAt.localeCompare(a.updatedAt)
            : 0) || a.name.localeCompare(b.name),
    );
  }, [agent, matches, order, searching, usage]);
  const groups = useMemo(
    () =>
      searching || order !== "category"
        ? [{ key: "hits", kind: "category" as const, label: "", items: shown }]
        : groupSkills(shown, place),
    [searching, shown, place, order],
  );
  const ordered = useMemo(() => groups.flatMap((g) => g.items), [groups]);

  // The chosen skill stays chosen while it is in view; otherwise the first one is.
  const current =
    chosen && ordered.some((s) => s.id === chosen) ? chosen : (ordered[0]?.id ?? null);
  const entry = current ? (byId.get(current) ?? null) : null;
  const detail = useSkill(current).data ?? null;

  // ---- Pane sizes ----
  const [browser, setBrowser] = useState<HTMLDivElement | null>(null);
  const width = useElementWidth(browser) ?? UNMEASURED;
  const [folded, setFoldedState] = useState(() => localStorage.getItem(FOLD_KEY) === "1");
  const [folding, setFolding] = useState(false);
  const [preview, setPreview] = useStoredOpen("skills.preview");
  const beside = preview && width >= BESIDE;
  const solo = !beside && reading && entry !== null;
  /** No room for the places' names: they show as icons whatever was chosen. */
  const tight = width < (beside ? 800 : 560);
  const setFolded = (f: boolean, animate = false) => {
    setFolding(animate && !tight && !reducedMotion());
    localStorage.setItem(FOLD_KEY, f ? "1" : "0");
    setFoldedState(f);
  };
  const [navStored, setNav, resetNav] = useStoredSize("skills.places");
  const [listStored, setList, resetList] = useStoredSize("skills.list");
  // The places may grow until the list and the skill are at their narrowest; the list gives way.
  const navMax = Math.max(NAV.min, Math.min(NAV.max, width - LIST.min - (beside ? READ_MIN : 0)));
  const navW = folded || tight ? RAIL : fitSize(navStored ?? NAV.start, NAV.min, navMax);
  const listMax = Math.max(LIST.min, Math.min(LIST.max, width - navW - READ_MIN));
  const listW = beside
    ? fitSize(
        listStored ?? Math.max(LIST.start, Math.round((width - navW) * 0.4)),
        LIST.min,
        listMax,
      )
    : width - navW;
  const navPane = useRef<HTMLElement>(null);
  const listPane = useRef<HTMLElement>(null);

  const choose = (id: string) => {
    if (id !== current) {
      setChosen(id);
      if (tab === "history") setTab("file");
    }
  };

  const backToList = () => {
    setReading(false);
    requestAnimationFrame(() => {
      const row = listPane.current?.querySelector<HTMLElement>('[aria-selected="true"]');
      row?.focus();
      row?.scrollIntoView?.({ block: "nearest" });
    });
  };

  // ---- Actions (each one through the back end) ----
  const refreshSkills = () => {
    void client.invalidateQueries({ queryKey: keys.skills() });
    void client.invalidateQueries({ queryKey: ["skill"] });
    void client.invalidateQueries({ queryKey: keys.skillStats() });
  };
  const fail = (error: unknown) => notify(errorSentence(error));
  const neighbour = (id: string) => {
    const i = ordered.findIndex((s) => s.id === id);
    return (ordered[i + 1] ?? ordered[i - 1])?.id ?? null;
  };

  const setCategory = async (s: SkillEntry, id: string | null) => {
    try {
      await rpc.call(
        "setSkillCategory",
        id ? { skill: s.id, category: id } : { skill: s.id, clear: true },
      );
      refreshSkills();
      notify(id ? `Moved to ${CATEGORY_LABEL[id]}` : "Memento will sort it again");
    } catch (error) {
      fail(error);
    }
  };
  const archive = async (s: SkillEntry) => {
    try {
      const next = neighbour(s.id);
      await rpc.call("archiveSkill", { id: s.id });
      refreshSkills();
      if (next) setChosen(next);
      push({
        label: `Archived ${s.name}`,
        undo: async () => {
          await rpc.call("restoreSkill", { id: s.id });
          refreshSkills();
        },
      });
    } catch (error) {
      fail(error);
    }
  };
  const restore = async (s: SkillEntry) => {
    try {
      await rpc.call("restoreSkill", { id: s.id });
      refreshSkills();
      notify(`Restored ${s.name}`);
    } catch (error) {
      fail(error);
    }
  };
  const deleteForever = async (s: SkillEntry) => {
    try {
      const next = neighbour(s.id);
      await rpc.call("deleteSkillForever", { id: s.id });
      setConfirm(null);
      refreshSkills();
      if (next) setChosen(next);
      notify(`Deleted ${s.name}`);
    } catch (error) {
      setConfirm(null);
      fail(error);
    }
  };
  const openFolder = async (d: SkillDetail | null) => {
    const install = d?.installs.find((i) => i.sameText && !i.missingState) ?? d?.installs[0];
    if (!install) return;
    try {
      await window.kepler.openFolder(folderOf(install.path));
    } catch (error) {
      fail(error);
    }
  };
  const copy = async (text: string, said: string) => {
    try {
      await navigator.clipboard.writeText(text);
      notify(said);
    } catch {
      notify("Couldn't copy.");
    }
  };
  const rescan = async () => {
    if (scanning) return;
    setScanning(true);
    try {
      const r = await rpc.call("resyncSkills", {});
      setScannedAt(new Date().toISOString());
      refreshSkills();
      const changed = r.created + r.textChanged + r.removed + r.renamed + r.restored;
      notify(changed ? `${changed} change${changed === 1 ? "" : "s"} found` : "Up to date");
    } catch (error) {
      fail(error);
    } finally {
      setScanning(false);
    }
  };

  const categoryItems = (s: SkillEntry): MenuItem[] => [
    ...CATEGORIES.map(([id, label]) => ({
      label,
      icon: <SkillCategoryIcon id={id} size={14} />,
      checked: s.category === id,
      run: () => void setCategory(s, id),
    })),
    "sep" as const,
    {
      label: "Let Memento sort it",
      icon: <SortedIcon size={14} />,
      disabled: s.categorySource !== "user",
      run: () => void setCategory(s, null),
    },
  ];
  const moreItems = (s: SkillEntry, d: SkillDetail | null): MenuItem[] => [
    ...(s.removed
      ? []
      : [
          {
            label: "Open folder",
            icon: <OwnSkillsIcon size={14} />,
            run: () => void openFolder(d),
          },
        ]),
    { label: "Copy name", icon: <CopiesIcon />, run: () => void copy(s.ref, `Copied ${s.ref}`) },
    "sep" as const,
    s.archived
      ? { label: "Restore", icon: <RestoreIcon />, run: () => void restore(s) }
      : { label: "Archive", icon: <ArchiveIcon />, run: () => void archive(s) },
    ...(s.removed
      ? [
          {
            label: "Delete forever…",
            icon: <TrashIcon />,
            danger: true,
            run: () => setConfirm(s),
          },
        ]
      : []),
  ];

  // ---- Keys ----
  const searchBox = useRef<HTMLInputElement>(null);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const typing = e.target instanceof HTMLInputElement;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b") {
      e.preventDefault();
      setFolded(!folded, true);
    } else if (e.key === "/" && !typing) {
      e.preventDefault();
      if (folded) setFolded(false, true);
      requestAnimationFrame(() => searchBox.current?.focus());
    }
  };
  const onListKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = ordered.findIndex((s) => s.id === current);
    let next: number | null = null;
    if (e.key === "ArrowDown") next = Math.min(ordered.length - 1, at + 1);
    else if (e.key === "ArrowUp") next = Math.max(0, at - 1);
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = ordered.length - 1;
    else if (e.key === "Delete" && entry && !entry.archived) {
      e.preventDefault();
      void archive(entry);
      return;
    } else if ((e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) && entry) {
      e.preventDefault();
      const row = listPane.current?.querySelector<HTMLElement>(
        `[data-id="${CSS.escape(entry.id)}"]`,
      );
      const r = row?.getBoundingClientRect();
      if (r)
        setMenu({
          items: moreItems(entry, detail),
          x: r.left + 24,
          y: r.bottom - 4,
        });
      return;
    } else return;
    e.preventDefault();
    const s = ordered[next];
    if (s) {
      choose(s.id);
      requestAnimationFrame(() => {
        const row = listPane.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(s.id)}"]`);
        row?.focus();
        row?.scrollIntoView({ block: "nearest" });
      });
    }
  };

  const heading = searching ? "Results" : placeLabel(place);

  return (
    <SheetFrame
      title="Skills"
      wide
      actions={
        <>
          <label className={styles.search}>
            <SearchIcon />
            <input
              ref={searchBox}
              type="search"
              placeholder="Search skills"
              aria-label="Search skills"
              autoComplete="off"
              spellCheck={false}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && query) {
                  e.stopPropagation();
                  setQuery("");
                }
              }}
            />
            <kbd>/</kbd>
          </label>

          <SkillSharing status={sharing.status} loadError={sharing.error} />
          <span className={styles.scanned}>Scanned {ago(scannedAt)}</span>
          <button
            type="button"
            className={[controls.icon, scanning && styles.spinning].filter(Boolean).join(" ")}
            aria-label="Rescan agent folders"
            title="Rescan agent folders"
            aria-busy={scanning || undefined}
            onClick={() => void rescan()}
          >
            <RescanIcon size={14} />
          </button>
        </>
      }
    >
      <div className={styles.filters}>
        {["", ...SKILL_AGENTS].map((a) => (
          <button type="button" key={a} aria-pressed={agent === a} onClick={() => setAgent(a)}>
            {a && <SkillAgentMark agent={a} />}
            {a ? AGENT_NAME[a] : "All agents"}
          </button>
        ))}
        <SelectionGlide />
        <span className={styles.spacer} />
        {!tight && (
          <PaneToggle
            name="Skill categories"
            side="left"
            open={!folded}
            toggle={(show) => setFolded(!show, true)}
          />
        )}
        {width >= BESIDE && (
          <PaneToggle
            name="Skill preview"
            open={preview}
            toggle={(show) => {
              setReading(false);
              setPreview(show);
            }}
          />
        )}
        <SortMenu
          name="Sort skills"
          value={order}
          change={setOrder}
          options={[
            { value: "used", label: "Most used" },
            { value: "changed", label: "Recently changed" },
            { value: "name", label: "Name" },
            { value: "category", label: "Category" },
          ]}
        />
      </div>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the keys move between the panes, each of which is focusable */}
      <div
        ref={setBrowser}
        className={`${lb.browser} ${styles.browser}`}
        data-folding={folding || undefined}
        onTransitionEnd={(event) => {
          if (
            event.target === event.currentTarget &&
            event.propertyName === "grid-template-columns"
          )
            setFolding(false);
        }}
        style={
          {
            "--nav-w": `${navW}px`,
            "--list-w": `${listW}px`,
            gridTemplateColumns: beside
              ? `${navW}px ${listW}px minmax(0, 1fr)`
              : `${navW}px minmax(0, 1fr)`,
          } as CSSProperties
        }
        onKeyDown={onKeyDown}
      >
        <Places
          paneRef={navPane}
          skills={skills}
          place={place}
          folded={folded || tight}
          onPlace={(p) => {
            setReading(false);
            setPlace(p);
            setChosen(null);
          }}
        />
        {!tight && (
          <PaneSplitter
            pane={navPane}
            width={navW}
            min={RAIL}
            max={navMax}
            onChange={(px) => {
              if (px < SNAP) {
                if (!folded) setFolded(true);
              } else {
                if (folded) setFolded(false);
                setNav(Math.max(NAV.min, px));
              }
            }}
            onReset={() => {
              setFolded(false);
              resetNav();
            }}
            label="Resize the places"
            className={lb.navSplitter}
          />
        )}
        <section
          ref={listPane}
          className={`${lb.list} ${styles.list}`}
          aria-label="Skills"
          hidden={solo}
        >
          <header className={lb.listHeader}>
            <div className={lb.listTitle}>
              <h2>{heading}</h2>
              <span className={lb.count}>{shown.length.toLocaleString()}</span>
            </div>
          </header>
          <div
            role="listbox"
            aria-label={heading}
            className={lb.box}
            tabIndex={ordered.length && current ? -1 : 0}
            onKeyDown={onListKey}
          >
            {skillsQuery.isPending ? (
              <p className={lb.empty}>Loading…</p>
            ) : ordered.length === 0 ? (
              <Empty
                searching={searching}
                query={query}
                weak={hits.weak.length}
                place={place}
                onClear={() => setQuery("")}
              />
            ) : (
              groups.map((g) => (
                // biome-ignore lint/a11y/useSemanticElements: a group of options inside a listbox
                <div
                  key={g.key}
                  className={`${lb.group} ${styles.listGroup}`}
                  role="group"
                  aria-label={g.label || heading}
                >
                  {g.label && (
                    <div className={lb.groupHeading}>
                      {g.kind === "own" ? (
                        <OwnSkillsIcon size={13} />
                      ) : g.kind === "plugin" ? (
                        <PluginIcon size={13} />
                      ) : (
                        <SkillCategoryIcon id={g.key} size={13} />
                      )}
                      <span>{g.label}</span>
                      <span className={lb.count}>{g.items.length.toLocaleString()}</span>
                    </div>
                  )}
                  {g.items.map((s) => (
                    <SkillRow
                      key={s.id}
                      skill={s}
                      sync={shared(s)}
                      used={usage.get(s.id) ?? 0}
                      selected={s.id === current}
                      query={searching ? query : ""}
                      onChoose={() => {
                        choose(s.id);
                        setReading(true);
                      }}
                      onMenu={(x, y) => {
                        choose(s.id);
                        setMenu({ items: moreItems(s, s.id === current ? detail : null), x, y });
                      }}
                    />
                  ))}
                </div>
              ))
            )}
            {searching && hits.weak.length > 0 && !showWeak && (
              <button
                type="button"
                className={`${controls.button} ${styles.weaker}`}
                onClick={() => setShowWeak(true)}
              >
                {hits.weak.length} weaker match{hits.weak.length === 1 ? "" : "es"}
              </button>
            )}
            <ListGlide />
          </div>
        </section>
        {beside && (
          <PaneSplitter
            pane={listPane}
            width={listW}
            min={LIST.min}
            max={listMax}
            onChange={setList}
            onReset={resetList}
            label="Resize the skill list"
            className={lb.listSplitter}
          />
        )}
        {(beside || solo) && (
          <SkillPane
            entry={entry}
            sync={shared(entry)}
            detail={detail && detail.id === entry?.id ? detail : null}
            tab={tab}
            onTab={setTab}
            onBack={solo ? backToList : undefined}
            onCategoryMenu={(el) => entry && setMenu({ items: categoryItems(entry), anchor: el })}
            onMoreMenu={(el) =>
              entry && setMenu({ items: moreItems(entry, detail), anchor: el, align: "end" })
            }
            onOpenFolder={() => void openFolder(detail)}
            onRestore={() => entry && void restore(entry)}
            onCopy={copy}
          />
        )}
      </div>
      {shownMenu && (
        <Menu
          key={currentPlatform() === "darwin" ? opening.current.count : undefined}
          state={shownMenu}
          leaving={!menu}
          onClose={() => setMenu(null)}
        />
      )}
      {confirm && (
        <ConfirmDialog
          title={`Delete ${confirm.name} forever?`}
          destructive
          confirmLabel="Delete forever"
          onConfirm={() => void deleteForever(confirm)}
          onCancel={() => setConfirm(null)}
        >
          <p>
            Memento forgets its text and every version. No agent has it, so nothing on disk changes.
            This can't be undone.
          </p>
        </ConfirmDialog>
      )}
    </SheetFrame>
  );
}

// ---- Places ----

function Places({
  paneRef,
  skills,
  place,
  folded,
  onPlace,
}: {
  paneRef: React.RefObject<HTMLElement | null>;
  skills: SkillEntry[];
  place: Place;
  folded: boolean;
  onPlace: (p: Place) => void;
}) {
  const count = (p: Place) => skills.filter((s) => inPlace(s, p)).length;
  const plugins = pluginsOf(skills);
  const unsorted = count({ type: "category", id: UNSORTED });
  const tip = useFoldedTip(folded);
  const item = (p: Place, icon: ReactNode) => {
    const n = count(p);
    const label = placeLabel(p);
    const selected = placeKey(p) === placeKey(place);
    return (
      <button
        key={placeKey(p)}
        type="button"
        role="option"
        aria-selected={selected}
        aria-label={`${label}, ${n}`}
        data-tip={`${label}  ${n}`}
        className={[lb.navItem, styles.navRow, n === 0 && styles.muted].filter(Boolean).join(" ")}
        onClick={() => onPlace(p)}
      >
        <span className={lb.navIcon}>{icon}</span>
        <span className={`${lb.navLabel} ${styles.hideFolded}`}>{label}</span>
        <span className={`${lb.count} ${styles.hideFolded}`}>{n.toLocaleString()}</span>
      </button>
    );
  };
  return (
    <nav
      ref={paneRef}
      className={`${lb.nav} ${styles.places}`}
      aria-label="Skill places"
      data-folded={folded || undefined}
      {...tip.handlers}
    >
      <div role="listbox" aria-label="Places" className={lb.box} tabIndex={0}>
        <div className={`${lb.navGroup} ${styles.group}`}>
          {item({ type: "all" }, <AllSkillsIcon />)}
          {unsorted > 0 &&
            item({ type: "category", id: UNSORTED }, <SkillCategoryIcon id={UNSORTED} />)}
        </div>
        <div className={`${lb.navGroup} ${styles.group}`}>
          <div className={`${lb.navHeading} ${styles.hideFolded}`}>Categories</div>
          {CATEGORIES.map(([id]) => item({ type: "category", id }, <SkillCategoryIcon id={id} />))}
        </div>
        {plugins.length > 0 && (
          <div className={`${lb.navGroup} ${styles.group}`}>
            <div className={`${lb.navHeading} ${styles.hideFolded}`}>Plugins</div>
            {plugins.map((p) =>
              item(
                { type: "plugin", id: p },
                folded ? (
                  <span className={styles.initial}>{p[0]?.toUpperCase()}</span>
                ) : (
                  <PluginIcon />
                ),
              ),
            )}
          </div>
        )}
        <div className={`${lb.navGroup} ${styles.group}`}>
          {item({ type: "removed" }, <GoneIcon />)}
          {item({ type: "archived" }, <ArchiveIcon />)}
        </div>
        <ListGlide />
      </div>
      {tip.element}
    </nav>
  );
}

/** The folded places' tooltip: the first waits 400 ms, the next show at once, none animates. */
function useFoldedTip(folded: boolean) {
  const [shown, setShown] = useState<{ text: string; x: number; y: number } | null>(null);
  const warm = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    if (!folded) setShown(null);
  }, [folded]);
  useEffect(() => () => clearTimeout(timer.current), []);
  return {
    element: shown ? (
      <div className={styles.tip} role="tooltip" style={{ left: shown.x, top: shown.y }}>
        {shown.text}
      </div>
    ) : null,
    handlers: {
      onPointerOver: (e: React.PointerEvent<HTMLElement>) => {
        if (!folded) return;
        const target = (e.target as Element).closest<HTMLElement>("[data-tip]");
        if (!target) return;
        clearTimeout(timer.current);
        const show = () => {
          warm.current = true;
          const r = target.getBoundingClientRect();
          setShown({ text: target.dataset.tip ?? "", x: r.right + 8, y: r.top + r.height / 2 });
        };
        if (warm.current) show();
        else timer.current = setTimeout(show, 400);
      },
      onPointerOut: (e: React.PointerEvent<HTMLElement>) => {
        const to = e.relatedTarget as Element | null;
        if (to && (e.currentTarget as HTMLElement).contains(to) && to.closest("[data-tip]")) return;
        clearTimeout(timer.current);
        setShown(null);
      },
      onPointerLeave: () => {
        clearTimeout(timer.current);
        warm.current = false;
        setShown(null);
      },
    },
  };
}

function SkillAgentMark({ agent, size = 14 }: { agent: string; size?: number }) {
  if (agent === "shared") return <OwnSkillsIcon size={size} />;
  return <AgentGlyph client={agent as ConnectClient} size={size} />;
}

function AgentMarks({
  skill,
  sync,
  detail = false,
}: {
  skill: SkillEntry;
  sync?: SharedSkill;
  detail?: boolean;
}) {
  const agents = sync
    ? [...SKILL_AGENTS, ...skill.agents.filter((a) => !SKILL_AGENTS.some((id) => id === a))]
    : skill.agents;
  return agents.map((a) => {
    const name = AGENT_NAME[a] ?? a;
    const personal = sync && SKILL_AGENTS.some((id) => id === a);
    const missing = personal && !sync.present.includes(a);
    const stale = personal && sync.state === "pending" && !sync.matching.includes(a);
    const title = missing
      ? `Missing from ${name}`
      : stale
        ? `Out of date in ${name}`
        : `Installed in ${name}`;
    const Tag = detail ? "li" : "span";
    return (
      <Tag
        key={a}
        title={title}
        aria-label={title}
        className={styles.agentMark}
        data-pending={missing || stale || undefined}
      >
        <SkillAgentMark agent={a} size={13} />
        {detail && (missing ? `${name} missing` : stale ? `${name} out of date` : name)}
      </Tag>
    );
  });
}

// ---- The list ----

function Marked({ text, query }: { text: string; query: string }) {
  const ranges = matchRanges(text, query);
  if (!ranges.length) return <>{text}</>;
  const out: ReactNode[] = [];
  let at = 0;
  for (const [a, b] of ranges) {
    if (a > at) out.push(text.slice(at, a));
    out.push(
      <mark key={a} className={styles.match}>
        {text.slice(a, b)}
      </mark>,
    );
    at = b;
  }
  if (at < text.length) out.push(text.slice(at));
  return <>{out}</>;
}

function SkillRow({
  skill: s,
  sync,
  used,
  selected,
  query,
  onChoose,
  onMenu,
}: {
  skill: SkillEntry;
  sync?: SharedSkill;
  used: number;
  selected: boolean;
  query: string;
  onChoose: () => void;
  onMenu: (x: number, y: number) => void;
}) {
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      data-id={s.id}
      tabIndex={selected ? 0 : -1}
      className={`${lb.row} ${styles.skillRow}`}
      onClick={onChoose}
      onContextMenu={(e) => {
        e.preventDefault();
        onMenu(e.clientX, e.clientY);
      }}
    >
      <span className={lb.rowTitle}>
        {s.removed && <span className={styles.ring} title="No longer installed" />}
        <span className={`${lb.rowTitleText} ${s.removed ? styles.gone : ""}`}>
          {s.namespace && <span className={styles.ns}>{s.namespace} / </span>}
          <Marked text={s.name} query={query} />
        </span>
      </span>
      <span
        className={styles.agents}
        title={(sync?.present ?? s.agents).map((a) => AGENT_NAME[a] ?? a).join(", ") || "No agent"}
      >
        <small className={styles.used} title={`${used} sessions`}>
          {used}
        </small>
        <AgentMarks skill={s} sync={sync} />
        {sync && <SyncMark item={sync} />}
      </span>
      <span className={lb.rowSnippet}>
        <Marked text={s.description || "No description"} query={query} />
      </span>
    </button>
  );
}

function Empty({
  searching,
  query,
  weak,
  place,
  onClear,
}: {
  searching: boolean;
  query: string;
  weak: number;
  place: Place;
  onClear: () => void;
}) {
  if (searching)
    return (
      <div className={lb.empty}>
        <p style={{ margin: "0 0 10px" }}>
          {weak ? `No close match for “${query.trim()}”.` : `No skill matches “${query.trim()}”.`}
        </p>
        <button type="button" className={controls.button} onClick={onClear}>
          Clear search
        </button>
      </div>
    );
  const text =
    place.type === "removed"
      ? "Every skill Memento knows is still installed somewhere."
      : place.type === "archived"
        ? "Nothing archived."
        : place.type === "category"
          ? "No skill in this category."
          : "No skills found in your agents' folders.";
  return <p className={lb.empty}>{text}</p>;
}

// ---- The skill ----

const TABS: { id: Tab; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "file", label: "SKILL.md" },
  { id: "history", label: "Versions" },
];

function SkillPane({
  entry: s,
  sync,
  detail: d,
  tab,
  onTab,
  onBack,
  onCategoryMenu,
  onMoreMenu,
  onOpenFolder,
  onRestore,
  onCopy,
}: {
  entry: SkillEntry | null;
  sync?: SharedSkill;
  detail: SkillDetail | null;
  tab: Tab;
  onTab: (t: Tab) => void;
  /** Given while the skill is read over the list. */
  onBack?: () => void;
  onCategoryMenu: (el: HTMLElement) => void;
  onMoreMenu: (el: HTMLElement) => void;
  onOpenFolder: () => void;
  onRestore: () => void;
  onCopy: (text: string, said: string) => Promise<void>;
}) {
  const pane = useRef<HTMLElement>(null);
  useContentChange(pane, s && `${s.id}/${tab}`);
  if (!s)
    return (
      <article className={`${lb.read} ${styles.read}`} aria-label="Skill">
        <p className={lb.empty}>Pick a skill to read it.</p>
      </article>
    );
  const cat = s.category ?? UNSORTED;
  return (
    <article ref={pane} className={`${lb.read} ${styles.read}`} aria-label="Skill" tabIndex={-1}>
      {onBack && <BackToList back={onBack} />}
      <div className={styles.head}>
        <div className={lb.readTop}>
          <button
            type="button"
            className={`${styles.where} ${styles.press}`}
            aria-haspopup="menu"
            title="Change category"
            onClick={(e) => onCategoryMenu(e.currentTarget)}
          >
            <SkillCategoryIcon id={cat} size={14} />
            {s.category ? s.categoryLabel : "Not sorted yet"}
            <ChevronIcon />
          </button>
          <div className={lb.readActions}>
            {s.archived ? (
              <button type="button" className={`${lb.edit} ${styles.press}`} onClick={onRestore}>
                Restore
              </button>
            ) : (
              !s.removed && (
                <button
                  type="button"
                  className={`${lb.edit} ${styles.press}`}
                  onClick={onOpenFolder}
                >
                  Open folder
                </button>
              )
            )}
            <button
              type="button"
              className={`${controls.icon} ${styles.press}`}
              aria-label="More actions"
              title="More actions"
              aria-haspopup="menu"
              onClick={(e) => onMoreMenu(e.currentTarget)}
            >
              <MoreIcon />
            </button>
          </div>
        </div>
        <h2 className={lb.readTitle}>{s.name}</h2>
        <p className={styles.lede}>{s.description || "No description."}</p>
        <ul className={styles.meta} aria-label="About this skill">
          {sync || s.agents.length ? (
            <AgentMarks skill={s} sync={sync} detail />
          ) : (
            <li title={d?.removedAt ? `No agent since ${dayTime(d.removedAt)}` : "No agent has it"}>
              <span className={styles.ring} />
              No longer installed
            </li>
          )}
          {sync && (
            <li>
              <SyncMark item={sync} detail />
            </li>
          )}
          {s.namespace && (
            <li title={`From the ${s.namespace} plugin`}>
              <PluginIcon size={13} />
              {s.namespace}
            </li>
          )}
          {s.categorySource && (
            <li title="Who chose the category">
              {s.categorySource === "user" ? <ChosenIcon size={13} /> : <SortedIcon size={13} />}
              {SORTED_BY[s.categorySource]}
            </li>
          )}
          <li title={`Changed ${dayTime(s.updatedAt)}`}>
            <ClockIcon />
            Changed {ago(s.updatedAt)}
          </li>
        </ul>
      </div>
      <TabBar tab={tab} onTab={onTab} counts={{ history: d?.versions.length }} />
      <div
        className={styles.panel}
        role="tabpanel"
        id="skill-panel"
        aria-labelledby={`skill-tab-${tab}`}
      >
        {!d ? (
          <p className={styles.hint}>Loading…</p>
        ) : tab === "file" ? (
          <SkillFile detail={d} onCopy={onCopy} />
        ) : tab === "overview" ? (
          <SkillOverview detail={d} />
        ) : (
          <History key={d.id} detail={d} />
        )}
      </div>
    </article>
  );
}

/** The way back from a skill read over the list. Esc does the same. */
function BackToList({ back }: { back: () => void }) {
  const button = useRef<HTMLButtonElement>(null);
  useBackStep(back);
  useEffect(() => button.current?.focus({ preventScroll: true }), []);
  return (
    <button
      ref={button}
      type="button"
      className={`${controls.button} ${styles.back}`}
      onClick={back}
    >
      <BackIcon />
      Back to skills
    </button>
  );
}

function TabBar({
  tab,
  onTab,
  counts,
}: {
  tab: Tab;
  onTab: (t: Tab) => void;
  counts: Partial<Record<Tab, number>>;
}) {
  const list = useRef<HTMLDivElement>(null);
  const go = (t: Tab, viaKeys: boolean) => {
    onTab(t);
    if (viaKeys)
      requestAnimationFrame(() =>
        list.current?.querySelector<HTMLElement>(`#skill-tab-${t}`)?.focus(),
      );
  };
  return (
    <div className={styles.tabBar}>
      <div
        ref={list}
        className={styles.tabs}
        role="tablist"
        aria-label="Skill views"
        onKeyDown={(e) => {
          if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
          e.preventDefault();
          const i = TABS.findIndex((t) => t.id === tab);
          const next = TABS[(i + (e.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length];
          if (next) go(next.id, true);
        }}
      >
        <SelectionGlide />
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            id={`skill-tab-${t.id}`}
            aria-selected={t.id === tab}
            aria-controls="skill-panel"
            tabIndex={t.id === tab ? 0 : -1}
            className={styles.tab}
            onClick={() => go(t.id, false)}
          >
            {t.label}
            {counts[t.id] !== undefined && <span className={styles.tabCount}>{counts[t.id]}</span>}
          </button>
        ))}
      </div>
    </div>
  );
}

function SkillFile({
  detail: d,
  onCopy,
}: {
  detail: SkillDetail;
  onCopy: (text: string, said: string) => Promise<void>;
}) {
  const { front, text } = readingView(d.body, d.name, d.description ?? "");
  const install = d.installs.find((i) => i.sameText) ?? d.installs[0];
  return (
    <div>
      <div className={styles.fileHead}>
        <span className={styles.fileName}>SKILL.md</span>
        {install && (
          <>
            <span className={styles.filePath} title={install.path}>
              {install.path}
            </span>
            <button
              type="button"
              className={`${controls.icon} ${styles.press}`}
              aria-label="Copy path"
              title="Copy path"
              onClick={() => void onCopy(install.path, "Path copied")}
            >
              <CopiesIcon />
            </button>
          </>
        )}
      </div>
      {front.length > 0 && (
        <dl className={styles.front} aria-label="Front matter">
          {front.map(([k, v]) => (
            <div key={k} style={{ display: "contents" }}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      )}
      <Markdown text={text} />
    </div>
  );
}

/** A skill's Markdown, as text only: third-party text never reaches the page as HTML. */
function Markdown({ text }: { text: string }) {
  const blocks = parseMarkdown(text);
  return (
    <div className={styles.md}>
      {blocks.map((b, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: blocks have no identity beyond their place
        <Block key={i} block={b} />
      ))}
    </div>
  );
}

function Inline({ text }: { text: string }) {
  return (
    <>
      {parseInline(text).map((s, i) =>
        s.type === "code" ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: spans have no identity beyond their place
          <code key={i}>{s.text}</code>
        ) : s.type === "strong" ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: as above
          <strong key={i}>{s.text}</strong>
        ) : (
          s.text
        ),
      )}
    </>
  );
}

function Block({ block: b }: { block: MdBlock }) {
  switch (b.type) {
    case "heading":
      return b.level <= 1 ? (
        <h3>
          <Inline text={b.text} />
        </h3>
      ) : (
        <h4>
          <Inline text={b.text} />
        </h4>
      );
    case "paragraph":
      return (
        <p>
          <Inline text={b.text} />
        </p>
      );
    case "code":
      return (
        <pre>
          <code>{b.text}</code>
        </pre>
      );
    case "list": {
      const items = b.items.map((t, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: list items have no identity beyond their place
        <li key={i}>
          <Inline text={t} />
        </li>
      ));
      return b.ordered ? <ol>{items}</ol> : <ul>{items}</ul>;
    }
  }
}

function scopeText(i: SkillDetail["installs"][number]): string {
  if (i.scope === "plugin") return `Plugin ${i.pluginId?.split("@")[0] ?? ""}`.trim();
  if (i.scope === "project") return i.project ? `Project ${i.project.name}` : "Project";
  return "Your skills";
}

function Installs({ detail: d }: { detail: SkillDetail }) {
  if (!d.installs.length)
    return (
      <p className={styles.hint}>
        No agent has this skill since {dayTime(d.removedAt)}. Memento keeps its text and history.
      </p>
    );
  return (
    <ul className={styles.installs}>
      {d.installs.map((i) => (
        <li key={`${i.agent}:${i.path}`} className={styles.install}>
          <span className={styles.installMark}>
            <SkillAgentMark agent={i.agent} />
          </span>
          <span>
            <span className={styles.installName}>{AGENT_NAME[i.agent] ?? i.agent}</span>
            <span className={styles.installScope}>{scopeText(i)}</span>
          </span>
          {i.missingState === "missing" ? (
            <span className={styles.state}>
              <span className={styles.ring} />
              Gone since {dayTime(i.lastSeenAt)}
            </span>
          ) : i.missingState === "candidate" ? (
            <span className={styles.state}>
              <span className={styles.ring} />
              Not found at last scan
            </span>
          ) : i.sameText ? (
            <span className={styles.state} title="This copy holds the skill's current text">
              <span className={styles.dot} />
              Current text
            </span>
          ) : (
            <span
              className={styles.state}
              title="This copy's text differs from the one Memento shows"
            >
              <span className={styles.ring} />
              Differs
            </span>
          )}
          <span className={styles.path}>
            {i.realPath && i.realPath !== i.path ? `${i.path}  →  ${i.realPath}` : i.path}
          </span>
        </li>
      ))}
    </ul>
  );
}

function History({ detail: d }: { detail: SkillDetail }) {
  const versions = [...d.versions].sort((a, b) => b.version - a.version);
  const current = versions.find((v) => v.current) ?? versions[0];
  const [picked, setPicked] = useState<number | null>(null);
  if (!current || versions.length < 2)
    return <p className={styles.hint}>One version, first seen {dayTime(d.firstSeenAt)}.</p>;
  const older = versions.filter((v) => v !== current);
  const shown = versions.find((v) => v.version === picked) ?? older[0] ?? current;
  const diff: DiffLine[] =
    shown === current ? [] : lineDiff(shown.body ?? "", current.body ?? d.body);
  return (
    <div>
      {/* biome-ignore lint/a11y/useSemanticElements: a set of toggle buttons */}
      <div className={styles.versions} role="group" aria-label="Versions">
        {versions.map((v) => (
          <button
            key={v.version}
            type="button"
            className={styles.version}
            aria-pressed={v === shown}
            onClick={() => setPicked(v.version)}
          >
            Version {v.version}
            <span className={styles.versionWhen}>{v.current ? "now" : ago(v.seenAt)}</span>
          </button>
        ))}
      </div>
      {shown === current ? (
        <>
          <p className={styles.hint}>The text agents have now, since {dayTime(current.seenAt)}.</p>
          <Markdown text={readingView(d.body, d.name, d.description ?? "").text} />
        </>
      ) : (
        <>
          <p className={styles.hint}>
            Version {shown.version} ({dayTime(shown.seenAt)}) against now
            {shown.name !== d.name ? `, when it was called ${shown.name}` : ""}
          </p>
          <figure className={styles.diff} aria-label="Changes">
            {diff.map((l, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: diff lines have no identity beyond their place
              <div key={i} className={styles.diffLine} data-sign={l.sign}>
                {l.text || " "}
              </div>
            ))}
          </figure>
        </>
      )}
    </div>
  );
}

// ---- Menus ----

type MenuItem =
  | "sep"
  | {
      label: string;
      icon?: ReactNode;
      checked?: boolean;
      disabled?: boolean;
      danger?: boolean;
      run: () => void;
    };

interface MenuState {
  items: MenuItem[];
  anchor?: HTMLElement;
  x?: number;
  y?: number;
  align?: "end";
}

/** A popover menu from its trigger (or the pointer): arrows move, Esc and Tab close it. */
function Menu({
  state,
  leaving,
  onClose,
}: {
  state: MenuState;
  leaving: boolean;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const back = useRef<Element | null>(state.anchor ?? document.activeElement);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || leaving) return;
    const r =
      currentPlatform() === "darwin"
        ? { width: el.offsetWidth, height: el.offsetHeight }
        : el.getBoundingClientRect();
    let left: number;
    let top: number;
    if (state.anchor) {
      state.anchor.setAttribute("aria-expanded", "true");
      const a = state.anchor.getBoundingClientRect();
      left = state.align === "end" ? a.right - r.width : a.left;
      top = a.bottom + 4;
    } else {
      left = state.x ?? 0;
      top = state.y ?? 0;
    }
    setPos({
      left: Math.max(8, Math.min(left, innerWidth - r.width - 8)),
      top: Math.max(8, Math.min(top, innerHeight - r.height - 8)),
    });
    const anchor = state.anchor;
    return () => anchor?.setAttribute("aria-expanded", "false");
  }, [state, leaving]);

  // Focus goes in once the menu is placed: a hidden element can't take focus.
  const placed = pos !== null && !leaving;
  useEffect(() => {
    if (!placed) return;
    const el = ref.current;
    const first =
      el?.querySelector<HTMLElement>('[aria-checked="true"]') ??
      el?.querySelector<HTMLElement>("button");
    first?.focus();
  }, [placed]);

  useEffect(() => {
    if (leaving) return;
    const down = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) {
        back.current = null;
        onClose();
      }
    };
    document.addEventListener("pointerdown", down);
    return () => document.removeEventListener("pointerdown", down);
  }, [onClose, leaving]);

  const close = (restore = true) => {
    onClose();
    if (restore && back.current instanceof HTMLElement) back.current.focus();
  };

  return (
    <div
      ref={ref}
      role="menu"
      data-arrive="menu"
      inert={leaving || undefined}
      data-leaving={leaving || undefined}
      className={styles.menu}
      data-align={state.align}
      style={pos ? { left: pos.left, top: pos.top } : { visibility: "hidden", left: 0, top: 0 }}
      onKeyDown={(e) => {
        const items = [...(ref.current?.querySelectorAll<HTMLElement>("button") ?? [])];
        const at = items.indexOf(document.activeElement as HTMLElement);
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          items[(at + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
        } else if (e.key === "Home") items[0]?.focus();
        else if (e.key === "End") items[items.length - 1]?.focus();
        else if (e.key === "Escape" || e.key === "Tab") {
          e.preventDefault();
          e.stopPropagation();
          close();
        }
      }}
    >
      {state.items.map((it, i) =>
        it === "sep" ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: separators have no identity
          <hr key={`sep-${i}`} className={styles.menuSep} />
        ) : (
          // biome-ignore lint/a11y/useAriaPropsSupportedByRole: the role is menuitemradio whenever aria-checked is set
          <button
            key={it.label}
            type="button"
            role={it.checked !== undefined ? "menuitemradio" : "menuitem"}
            aria-checked={it.checked}
            aria-disabled={it.disabled || undefined}
            data-danger={it.danger || undefined}
            tabIndex={-1}
            className={styles.menuItem}
            onClick={() => {
              if (it.disabled) return;
              close(!it.danger);
              it.run();
            }}
          >
            <span className={styles.menuIcon}>{it.icon}</span>
            {it.label}
            {it.checked !== undefined && (
              <span className={styles.check}>
                <ChosenIcon size={14} />
              </span>
            )}
          </button>
        ),
      )}
    </div>
  );
}

function SkillOverview({ detail }: { detail: SkillDetail }) {
  const [, dispatch] = useAppState();
  const sessions =
    useSessions().data?.filter((row) => row.skills?.some((skill) => skill.skillId === detail.id)) ??
    [];
  const projects = new Set(sessions.flatMap((r) => (r.projectId ? [r.projectId] : [])));
  return (
    <>
      <div className={styles.usage}>
        <div>
          Sessions<strong>{sessions.length}</strong>
        </div>
        <div>
          Projects<strong>{projects.size}</strong>
        </div>
        <div>
          Versions<strong>{detail.versions.length}</strong>
        </div>
      </div>
      <h3>Installed in</h3>
      <Installs detail={detail} />
      <h3>Recent sessions</h3>
      {!sessions.length && <p className={styles.hint}>No recorded sessions yet.</p>}
      {sessions.slice(0, 6).map((r) => (
        <button
          type="button"
          key={r.id}
          className={styles.session}
          onClick={() => dispatch({ type: "openSheet", sheet: "sessions", target: r.id })}
        >
          <AgentGlyph client={r.client} />
          {r.title || "Untitled session"}
        </button>
      ))}
    </>
  );
}
