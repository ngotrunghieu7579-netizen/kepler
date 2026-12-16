// The planet view's list (space spec §8.6): when the space is focused on a planet or the sun, its
// memories sit on the right, grouped the way its moons are ringed (Pinned, then decisions, facts,
// preferences, events and notes), with its sessions last. Pointing at a row lights its moon and
// pointing at a moon lights its row. A row opens the reading panel, which takes this list's place;
// Esc (or the panel's Back) comes back here, and Esc again steps out to the whole system.
import type { MemoryListRow } from "@kepler/backend/protocol";
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import controls from "../components/controls.module.css";
import { ClearIcon } from "../components/icons";
import { useMemories, useSpaceScene } from "../data/queries";
import { formatDay } from "../panel/labels";
import { PlanetSwatch } from "../sheets/PlanetSwatch";
import { memoriesNoun, sessionsNoun } from "../sheets/projects-model";
import { useLinger } from "../shell/useLinger";
import { useAppState } from "../state/app-state";
import { DependencyChanged } from "./DependencyRings";
import { HOVER_SOURCE, hoverStore } from "./hover-store";
import styles from "./PlanetList.module.css";

/** The list's sections, top down: the moons' rings from the body out, then the sessions. */
export const SECTIONS = [
  { key: "pinned", title: "Pinned" },
  { key: "decision", title: "Decisions" },
  { key: "fact", title: "Facts" },
  { key: "preference", title: "Preferences" },
  { key: "event", title: "Events" },
  { key: "note", title: "Notes" },
  { key: "session_summary", title: "Sessions" },
] as const;
type SectionKey = (typeof SECTIONS)[number]["key"];

/** A row's section: Pinned if pinned (a pinned session summary stays a session). */
const sectionOf = (row: Pick<MemoryListRow, "kind" | "pinned">): SectionKey =>
  row.kind !== "session_summary" && row.pinned ? "pinned" : row.kind;

/** The rows by section, each oldest first (the moons' order round their ring); sessions newest first. */
export function groupRows(
  rows: readonly MemoryListRow[],
): { key: SectionKey; title: string; rows: MemoryListRow[] }[] {
  const by = new Map<SectionKey, MemoryListRow[]>();
  for (const row of rows) {
    const key = sectionOf(row);
    const list = by.get(key);
    if (list) list.push(row);
    else by.set(key, [row]);
  }
  return SECTIONS.flatMap(({ key, title }) => {
    const list = by.get(key);
    if (!list) return [];
    list.sort((a, b) =>
      key === "session_summary"
        ? b.createdAt.localeCompare(a.createdAt)
        : a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
    );
    return [{ key, title, rows: list }];
  });
}

/** How long the list stays while it fades out (a little under --dur-fast, see PlanetList.module.css). */
const FADE_MS = 160;
/**
 * How long it stays when a memory opens in its place: the reading panel slides in over --dur-slow
 * from the same spot, and the list holds still under it until it is covered (ReadingPanel.module.css).
 */
const COVERED_MS = 340;

const SUN_KEY = "sun";
const planetKey = (id: string) => `planet:${id}`;

/** Shown when the space is focused on a body and no memory is open. */
export function PlanetList() {
  const [state, dispatch] = useAppState();
  const { focus } = state;
  // Stable, so the rows (memoised) don't all re-render with every change of app state.
  const onOpen = useCallback((id: string) => dispatch({ type: "selectMemory", id }), [dispatch]);
  const onClose = useCallback(() => dispatch({ type: "focusProject", id: null }), [dispatch]);
  const reading = state.selectedMemoryId !== null;
  const shown =
    state.webgl &&
    state.sheet === null &&
    focus.kind !== "system" &&
    !reading &&
    state.editing === "none";
  // A list that goes stays (inert) for a moment: fading when the view moves on, holding still when
  // the reading panel is arriving over it, so the area is never empty while the panel slides in.
  const key = shown ? (focus.kind === "planet" ? planetKey(focus.projectId) : SUN_KEY) : null;
  const covered = reading && state.sheet === null && state.webgl && focus.kind !== "system";
  const present = useLinger(key, covered ? COVERED_MS : FADE_MS);
  // A list that comes back from the panel (Back, Esc) only fades in: the panel is leaving the
  // same way it came, so a second slide the other way would fight it.
  const wasReading = useRef(false);
  const fromPanel = wasReading.current;
  useEffect(() => {
    wasReading.current = reading;
  }, [reading]);
  if (present === null) return null;
  const leaving = key === null;
  return (
    <List
      // A new body starts a new list: Show all and the scroll don't carry over (C-M2).
      key={present}
      projectId={present === SUN_KEY ? null : present.slice("planet:".length)}
      leaving={leaving ? (covered ? "covered" : "fade") : null}
      fromPanel={fromPanel}
      onOpen={onOpen}
      onClose={onClose}
    />
  );
}

