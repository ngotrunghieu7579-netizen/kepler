import { Activity, useLayoutEffect, useRef, useState } from "react";
import { ReadingPanel } from "../panel/ReadingPanel";
import { HandoffsSheet } from "../sheets/handoffs/HandoffsSheet";
import { MemoryBrowser } from "../sheets/MemoryBrowser";
import { NewMemoryPage } from "../sheets/NewMemoryPage";
import { ProjectsSheet } from "../sheets/ProjectsSheet";
import { SessionsSheet } from "../sheets/SessionsSheet";
import { SkillsSheet } from "../sheets/SkillsSheet";
import { TopicOrganizer } from "../sheets/TopicOrganizer";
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
 * Where the sheets stand: one surface over the space, beside the rail. Switching sheets reshapes
 * the same surface (a cut: the surface is already there); the closing sheet stays (inert) while it
 * fades away.
 */
export function Stage({ newKey = 0 }: { newKey?: number }) {
  const [state] = useAppState();
  const opener = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (state.readerOrigin?.sheet === null && state.selectedMemoryId)
      opener.current ??= state.selectedMemoryId;
    if (!state.selectedMemoryId && opener.current) {
      const id = opener.current;
      opener.current = null;
      const frame = requestAnimationFrame(() => {
        const el = Array.from(
          document.querySelectorAll<HTMLElement>("[data-body],[data-row-id]"),
        ).find((el) => el.dataset.body === id || el.dataset.rowId === id);
        if (!state.sheet) el?.focus({ preventScroll: true });
      });
      return () => cancelAnimationFrame(frame);
    }
  }, [state.readerOrigin, state.selectedMemoryId, state.sheet]);

  const docked: DockedSheet | null =
    state.editing === "new"
      ? "new-memory"
      : state.selectedMemoryId
        ? "list"
        : state.sheet === null || state.sheet === "settings"
          ? null
          : state.sheet;
  const shown = useLinger(docked, FOLD_MS);
  // Preserve the originating page and its local filters without running its
  // effects, shortcuts or back handlers behind the reader.
  const source = state.readerOrigin?.sheet;
  const pages: DockedSheet[] = shown ? [shown] : [];
  if (shown === "list" && source && source !== "list" && source !== "settings")
    pages.unshift(source);

  const open = docked !== null;
  // A new memory starts empty after its draft is thrown away (`newKey`). The form is re-keyed for
  // that only while the stage is open: a closing sheet keeps what it showed as it fades out, and
  // the next new memory (the key changes by then) starts fresh.
  const [formKey, setFormKey] = useState(newKey);
  if (open && formKey !== newKey) setFormKey(newKey);
  // The folding sheet is inert, but a key pressed before the browser moves focus out of it would
  // still reach it: so focus leaves it at once.
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (open) return;
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && body.current?.contains(focused)) focused.blur();
  }, [open]);

  return (
    <div className={styles.area}>
      <div className={styles.stage} data-open={open ? "" : undefined}>
        <div ref={body} className={styles.body} inert={!open}>
          {pages.map((page) => (
            <Activity
              key={page === "new-memory" ? `new-${formKey}` : page}
              mode={page === shown ? "visible" : "hidden"}
            >
              <DockedContent sheet={page} />
            </Activity>
          ))}
        </div>
      </div>
    </div>
  );
}

function DockedContent({ sheet }: { sheet: DockedSheet }) {
  switch (sheet) {
    case "list":
      return <ListPage />;
    case "sessions":
      return <SessionsSheet />;
    case "projects":
      return <ProjectsSheet />;
    case "handoffs":
      return <HandoffsSheet />;
    case "skills":
      return <SkillsSheet />;
    case "new-memory":
      return <NewMemoryPage />;
  }
}

function ListPage() {
  const [s] = useAppState();
  return (
    <div className={styles.listPage} data-detail={s.selectedMemoryId ? "" : undefined}>
      {s.organizer && (
        <div hidden={!!s.selectedMemoryId} className={styles.results}>
          <TopicOrganizer key={s.organizer.owner} scope={s.organizer} />
        </div>
      )}
      {(!s.organizer || s.selectedMemoryId) && (
        <div className={styles.results}>
          <MemoryBrowser />
        </div>
      )}
      <ReadingPanel />
    </div>
  );
}
