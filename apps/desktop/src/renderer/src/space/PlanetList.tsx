// The planet view's list (space spec §8.6): when the space is focused on a planet or the sun, its
// memories sit on the right, grouped the way its moons are ringed (Pinned, then decisions, facts,
// preferences, events and notes), with its sessions last. Pointing at a row lights its moon and
// pointing at a moon lights its row. A row opens the reading panel, which takes this list's place;
// Esc (or the panel's Back) comes back here, and Esc again steps out to the whole system.
import type { MemoryListRow } from "@kepler/backend/protocol";
import { useMemo } from "react";
import controls from "../components/controls.module.css";
import { ClearIcon } from "../components/icons";
import { useMemories, useSpaceScene } from "../data/queries";
import { formatDay } from "../panel/labels";
import { PlanetSwatch } from "../sheets/PlanetSwatch";
import { memoriesNoun, sessionsNoun } from "../sheets/projects-model";
import { useAppState } from "../state/app-state";
import { HOVER_SOURCE, hoverStore, useHoveredMoon } from "./hover-store";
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

/** Shown when the space is focused on a body and no memory is open. */
export function PlanetList() {
  const [state, dispatch] = useAppState();
  const { focus } = state;
  const shown =
    state.webgl &&
    state.sheet === null &&
    focus.kind !== "system" &&
    state.selectedMemoryId === null &&
    state.editing === "none";
  if (!shown) return null;
  return (
    <List
      projectId={focus.kind === "planet" ? focus.projectId : null}
      onOpen={(id) => dispatch({ type: "selectMemory", id })}
      onClose={() => dispatch({ type: "focusProject", id: null })}
    />
  );
}

function List({
  projectId,
  onOpen,
  onClose,
}: {
  /** null: About me. */
  projectId: string | null;
  onOpen(id: string): void;
  onClose(): void;
}) {
  const scene = useSpaceScene();
  const memories = useMemories(projectId === null ? {} : { project: projectId });
  const hovered = useHoveredMoon();
  const planet =
    projectId === null ? undefined : scene.data?.planets.find((p) => p.projectId === projectId);
  const name = projectId === null ? "About me" : (planet?.name ?? "Project");
  const ramp = projectId === null ? "sun" : (planet?.ramp ?? null);
  const groups = useMemo(() => {
    const rows = (memories.data ?? []).filter((r) =>
      projectId === null ? r.projectId === null : r.projectId === projectId,
    );
    return groupRows(rows);
  }, [memories.data, projectId]);
  const sessions = groups.find((g) => g.key === "session_summary")?.rows.length ?? 0;
  const total = groups.reduce((n, g) => n + g.rows.length, 0) - sessions;

  return (
    <aside className={styles.list} aria-label={name} {...{ [HOVER_SOURCE]: "" }}>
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
      <div className={styles.scroll} onPointerLeave={() => hoverStore.set(null)}>
        {memories.isPending ? null : groups.length === 0 ? (
          <p className={styles.empty}>
            {projectId === null
              ? "Nothing about you yet. Claude adds what it learns as you work."
              : "No memories in this project yet. Claude adds them as you work on it."}
          </p>
        ) : (
          groups.map((g) => (
            <section
              key={g.key}
              className={styles.section}
              aria-labelledby={`planet-list-${g.key}`}
            >
              <h3 id={`planet-list-${g.key}`} className={styles.sectionTitle}>
                <span>{g.title}</span>
                <span className={styles.count}>{g.rows.length}</span>
              </h3>
              <ul className={styles.rows}>
                {g.rows.map((row) => (
                  <li key={row.id}>
                    <button
                      type="button"
                      className={styles.row}
                      data-hovered={hovered === row.id ? "" : undefined}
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
                      </span>
                      <span className={styles.date}>{formatDay(row.createdAt)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
    </aside>
  );
}
