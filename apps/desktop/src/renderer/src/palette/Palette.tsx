import type { SearchHit } from "@kepler/backend/protocol";
import type { Dispatch, KeyboardEvent, ReactNode } from "react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { GlassPanel, nativePanels } from "../components/GlassPanel";
import {
  DocIcon,
  EnterIcon,
  MemoryIcon,
  ProjectsIcon,
  SearchIcon,
  SessionsIcon,
} from "../components/icons";
import { ProjectIcon } from "../components/ProjectIcon";
import { SearchInput } from "../components/SearchInput";
import { SelectionGlide } from "../components/SelectionGlide";
import { CommandIcon, SectionIcon } from "../components/section-icons";
import { useProjects, useSearch, useSessions } from "../data/queries";
import { rpc } from "../host";
import { docTarget } from "../sheets/docs/tree-model";

import { useLinger } from "../shell/useLinger";
import { type Action, useAppState } from "../state/app-state";
import { COMMANDS, SETTINGS } from "./commands";
import {
  groupResults,
  highlight,
  type PaletteItem,
  type PaletteResults,
  type PaletteScope,
  SCOPES,
} from "./group";
import styles from "./Palette.module.css";

/** What Enter does with a result, then the palette closes. */
export function activate(item: PaletteItem, dispatch: Dispatch<Action>): void {
  const { target } = item;
  switch (target.type) {
    case "memory":
      dispatch({ type: "selectMemory", id: target.id });
      break;
    // The planet (without WebGL the reducer opens the project's page instead).
    case "project":
      dispatch({ type: "focusProject", id: target.id });
      break;
    case "session":
      dispatch({ type: "openSheet", sheet: "sessions", target: target.id });
      break;
    case "document":
      dispatch({
        type: "openSheet",
        sheet: "projects",
        target: docTarget(target.projectId, target.path),
      });
      break;
    case "setting":
      dispatch({ type: "openSheet", sheet: "settings", target: target.section });
      break;
    case "command":
      target.command.run(dispatch, rpc);
      break;
  }
  // Opening a sheet or starting a memory closes the palette already; the rest need it said.
  dispatch({ type: "closePalette" });
}

const NO_HITS: SearchHit[] = [];

/** The one glyph for each kind of result: the same as the rail, the sheets and Settings. */
function itemIcon(item: PaletteItem): ReactNode {
  switch (item.target.type) {
    case "memory":
      return <MemoryIcon />;
    case "project":
      return <ProjectsIcon />;
    case "session":
      return <SessionsIcon />;
    case "document":
      return <DocIcon />;
    case "setting":
      return <SectionIcon section={item.target.section} />;
    case "command":
      return <CommandIcon command={item.target.command.id} />;
  }
}

/** The title with the part the query found marked, so a match reads at a glance. */
function Title({ text, query }: { text: string; query: string }) {
  const cut = highlight(text, query);
  if (!cut) return <>{text}</>;
  return (
    <>
      {cut.before}
      <mark className={styles.mark}>{cut.match}</mark>
      {cut.after}
    </>
  );
}

const SCOPE_LABEL: Record<PaletteScope, string> = {
  All: "All",
  Memories: "Memories",
  Projects: "Projects",
  Sessions: "Sessions",
  Documents: "Docs",
  Settings: "Settings",
};

function countMessage(total: number, query: string, searching: boolean): string {
  if (total > 0) return `${total} ${total === 1 ? "result" : "results"}`;
  if (searching) return "Searching";
  return query ? `Nothing matches “${query}”` : "";
}

/** How long the palette takes to fold back into the title bar's field (--dur-fast). */
const CLOSE_MS = 160;

/**
 * Ctrl+K: one box that finds memories, projects, sessions, commands and settings. It is always
 * mounted by the window: it opens out of the title bar's search field and folds back into it,
 * and while it folds it is inert. Both keyboard and pointer opens take focus immediately.
 */
export function Palette() {
  const [state] = useAppState();
  const open = state.paletteOpen;
  const shown = useLinger(open ? "open" : null, CLOSE_MS);
  // Fixed as the palette opens (before it draws, so the field that had focus still has it).
  const [wasOpen, setWasOpen] = useState(false);
  const [returnTo, setReturnTo] = useState<Element | null>(null);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setReturnTo(document.activeElement);
    }
  }
  const [, dispatch] = useAppState();
  const close = useCallback(() => dispatch({ type: "closePalette" }), [dispatch]);
  const [native] = useState(nativePanels);
  if (native)
    return (
      <div className={styles.window}>
        <GlassPanel
          name="memento-search"
          open={open}
          ready
          fill
          focus
          onBlur={close}
          onClose={close}
        >
          {open && <PaletteBody open returnTo={returnTo} />}
        </GlassPanel>
      </div>
    );
  if (!shown) return null;
  return <PaletteBody open={open} returnTo={returnTo} />;
}