function List({
  projectId,
  leaving,
  fromPanel,
  onOpen,
  onClose,
}: {
  /** null: About me. */
  projectId: string | null;
  /** Going: "fade" while the view moves on, "covered" while the reading panel arrives over it. */
  leaving: "fade" | "covered" | null;
  /** It comes back from the reading panel, so it fades in where it is. */
  fromPanel: boolean;
  onOpen(id: string): void;
  onClose(): void;
}) {
  // How it arrived is decided once, when it mounts.
  const [arrival] = useState(fromPanel ? "fade" : "slide");
  const scene = useSpaceScene();
  // About me is the memories with no project: the back end filters them (SP-9).
  const memories = useMemories({ project: projectId });
  const planet =
    projectId === null ? undefined : scene.data?.planets.find((p) => p.projectId === projectId);
  const name = projectId === null ? "About me" : (planet?.name ?? "Project");
  const ramp = projectId === null ? "sun" : (planet?.ramp ?? null);
  const groups = useMemo(() => groupRows(memories.data ?? []), [memories.data]);
  const sessions = groups.find((g) => g.key === "session_summary")?.rows.length ?? 0;
  const total = groups.reduce((n, g) => n + g.rows.length, 0) - sessions;

  return (
    <aside
      className={styles.list}
      aria-label={name}
      data-arrival={arrival}
      data-leaving={leaving ?? undefined}
      inert={leaving !== null}
      {...{ [HOVER_SOURCE]: "" }}
    >
      <header className={styles.header}>
        {ramp && (
          <span className={styles.body}>
            <PlanetSwatch ramp={ramp} size={40} />
          </span>
        )}
        <div className={styles.heading}>
          <h2 className={styles.name}>{name}</h2>
          {!memories.isPending && (
            <p className={styles.tally}>
              <span>
                <strong>{total}</strong> {memoriesNoun(total)}
              </span>
              {sessions > 0 && (
                <span>
                  <strong>{sessions}</strong> {sessionsNoun(sessions)}
                </span>
              )}
            </p>
          )}
        </div>
        <button
          type="button"
          className={controls.icon}
          aria-label="Back to the whole system"
          onClick={onClose}
        >
          <ClearIcon />
        </button>
      </header>
      <MemoryGroups
        groups={groups}
        pending={memories.isPending}
        projectId={projectId}
        onOpen={onOpen}
      />
    </aside>
  );
}

export function MemoryGroups({
  groups,
  pending,
  projectId,
  onOpen,
  changed,
}: {
  groups: ReturnType<typeof groupRows>;
  pending: boolean;
  projectId: string | null;
  onOpen: (id: string) => void;
  /** The memories whose dependency evolved since: their rows say so. */
  changed?: ReadonlySet<string>;
}) {
  return (
    <div className={styles.scroll} onPointerLeave={() => hoverStore.set(null)}>
      {pending ? null : groups.length === 0 ? (
        <p className={styles.empty}>
          {projectId === null
            ? "Nothing about you yet. Claude adds what it learns as you work."
            : "No memories in this project yet. Claude adds them as you work on it."}
        </p>
      ) : (
        groups.map((g) => (
          <section key={g.key} className={styles.section} aria-labelledby={`planet-list-${g.key}`}>
            <h3 id={`planet-list-${g.key}`} className={styles.sectionTitle}>
              <span>{g.title}</span>
              <span className={styles.count}>{g.rows.length}</span>
            </h3>
            <Rows rows={g.rows} onOpen={onOpen} changed={changed} />
          </section>
        ))
      )}
    </div>
  );
}

/** A section shows this many rows at first; the rest come on asking (thousands would each be a button). */
export const ROWS_SHOWN = 200;

function Rows({
  rows,
  onOpen,
  changed,
}: {
  rows: MemoryListRow[];
  onOpen(id: string): void;
  changed?: ReadonlySet<string> | undefined;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, ROWS_SHOWN);
  return (
    <>
      <ul className={styles.rows}>
        {shown.map((row) => (
          <Row key={row.id} row={row} onOpen={onOpen} changed={changed?.has(row.id) === true} />
        ))}
      </ul>
      {shown.length < rows.length && (
        <button type="button" className={styles.more} onClick={() => setAll(true)}>
          Show all {rows.length.toLocaleString()}
        </button>
      )}
    </>
  );
}

/**
 * One memory's row. It listens to the hover for its own id only, so a moon or row hovered
 * re-renders two rows, not the whole list.
 */
const Row = memo(function Row({
  row,
  onOpen,
  changed = false,
}: {
  row: MemoryListRow;
  onOpen(id: string): void;
  changed?: boolean;
}) {
  const hovered = useSyncExternalStore(hoverStore.subscribe, () => hoverStore.get() === row.id);
  return (
    <li>
      <button
        type="button"
        className={styles.row}
        // The reading panel finds this row again after Back (C-M4).
        data-row-id={row.id}
        data-hovered={hovered ? "" : undefined}
        onPointerEnter={() => hoverStore.set(row.id)}
        onFocus={() => hoverStore.set(row.id)}
        onBlur={() => hoverStore.set(null)}
        onClick={() => onOpen(row.id)}
      >
        <span className={styles.moon} aria-hidden="true" />
        <span className={styles.words}>
          <span className={styles.title}>{row.title}</span>
          {row.snippet !== "" && row.snippet !== row.title && (
            <span className={styles.snippet}>{row.snippet}</span>
          )}
          {changed && <DependencyChanged />}
        </span>
        <span className={styles.date}>{formatDay(row.createdAt)}</span>
      </button>
    </li>
  );
});
