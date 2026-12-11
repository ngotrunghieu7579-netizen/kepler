import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { MemoryBrowser } from "../sheets/MemoryBrowser";
import { NewMemoryPage } from "../sheets/NewMemoryPage";
import { ProjectsSheet } from "../sheets/ProjectsSheet";
import { SessionsSheet } from "../sheets/SessionsSheet";
import { SheetSizeContext } from "../sheets/SheetFrame";
import { useAppState } from "../state/app-state";
import { Dock, type DockCounts } from "./Dock";
import styles from "./Stage.module.css";
import { useLinger } from "./useLinger";

/**
 * The sheets that unfold from the dock. Settings opens as its own window instead. A new memory is
 * its own wide page here too (2026-12-11, out of the reading panel), over whatever sheet was open.
 */
type DockedSheet = "list" | "sessions" | "projects" | "new-memory";

/** How long the stage takes to fold (--dur-slow): what closed stays on screen that long. */
const FOLD_MS = 340;

/** Grids open wide; the Projects index opens compact and widens for a project's page. */
const OPENS_WIDE: Record<DockedSheet, boolean> = {
  list: true,
  sessions: true,
  projects: false,
  "new-memory": true,
};

/**
 * The dock and the sheet it unfolds, one surface: closed, it is the rail alone; open, the rail
 * sits at the foot of the sheet and the surface grows up and out of it. Switching sheets reshapes
 * the same surface. The closing sheet stays (inert) while it folds away.
 */
export function Stage({ counts, newKey = 0 }: { counts: DockCounts; newKey?: number }) {
  const [state] = useAppState();
  const docked: DockedSheet | null =
    state.editing === "new"
      ? "new-memory"
      : state.sheet === null || state.sheet === "settings"
        ? null
        : state.sheet;
  const shown = useLinger(docked, FOLD_MS);
  const [reported, setReported] = useState<{ sheet: DockedSheet; wide: boolean } | null>(null);

  const report = useCallback(
    (wide: boolean) => {
      if (shown) setReported({ sheet: shown, wide });
    },
    [shown],
  );
  const wide = shown ? (reported?.sheet === shown ? reported.wide : OPENS_WIDE[shown]) : false;
  const open = docked !== null;
  // The folding sheet is inert, but a key pressed before the browser moves focus out of it would
  // still reach it: so focus leaves it at once.
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (open) return;
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && body.current?.contains(focused)) focused.blur();
  }, [open]);

  return (
    <div className={styles.area} data-open={open ? "" : undefined}>
      <div
        className={styles.stage}
        data-open={open ? "" : undefined}
        data-wide={wide ? "" : undefined}
      >
        <div ref={body} className={styles.body} inert={!open}>
          {shown && (
            <SheetSizeContext.Provider value={report}>
              <DockedContent key={shown === "new-memory" ? `new-${newKey}` : shown} sheet={shown} />
            </SheetSizeContext.Provider>
          )}
        </div>
        <div className={styles.rail}>
          <Dock counts={counts} />
        </div>
      </div>
    </div>
  );
}

function DockedContent({ sheet }: { sheet: DockedSheet }) {
  switch (sheet) {
    case "list":
      return <MemoryBrowser />;
    case "sessions":
      return <SessionsSheet />;
    case "projects":
      return <ProjectsSheet />;
    case "new-memory":
      return <NewMemoryPage />;
  }
}