function PaletteBody({ open, returnTo }: { open: boolean; returnTo: Element | null }) {
  const [state, dispatch] = useAppState();
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<PaletteScope>("All");
  // The highlighted result is remembered by key, so a list that changes under it keeps it.
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const id = useId();
  const typed = query.trim() !== "";

  const search = useSearch(query);
  const projects = useProjects();
  const sessions = useSessions();
  const hits = (typed && search.data) || NO_HITS;

  const groups: PaletteResults[] = useMemo(
    () =>
      groupResults({
        hits,
        projects: projects.data ?? [],
        sessions: sessions.data ?? [],
        commands: COMMANDS,
        settings: SETTINGS,
        query,
        scope,
      }),
    [hits, projects.data, sessions.data, query, scope],
  );
  // A row names its project's planet by id; the colour comes from the project's ramp.
  const ramps = useMemo(
    () => new Map((projects.data ?? []).map((p) => [p.id, p])),
    [projects.data],
  );
  const flat = useMemo(() => groups.flatMap((g) => g.items), [groups]);
  const active = Math.max(
    0,
    flat.findIndex((item) => item.key === activeKey),
  );
  const optionId = (index: number) => `${id}-option-${index}`;

  // Focus the box on open; give focus back to whatever had it as it starts to close.
  useEffect(() => {
    if (!open) return;
    const input = inputRef.current;
    const focus = () => input?.focus();
    focus();
    // In a window of its own (a Mac) the box takes the keys once that window has them.
    const view = input?.ownerDocument.defaultView;
    if (view !== window) view?.addEventListener("focus", focus);
    return () => {
      view?.removeEventListener("focus", focus);
      if (returnTo instanceof HTMLElement && returnTo.isConnected) returnTo.focus();
    };
  }, [open, returnTo]);

  // The space lights the memories that match while you type. Closing the palette leaves the
  // lighting on: the Esc chain clears it last. Nothing is sent while the first answer loads.
  const litKey = hits
    .filter((hit) => hit.type === "memory")
    .map((hit) => hit.id)
    .join("\n");
  const searching = typed && search.data === undefined;
  // The hits on screen answer an earlier query: shown dimmed, not lit, not opened (UI-12).
  const stale = search.stale;
  const { searchLit } = state;
  useEffect(() => {
    if (!open || searching || stale) return;
    const ids = litKey === "" ? [] : litKey.split("\n");
    if (ids.length === searchLit.length && ids.every((hitId, i) => hitId === searchLit[i])) return;
    dispatch({ type: "lightSearch", ids });
  }, [open, searching, stale, litKey, searchLit, dispatch]);

  // Enter while the answer for what is typed is still on its way waits for it, then opens the
  // top (or highlighted) result of that answer, never one left over from the last query.
  const [enterWaiting, setEnterWaiting] = useState(false);
  const settled = !stale && !(searching && !search.isError);
  useEffect(() => {
    if (!open || !enterWaiting || !settled) return;
    setEnterWaiting(false);
    const item = flat[active];
    if (item) activate(item, dispatch);
  }, [open, enterWaiting, settled, flat, active, dispatch]);

  // The row the arrows reach stays on screen.
  const keepInView = useCallback((row: HTMLDivElement | null) => {
    row?.scrollIntoView?.({ block: "nearest" });
  }, []);

  const move = (step: number) => {
    if (flat.length === 0) return;
    const next = flat[(active + step + flat.length) % flat.length];
    if (next) setActiveKey(next.key);
  };

  const narrow = (next: PaletteScope) => {
    setScope(next);
    setActiveKey(null);
  };

  // Esc is not handled here: the window's one shortcut hook closes the palette first.
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    switch (event.key) {
      case "ArrowDown":
        move(1);
        break;
      case "ArrowUp":
        move(-1);
        break;
      case "Enter": {
        if (!settled) {
          setEnterWaiting(true);
          break;
        }
        const item = flat[active];
        if (item) activate(item, dispatch);
        break;
      }
      case "Tab": {
        // Tab narrows the search to the next kind of result (Shift+Tab goes back); focus stays
        // in the box, and the list is reached with the arrows.
        const at = SCOPES.indexOf(scope);
        const next = SCOPES[(at + (event.shiftKey ? -1 : 1) + SCOPES.length) % SCOPES.length];
        if (next) narrow(next);
        break;
      }
      default:
        return;
    }
    event.preventDefault();
  };

  let index = -1;
  const current = flat[active] ? optionId(active) : undefined;

  const swatch = (planet: string | undefined) => {
    if (planet === "sun") return <ProjectIcon project={null} />;
    const ramp = planet ? ramps.get(planet) : undefined;
    return ramp ? <ProjectIcon project={ramp} /> : null;
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a click outside the palette closes it; Esc does the same from the keyboard
    <div
      className={styles.backdrop}
      data-closing={open ? undefined : ""}
      inert={!open}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) dispatch({ type: "closePalette" });
      }}
    >
      <div
        className={styles.palette}
        role="dialog"
        aria-modal={open || undefined}
        aria-label="Search everything"
      >
        <div className={styles.surface}>
          <div className={styles.field}>
            <SearchIcon />
            <SearchInput
              arrows
              layout="group"
              ref={inputRef}
              className={styles.input}
              type="text"
              role="combobox"
              aria-expanded={flat.length > 0}
              aria-controls={flat.length > 0 ? `${id}-list` : undefined}
              aria-activedescendant={current}
              aria-autocomplete="list"
              aria-label="Search everything"
              placeholder={
                scope === "All" ? "Search everything" : `Search ${SCOPE_LABEL[scope].toLowerCase()}`
              }
              autoComplete="off"
              spellCheck={false}
              value={query}
              onValue={(next) => {
                setQuery(next);
                setActiveKey(null); // a new search starts at its top
                setEnterWaiting(false);
              }}
              onKeyDown={onKeyDown}
            />
            <kbd data-shortcut="" className={styles.key}>
              Esc
            </kbd>
          </div>
          {/* biome-ignore lint/a11y/useSemanticElements: a row of toggle buttons, not a form fieldset */}
          <div className={styles.scopes} role="group" aria-label="Search in">
            {SCOPES.map((s) => (
              <button
                key={s}
                type="button"
                tabIndex={-1}
                aria-pressed={s === scope}
                className={styles.scope}
                // Keeps focus in the box.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => narrow(s)}
              >
                {SCOPE_LABEL[s]}
              </button>
            ))}
            <SelectionGlide />
            <span className={styles.scopeHint} aria-hidden="true">
              <kbd data-shortcut="" className={styles.key}>
                Tab
              </kbd>
              to narrow
            </span>
          </div>
          {flat.length > 0 && (
            <div
              className={styles.results}
              id={`${id}-list`}
              role="listbox"
              aria-label="Results"
              aria-busy={stale || undefined}
              data-stale={stale ? "" : undefined}
            >
              {groups.map(({ group, items }) => (
                // biome-ignore lint/a11y/useSemanticElements: a fieldset is not allowed inside a listbox; ARIA groups are
                <div key={group} role="group" aria-labelledby={`${id}-group-${group}`}>
                  <div className={styles.heading} id={`${id}-group-${group}`}>
                    {group}
                  </div>
                  {items.map((item) => {
                    index += 1;
                    const at = index;
                    const selected = at === active;
                    return (
                      // biome-ignore lint/a11y/useKeyWithClickEvents: the combobox input handles the keys; options are reached with aria-activedescendant
                      <div
                        key={item.key}
                        id={optionId(at)}
                        ref={selected ? keepInView : undefined}
                        role="option"
                        tabIndex={-1}
                        aria-selected={selected}
                        className={styles.option}
                        onMouseMove={() => setActiveKey(item.key)}
                        // Keeps focus in the box when an option is pressed.
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => activate(item, dispatch)}
                      >
                        <span className={styles.icon}>{itemIcon(item)}</span>
                        <span
                          className={item.group === "Memories" ? styles.memoryTitle : styles.title}
                        >
                          <Title text={item.title} query={query} />
                        </span>
                        {item.detail && (
                          <span className={styles.detail}>
                            {swatch(item.planet)}
                            {item.detail}
                          </span>
                        )}
                        <span className={styles.enter}>
                          <EnterIcon />
                        </span>
                      </div>
                    );
                  })}
                </div>
              ))}
              <SelectionGlide shape="result" />
            </div>
          )}
          {flat.length === 0 && typed && !searching && (
            <div className={styles.empty}>
              <p className={styles.emptyTitle}>Nothing matches “{query.trim()}”</p>
              <p className={styles.emptyHint}>
                {scope === "All"
                  ? "Try fewer words, or other words for the same thing."
                  : "Try fewer words, or press Tab to search everything."}
              </p>
            </div>
          )}
          {flat.length === 0 && !typed && scope !== "All" && (
            <div className={styles.empty}>
              <p className={styles.emptyHint}>Type to search {SCOPE_LABEL[scope].toLowerCase()}.</p>
            </div>
          )}
          <div className={styles.footer} aria-hidden="true">
            <span className={styles.hint}>
              <kbd data-shortcut="symbol" className={styles.key}>
                ↑
              </kbd>
              <kbd data-shortcut="symbol" className={styles.key}>
                ↓
              </kbd>
              to move
            </span>
            <span className={styles.hint}>
              <kbd data-shortcut="symbol" className={styles.key}>
                ↵
              </kbd>
              to open
            </span>
            <span className={styles.count}>
              {flat.length > 0 || searching
                ? countMessage(flat.length, query.trim(), searching)
                : ""}
            </span>
          </div>
          <div className={styles.live} role="status" aria-live="polite">
            {countMessage(flat.length, query.trim(), searching)}
          </div>
        </div>
      </div>
    </div>
  );
}
