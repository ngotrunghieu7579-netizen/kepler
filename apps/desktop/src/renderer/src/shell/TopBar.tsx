import { useEffect, useRef } from "react";
import { SearchIcon } from "../components/icons";
import { Logo } from "../components/Logo";
import { useAppState } from "../state/app-state";
import { JobStatusChip } from "./StatusChip";
import styles from "./TopBar.module.css";

/**
 * Across the top of the window: the name and the status chip on the left, and the way into the
 * palette in the middle (Ctrl K does the same). Nothing on the right: that is the reading
 * panel's side.
 */
export function TopBar() {
  const [state, dispatch] = useAppState();
  const search = useRef<HTMLButtonElement>(null);
  // After first-run setup ends, focus lands here (its Ctrl K hint says how to come back). An
  // effect, so it runs once the window under setup is no longer inert.
  useEffect(() => {
    if (state.focusSearch) search.current?.focus();
  }, [state.focusSearch]);
  return (
    <div className={styles.bar}>
      <div className={styles.start}>
        <span className={styles.brand}>
          <Logo size={22} />
          <span className={styles.name}>Kepler</span>
        </span>
        <JobStatusChip />
      </div>
      <button
        ref={search}
        type="button"
        className={styles.search}
        aria-keyshortcuts="Control+K"
        onClick={() => dispatch({ type: "openPalette" })}
      >
        <span className={styles.prompt}>
          <SearchIcon />
          Search everything
        </span>
        <kbd className={styles.key}>Ctrl K</kbd>
      </button>
      <div />
    </div>
  );
}
