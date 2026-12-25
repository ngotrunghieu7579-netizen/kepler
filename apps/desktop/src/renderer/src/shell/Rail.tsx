import { type PointerEvent, type ReactNode, useRef } from "react";
import {
  HandoffIcon,
  PlusIcon,
  ProjectsIcon,
  SessionsIcon,
  SettingsIcon,
  SkillsIcon,
  SpaceIcon,
} from "../components/icons";
import { modifier } from "../data/platform";
import { type Sheet, useAppState } from "../state/app-state";
import styles from "./Rail.module.css";

/** What the three counted sheets hold. A count that is missing (still loading) isn't shown. */
export type RailCounts = Partial<Record<"sessions" | "projects" | "skills" | "handoffs", number>>;

interface Entry {
  sheet: Sheet;
  label: string;
  icon: ReactNode;
  /** The thing it counts, for the accessible name: "List, 128 memories". */
  noun?: [one: string, many: string];
  /** Its shortcut, shown in the tooltip. */
  keys?: string;
}

const PLACES: Entry[] = [
  { sheet: "sessions", label: "Sessions", icon: <SessionsIcon />, noun: ["session", "sessions"] },
  { sheet: "projects", label: "Projects", icon: <ProjectsIcon />, noun: ["project", "projects"] },
  { sheet: "skills", label: "Skills", icon: <SkillsIcon />, noun: ["skill", "skills"] },
  { sheet: "handoffs", label: "Handoffs", icon: <HandoffIcon />, noun: ["handoff", "handoffs"] },
];

const SETTINGS: Entry = {
  sheet: "settings",
  label: "Settings",
  icon: <SettingsIcon />,
  keys: `${modifier} ,`,
};

function describeCount(label: string, count: number, [one, many]: [string, string]): string {
  return `${label}, ${count.toLocaleString()} ${count === 1 ? one : many}`;
}

/**
 * The rail (Agreed 2026-12-14, replacing the floating dock): a column of icons flush to the
 * window's left edge, under the title bar. The places at the top, New memory after them, Settings
 * pinned at the foot. The active place (New memory while one is being written) is a filled white tile; every item names itself (and its
 * count) in a tooltip to its right. Space closes the sheet; the others open theirs. Without WebGL
 * there is no space to go to, so there is no Space button.
 */
export function Rail({ counts = {} }: { counts?: RailCounts }) {
  const [state, dispatch] = useAppState();
  // A new memory has the stage while it is being written (over whatever sheet was open): the
  // rail then marks New memory, and no place.
  const writing = state.editing === "new";
  const current = (active: boolean) => (active ? "page" : undefined);
  const warm = useWarmTooltips();

  const place = ({ sheet, label, icon, noun, keys }: Entry) => {
    const count = noun ? counts[sheet as keyof RailCounts] : undefined;
    const tip = [label, count?.toLocaleString(), keys].filter(Boolean).join("  ");
    return (
      <button
        key={sheet}
        type="button"
        className={styles.button}
        aria-current={current(!writing && state.sheet === sheet)}
        aria-label={count !== undefined && noun ? describeCount(label, count, noun) : undefined}
        data-tip={tip}
        onClick={() => dispatch({ type: "openSheet", sheet })}
      >
        {icon}
        {/* The name stays in the button's text (for its accessible name and the dev checks), only
            hidden from sight: the tooltip shows it. */}
        <span className={styles.label}>
          {label}
          {count !== undefined && <span aria-hidden="true">{count.toLocaleString()}</span>}
        </span>
      </button>
    );
  };

  return (
    <nav className={styles.rail} aria-label="Main" {...warm}>
      {state.webgl && (
        <button
          type="button"
          className={styles.button}
          aria-current={current(!writing && state.sheet === null)}
          data-tip="Space"
          // On the space already, the button goes back to the whole system.
          onClick={() => dispatch({ type: state.sheet === null ? "home" : "closeSheet" })}
        >
          <SpaceIcon />
          <span className={styles.label}>Space</span>
        </button>
      )}
      {PLACES.map(place)}
      <span className={styles.divider} aria-hidden="true" />
      <button
        type="button"
        className={styles.button}
        aria-label="New memory"
        aria-current={current(writing)}
        data-tip={`New memory  ${modifier} N`}
        onClick={() => dispatch({ type: "newMemory" })}
      >
        <PlusIcon />
      </button>
      <span className={styles.spacer} aria-hidden="true" />
      {place(SETTINGS)}
    </nav>
  );
}

/** How long the pointer rests on an item before its tooltip shows (Rail.module.css). */
const TOOLTIP_WAIT_MS = 400;

/**
 * The first tooltip waits, so passing over the rail shows nothing; once one has shown, the next
 * items' tooltips show at once while the pointer stays on the rail (data-warm). Set on the
 * element directly: nothing re-renders for it.
 */
function useWarmTooltips() {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  return {
    onPointerOver(event: PointerEvent<HTMLElement>) {
      const rail = event.currentTarget;
      if (rail.dataset.warm !== undefined || timer.current) return;
      if (!(event.target as Element).closest("button")) return;
      timer.current = setTimeout(() => {
        rail.dataset.warm = "";
      }, TOOLTIP_WAIT_MS);
    },
    onPointerLeave(event: PointerEvent<HTMLElement>) {
      clearTimeout(timer.current);
      timer.current = undefined;
      delete event.currentTarget.dataset.warm;
    },
  };
}
