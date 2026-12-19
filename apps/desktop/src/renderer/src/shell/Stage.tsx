import { useLayoutEffect, useRef, useState } from "react";
import { useContentChange } from "../components/useContentChange";
import { HandoffsSheet } from "../sheets/handoffs/HandoffsSheet";
import { MemoryBrowser } from "../sheets/MemoryBrowser";
import { NewMemoryPage } from "../sheets/NewMemoryPage";
import { ProjectsSheet } from "../sheets/ProjectsSheet";
import { SessionsSheet } from "../sheets/SessionsSheet";
import { SheetFrame } from "../sheets/SheetFrame";
import { SkillsSheet } from "../sheets/SkillsSheet";
import { useAppState } from "../state/app-state";
import styles from "./Stage.module.css";
import { useLinger } from "./useLinger";

/**
 * The sheets the rail opens. Settings opens as its own window instead. A new memory is its own
 * wide page here too (2026-12-11, out of the reading panel), over whatever sheet was open.
 */
type DockedSheet = "list" | "sessions" | "projects" | "skills" | "handoffs" | "new-memory";

/** How long the stage takes to fade out (--dur-fast): what closed stays on screen that long. */
const FOLD_MS = 160;

/**
 * Keep one surface when switching sheets. The next sheet takes focus as its content
 * resolves. A closing sheet is inert while it fades away.
 */
export function Stage({ newKey = 0 }: { newKey?: number }) {
  const [state] = useAppState();
  const docked: DockedSheet | null =
    state.editing === "new"
      ? "new-memory"
      : state.sheet === null || state.sheet === "settings"
        ? null
        : state.sheet;
  const shown = useLinger(docked, FOLD_MS);
  const open = docked !== null;
  // A new memory starts empty after its draft is thrown away (`newKey`). The form is re-keyed for
  // that only while the stage is open: a closing sheet keeps what it showed as it fades out, and
  // the next new memory (the key changes by then) starts fresh.
  const [formKey, setFormKey] = useState(newKey);
  if (open && formKey !== newKey) setFormKey(newKey);
  // The folding sheet is inert, but a key pressed before the browser moves focus out of it would
  // still reach it: so focus leaves it at once.
  const body = useRef<HTMLDivElement>(null);
  useContentChange(body, docked);
  useLayoutEffect(() => {
    if (open) return;
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && body.current?.contains(focused)) focused.blur();
  }, [open]);

  return (
    <div className={styles.area}>
      <div
        className={styles.stage}
        data-compose={shown === "new-memory" || undefined}
        data-open={open ? "" : undefined}
      >
        <div ref={body} className={styles.body} inert={!open} aria-hidden={!open || undefined}>
          {shown && (
            <DockedContent key={shown === "new-memory" ? `new-${formKey}` : shown} sheet={shown} />
          )}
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
    case "handoffs":
      return (
        <SheetFrame title="Handoffs">
          <HandoffsSheet />
        </SheetFrame>
      );
    case "skills":
      return <SkillsSheet />;
    case "new-memory":
      return <NewMemoryPage />;
  }
}
