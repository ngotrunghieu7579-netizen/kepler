// What sits around the whole system (Agreed 2026-12-07, the home screen redesign): a legend of
// what each body is at the left edge, with its memory count and what is new today, and the latest
// saves at the bottom left. Both hide while a body is focused (the planet view has its own list)
// and under a sheet. Flat DOM over the canvas; the scene itself stays the picture.
import type { SpaceScene } from "@kepler/backend/protocol";
import { useEffect, useState } from "react";
import { sinceLabel } from "../sheets/projects-model";
import { useAppState } from "../state/app-state";
import styles from "./HomeOverlay.module.css";

/** A memory counts as new for this long after it was saved. */
export const NEW_FOR_MS = 24 * 60 * 60 * 1000;
/** How many of the latest saves the home screen lists. */
const LATEST = 4;

const isNew = (createdAt: string, now: number) => now - Date.parse(createdAt) < NEW_FOR_MS;

export interface LegendRow {
  id: string;
  kind: "sun" | "planet";
  name: string;
  ramp: string | null;
  memories: number;
  newToday: number;
  lastActiveAt: string | null;
}

/** About me first, then each project from the sun outward, as the orbits are. */
export function legendRows(scene: SpaceScene, now: number = Date.now()): LegendRow[] {
  const fresh = new Map<string, number>();
  for (const m of scene.moons) {
    if (!isNew(m.createdAt, now)) continue;
    const key = m.projectId ?? "sun";
    fresh.set(key, (fresh.get(key) ?? 0) + 1);
  }
  return [
    {
      id: "sun",
      kind: "sun" as const,
      name: "About me",
      ramp: null,
      memories: scene.sun.memoryCount,
      newToday: fresh.get("sun") ?? 0,
      lastActiveAt: scene.sun.lastActiveAt,
    },
    ...[...scene.planets]
      .sort((a, b) => a.orbit - b.orbit)
      .map((p) => ({
        id: p.projectId,
        kind: "planet" as const,
        name: p.name,
        ramp: p.ramp,
        memories: p.memoryCount,
        newToday: fresh.get(p.projectId) ?? 0,
        lastActiveAt: p.lastActiveAt,
      })),
  ];
}

/** The memories saved in the last day, newest first. */
export function latestSaves(scene: SpaceScene, now: number = Date.now()) {
  return scene.moons
    .filter((m) => isNew(m.createdAt, now))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

/** A body's little sphere: its ramp, lit from the top left; the sun in its own tones. */
const swatchStyle = (ramp: string | null): React.CSSProperties => ({
  background:
    ramp === null
      ? "radial-gradient(circle, var(--sun) 0, var(--sun-bright) 35%, var(--sun-mid) 65%, var(--sun-limb) 92%)"
      : `radial-gradient(circle at 35% 32%, var(--ramp-${ramp}-light), var(--ramp-${ramp}-mid) 45%, var(--ramp-${ramp}-dark) 85%)`,
});

const shortAgo = (iso: string, now: number) => {
  const minutes = Math.max(1, Math.round((now - Date.parse(iso)) / 60000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.round(hours / 24)}d`;
};

/** The complement of the CSS rule that hides the legend in a narrow window. */
const LEGEND_FITS = "not all and (max-width: 760px)";

/**
 * Whether the window is wide enough for the legend (HomeOverlay.module.css). Follows resizes.
 * While the legend shows, it is the keyboard's way to every body (SP-17).
 */
export function useLegendFits(): boolean {
  const [fits, setFits] = useState(() => window.matchMedia?.(LEGEND_FITS).matches ?? true);
  useEffect(() => {
    const query = window.matchMedia?.(LEGEND_FITS);
    if (!query) return;
    const changed = () => setFits(query.matches);
    changed();
    query.addEventListener("change", changed);
    return () => query.removeEventListener("change", changed);
  }, []);
  return fits;
}

export function HomeOverlay({ scene, hidden }: { scene: SpaceScene; hidden: boolean }) {
  const [, dispatch] = useAppState();
  const now = Date.now();
  const rows = legendRows(scene, now);
  const latest = latestSaves(scene, now);
  const rampOf = new Map(scene.planets.map((p) => [p.projectId, p.ramp]));
  const total = rows.reduce((sum, r) => sum + r.memories, 0);

  return (
    <div className={styles.overlay} data-hidden={hidden ? "" : undefined} inert={hidden}>
      {/* One column between the top bar and the dock: the legend takes what the latest saves leave. */}
      <div className={styles.side}>
        <nav className={styles.legend} aria-labelledby="home-legend">
          <h2 id="home-legend" className={styles.heading}>
            In the space
          </h2>
          <ul className={`${styles.rows} ${styles.scroll}`} data-scrolls="">
            {rows.map((r) => (
              <li key={r.id}>
                <button
                  type="button"
                  className={styles.row}
                  onClick={() =>
                    dispatch(
                      r.kind === "sun" ? { type: "focusSun" } : { type: "focusProject", id: r.id },
                    )
                  }
                >
                  <span className={styles.swatch} style={swatchStyle(r.ramp)} aria-hidden="true" />
                  <span className={styles.name}>{r.name}</span>
                  <span className={styles.count}>{r.memories.toLocaleString()}</span>
                  <span className={styles.sub}>
                    {r.newToday > 0
                      ? `${r.newToday} new today`
                      : r.lastActiveAt
                        ? `Last save ${sinceLabel(r.lastActiveAt, now)}`
                        : "Nothing saved yet"}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <p className={styles.total}>
            <span>Memories</span>
            <span className={styles.count}>{total.toLocaleString()}</span>
          </p>
        </nav>

        {latest.length > 0 && (
          <section className={styles.latest} aria-labelledby="home-latest">
            <h2 id="home-latest" className={styles.heading}>
              Since yesterday, {latest.length} new
            </h2>
            <ul className={styles.rows}>
              {latest.slice(0, LATEST).map((m) => (
                <li key={m.id}>
                  <button
                    type="button"
                    className={styles.save}
                    onClick={() => dispatch({ type: "selectMemory", id: m.id })}
                  >
                    <span
                      className={styles.dot}
                      style={swatchStyle(m.projectId ? (rampOf.get(m.projectId) ?? null) : null)}
                      aria-hidden="true"
                    />
                    <span className={styles.title}>{m.title}</span>
                    <span className={styles.when}>{shortAgo(m.createdAt, now)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
