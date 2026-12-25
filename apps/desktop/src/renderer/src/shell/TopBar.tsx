import { useEffect, useRef, useState } from "react";
import { ActionMenu } from "../components/ActionMenu";
import {
  BackIcon,
  ChevronIcon,
  ComposeIcon,
  FailedIcon,
  PlusIcon,
  ProjectsIcon,
  SearchIcon,
  SettingsIcon,
} from "../components/icons";
import { Logo } from "../components/Logo";
import { ariaShortcut, currentPlatform, modifier } from "../data/platform";
import { useReviewCounts } from "../data/queries";
import { NEW_PROJECT, useAppState } from "../state/app-state";
import { stepBack } from "./back-steps";
import { ConflictReview } from "./ConflictReview";
import { JobStatusChip } from "./StatusChip";
import chips from "./StatusChip.module.css";
import styles from "./TopBar.module.css";

export function SidebarTools() {
  const [state, dispatch] = useAppState();
  const mac = currentPlatform() === "darwin";
  const search = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (state.focusSearch) search.current?.focus();
  }, [state.focusSearch]);
  return (
    <div className={styles.workspace} data-window-grip="">
      {(state.sheet || state.editing === "new" || state.selectedMemoryId) && (
        <button
          className={styles.prev}
          type="button"
          aria-label="Back"
          title="Back (Esc)"
          onClick={() => {
            if (state.editing === "new") dispatch({ type: "escape" });
            else if (state.selectedMemoryId) dispatch({ type: "selectMemory", id: null });
            else if (!stepBack()) dispatch({ type: "closeSheet" });
          }}
        >
          <BackIcon />
        </button>
      )}
      <ActionMenu
        name="Memento workspace"
        align="start"
        className={styles.workspaceName}
        icon={
          <>
            <Logo />
            <span>Memento</span>
            <ChevronIcon />
          </>
        }
        entries={[
          {
            label: "Manage projects",
            icon: <ProjectsIcon />,
            run: () => dispatch({ type: "openSheet", sheet: "projects" }),
          },
          {
            label: "New project",
            icon: <PlusIcon />,
            run: () => dispatch({ type: "openSheet", sheet: "projects", target: NEW_PROJECT }),
          },
          {
            label: "New memory",
            hint: mac ? "⌘ N" : undefined,
            icon: <ComposeIcon />,
            run: () => dispatch({ type: "newMemory" }),
          },
          {
            label: "Search everything",
            separator: true,
            icon: <SearchIcon />,
            hint: `${modifier} K`,
            run: () => dispatch({ type: "openPalette" }),
          },
          {
            label: "Settings",
            icon: <SettingsIcon />,
            hint: `${modifier} ,`,
            run: () => dispatch({ type: "openSheet", sheet: "settings" }),
          },
        ]}
      />
      <button
        type="button"
        ref={search}
        title={`Search everything (${modifier} K)`}
        className={styles.search}
        aria-label="Search everything"
        aria-haspopup={mac ? "dialog" : undefined}
        aria-expanded={mac ? state.paletteOpen : undefined}
        aria-keyshortcuts={ariaShortcut("K")}
        onClick={() => dispatch({ type: "openPalette" })}
      >
        <SearchIcon />
        {mac && (
          <>
            Search <kbd>⌘ K</kbd>
          </>
        )}
      </button>
      <button
        type="button"
        aria-label="New memory"
        aria-current={mac && state.editing === "new" ? "page" : undefined}
        title={mac ? "New memory (⌘ N)" : "New memory"}
        aria-keyshortcuts={mac ? ariaShortcut("N") : undefined}
        className={styles.compose}
        onClick={() => dispatch({ type: "newMemory" })}
      >
        <ComposeIcon />
        {mac && (
          <>
            New memory <kbd>⌘ N</kbd>
          </>
        )}
      </button>
    </div>
  );
}
export function SidebarStatus() {
  const [reviewing, setReviewing] = useState(false);
  const counts = useReviewCounts().data;
  const alerts = counts?.alerts ?? 0;
  return (
    <>
      <JobStatusChip />{" "}
      <span aria-live="polite" hidden={!counts?.enabled && !alerts}>
        {(counts?.enabled || alerts > 0) && (
          <button
            type="button"
            className={alerts ? `${chips.chip} ${styles.conflict}` : chips.chip}
            aria-haspopup="dialog"
            aria-label={alerts ? undefined : "Review memories"}
            title="Review memories"
            onClick={() => setReviewing(true)}
          >
            <FailedIcon /> {alerts > 0 && `${alerts} to review`}
          </button>
        )}
      </span>
      {reviewing && <ConflictReview close={() => setReviewing(false)} />}
    </>
  );
}
