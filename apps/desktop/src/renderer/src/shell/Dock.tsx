import { type PointerEvent, type ReactNode, useRef } from "react";
import {
  ListIcon,
  PlusIcon,
  ProjectsIcon,
  SessionsIcon,
  SettingsIcon,
  SpaceIcon,
} from "../components/icons";
import { type Sheet, useAppState } from "../state/app-state";
import styles from "./Dock.module.css";

/** What the three counted sheets hold. A count that is missing (still loading) isn't shown. */
export type DockCounts = Partial<Record<"list" | "sessions" | "projects", number>>;

interface Entry {
  sheet: Sheet;
  label: string;
  icon: ReactNode;
  /** The thing it counts, for the accessible name: "List, 128 memories". */
  noun?: [one: string, many: string];
}

const SHEETS: Entry[] = [
  { sheet: "list", label: "List", icon: <ListIcon />, noun: ["memory", "memories"] },
  { sheet: "sessions", label: "Sessions", icon: <SessionsIcon />, noun: ["session", "sessions"] },
  { sheet: "projects", label: "Projects", icon: <ProjectsIcon />, noun: ["project", "projects"] },
  { sheet: "settings", label: "Settings", icon: <SettingsIcon /> },
];

function describeCount(label: string, count: number, [one, many]: [string, string]): string {
  return `${label}, ${count.toLocaleString()} ${count === 1 ? one : many}`;
}

/**
 * The dock: a rail of icons. The active one is an inverted white pill whose label (and count)
 * unfolds; the others show theirs in a tooltip. Space closes the sheet; the others open theirs.
 * Without WebGL there is no space to go to, so there is no Space button.
 */
export function Dock({ counts = {} }: { counts?: DockCounts }) {
  const [state, dispatch] = useAppState();
  const current = (active: boolean) => (active ? "page" : undefined);
  const warm = useWarmTooltips();

  return (
    <nav className={styles.dock} aria-label="Main" {...warm}>
      {state.webgl && (
        <button
          type="button"
          className={styles.button}
          aria-current={current(state.sheet === null)}
          data-tip="Space"
          // On the space already, the button goes back to the whole system.
          onClick={() => dispatch({ type: state.sheet === null ? "home" : "closeSheet" })}
        >
          <SpaceIcon />
          <span className={styles.label}>Space</span>
        </button>
      )}
      {SHEETS.map(({ sheet, label, icon, noun }) => {
        const count = noun ? counts[sheet as keyof DockCounts] : undefined;
        const tip = count !== undefined ? `${label}  ${count.toLocaleString()}` : label;
        return (
          <button
            key={sheet}
            type="button"
            className={styles.button}
            aria-current={current(state.sheet === sheet)}
            aria-label={count !== undefined && noun ? describeCount(label, count, noun) : undefined}
            data-tip={tip}
            onClick={() => dispatch({ type: "openSheet", sheet })}
          >
            {icon}
            <span className={styles.label}>
              {label}
              {count !== undefined && (
                <span className={styles.count} aria-hidden="true">
                  {count.toLocaleString()}
                </span>
              )}
            </span>
          </button>
        );
      })}
      <span className={styles.divider} aria-hidden="true" />
      <button
        type="button"
        className={`${styles.button} ${styles.create}`}
        aria-label="New memory"
        data-tip="New memory  Ctrl N"
        onClick={() => dispatch({ type: "newMemory" })}
      >
        <PlusIcon />
      </button>
    </nav>
  );
}

/** How long the pointer rests on an item before its tooltip shows (Dock.module.css). */
const TOOLTIP_WAIT_MS = 400;

/**
 * The first tooltip waits, so passing over the dock shows nothing; once one has shown, the next
 * items' tooltips show at once while the pointer stays on the dock (data-warm). Set on the
 * element directly: nothing re-renders for it.
 */
function useWarmTooltips() {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  return {
    onPointerOver(event: PointerEvent<HTMLElement>) {
      const dock = event.currentTarget;
      if (dock.dataset.warm !== undefined || timer.current) return;
      if (!(event.target as Element).closest("button")) return;
      timer.current = setTimeout(() => {
        dock.dataset.warm = "";
      }, TOOLTIP_WAIT_MS);
    },
    onPointerLeave(event: PointerEvent<HTMLElement>) {
      clearTimeout(timer.current);
      timer.current = undefined;
      delete event.currentTarget.dataset.warm;
    },
  };
}
