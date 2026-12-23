import type { Memory, MemoryDetail, MemoryTrace } from "@kepler/backend/protocol";
import { type MouseEvent, useEffect, useId, useRef, useState } from "react";
import controls from "../components/controls.module.css";
import { BackIcon, ChevronIcon, ClearIcon, EditIcon, HistoryIcon } from "../components/icons";
import { measureOf, ResizeHandle } from "../components/ResizeHandle";
import { fitSize, useStoredSize, useWindowWidth } from "../components/sizes";
import { useContentChange } from "../components/useContentChange";
import { useUpdateMemory, useUpdateSession } from "../data/mutations";
import { useMemory, useMemoryTrace, useProjects, useRefreshReferences } from "../data/queries";
import { RpcError } from "../rpc";
import { MemoryBody } from "../sheets/docs/MemoryBody";
import { useLinger } from "../shell/useLinger";
import { useAppState } from "../state/app-state";
import { Connections, SupersedesNotice } from "./Connections";
import { loadDraft } from "./drafts";
import { FailedWhy } from "./FailedWhy";
import { History } from "./History";
import { BY, CHOOSABLE_KINDS, formatDay, KIND } from "./labels";
import { MemoryEditor } from "./MemoryEditor";
import { MergeFlow, MoreMenu } from "./MoreMenu";
import styles from "./ReadingPanel.module.css";

type MemoryKind = Memory["kind"];

type View = "memory" | "history" | "merge";

/** The panel's default widths (420px, and 640px for History); its left edge resizes each. */
const PANEL_WIDTH = 420;
const PANEL_WIDTH_WIDE = 640;
const PANEL_MIN = 340;
const PANEL_MIN_WIDE = 480;
/** The panel is flush to the window's right edge, with nothing between it and a sheet beside it. */
const PANEL_MARGIN = 0;
/** A sheet or the Settings window beside the panel never gets narrower than this. */
export const SHEET_MIN = 320;
/** The rail (48px, --rail-width): sheets are flush to it. */
const SHEET_MARGIN = 48;
/** The panel leaves this much of the window on its left: a whole sheet, with both margins. */
const PANEL_LEAVES = SHEET_MIN + SHEET_MARGIN + PANEL_MARGIN;

/**
 * How wide the panel is in a window `viewport` px wide: the stored width (or the default), fitted
 * so it never leaves less than a whole sheet beside it. The room wins over the panel's own
 * minimum: in a narrow window History takes the reading column's width instead of its own.
 */
export function panelWidth(stored: number | null, wide: boolean, viewport: number): number {
  const fallback = wide ? PANEL_WIDTH_WIDE : PANEL_WIDTH;
  return fitSize(stored ?? fallback, wide ? PANEL_MIN_WIDE : PANEL_MIN, viewport - PANEL_LEAVES);
}
/** How long the panel takes to slide away (--dur: one step faster than it slides in). */
const CLOSE_MS = 240;
/**
 * The reading panel: the memory detail screen, sliding in on the right when a memory is
 * selected. Read, edit in place, history (the panel widens), links,
 * merge, archive, delete forever. Esc is the window's (useShortcuts): it closes the panel.
 */
export function ReadingPanel() {
  const [state] = useAppState();
  const id = state.selectedMemoryId;
  const [view, setView] = useState<View>("memory");
  const [viewFor, setViewFor] = useState(id);
  // A different memory opens on its text, not on the last one's history. Closing keeps the view
  // while the panel slides away, and resets it once the panel is gone.
  if (viewFor !== id && id !== null) {
    setViewFor(id);
    setView("memory");
  }
  // A new memory has its own page now (sheets/NewMemoryPage), not this panel.
  const open = id !== null;
  const wide = view === "history";
  // Reading and History keep their own widths, each dragged from the panel's left edge.
  const [stored, setStored, resetStored] = useStoredSize(wide ? "panel.history" : "panel");
  // Fitted on every render and on every window resize: a size stored on a wider screen shrinks.
  const viewport = useWindowWidth();
  const width = panelWidth(stored, wide, viewport);
  const panel = useRef<HTMLElement>(null);
  // What the panel shows: while it closes, the last memory stays (inert) and slides away with it.
  const shown = useLinger(id, CLOSE_MS);
  const closing = !open;

  // A sheet behind the panel makes room for it: it ends where the panel begins (the stage and the
  // Settings window). `width` already leaves a whole sheet beside it (panelWidth). The sheet glides
  // to the new room only while the panel is open (--panel-glide, the panel's own glide: arriving,
  // widening); the panel leaving removes both, so the sheet takes its room back at once, under the
  // panel sliding away, instead of re-laying out every frame after it is gone.
  useEffect(() => {
    if (!open) return;
    const root = document.documentElement.style;
    root.setProperty("--panel-room", `${width + PANEL_MARGIN}px`);
    root.setProperty("--panel-glide", "var(--glide)");
    return () => {
      root.removeProperty("--panel-room");
      root.removeProperty("--panel-glide");
    };
  }, [open, width]);

  useFocusReturn(panel, open);

  if (shown === null) {
    if (viewFor !== null) {
      setViewFor(null);
      setView("memory");
    }
    return null;
  }

  return (
    <aside
      ref={panel}
      className={styles.panel}
      style={{ width }}
      data-wide={wide ? "" : undefined}
      data-reading-panel=""
      data-closing={closing ? "" : undefined}
      inert={closing}
      // The panel is where the focus lands when it opens (useFocusReturn); not a Tab stop.
      tabIndex={-1}
      aria-label="Memory"
    >
      <ResizeHandle
        edge="left"
        label={wide ? "Resize the history panel" : "Resize the reading panel"}
        onReset={resetStored}
        x={{
          value: width,
          measure: measureOf(panel, "width"),
          min: Math.min(wide ? PANEL_MIN_WIDE : PANEL_MIN, viewport - PANEL_LEAVES),
          max: () => window.innerWidth - PANEL_LEAVES,
          onChange: setStored,
          grow: -1,
        }}
      />
      {shown && <ExistingMemory key={shown} id={shown} view={view} setView={setView} />}
    </aside>
  );
}

/**
 * The panel takes the focus when it opens (unless something in it, the editor, already has it) and
 * gives it back to what had it before, the row, button or moon that opened it, when it closes, if
 * the focus would otherwise be lost (in the closing panel, or on the page itself). UI-27.
 */
function useFocusReturn(panel: { current: HTMLElement | null }, open: boolean) {
  // The last thing focused outside the panel: the opener, by the time the panel opens.
  const outside = useRef<HTMLElement | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target;
      if (target instanceof HTMLElement && !panel.current?.contains(target))
        outside.current = target;
    };
    document.addEventListener("focusin", onFocusIn);
    return () => document.removeEventListener("focusin", onFocusIn);
  }, [panel]);

  const wasOpen = useRef(false);
  useEffect(() => {
    if (open === wasOpen.current) return;
    wasOpen.current = open;
    const active = document.activeElement;
    const inPanel = active instanceof Node && panel.current?.contains(active) === true;
    if (open) {
      // Opened by a click on the space (nothing focused): there is nothing to give the focus back
      // to. Opened from the planet view's list, the row is already gone (the panel takes the
      // list's place in the same commit): it is the last thing focused outside (C-M4).
      const goneRow =
        outside.current && !outside.current.isConnected && outside.current.dataset.rowId
          ? outside.current
          : null;
      opener.current = inPanel
        ? outside.current
        : active instanceof HTMLElement && active !== document.body
          ? active
          : goneRow;
      if (!inPanel) panel.current?.focus({ preventScroll: true });
      return;
    }
    const lost = inPanel || active === null || active === document.body;
    const back = opener.current?.isConnected ? opener.current : rowAgain(opener.current);
    opener.current = null;
    if (lost && back?.isConnected) back.focus({ preventScroll: true });
  }, [open, panel]);
}

/** The planet view's list draws its rows anew when it comes back: the row for the same memory. */
function rowAgain(gone: HTMLElement | null): HTMLElement | null {
  const id = gone?.dataset.rowId;
  if (!id) return null;
  for (const row of document.querySelectorAll<HTMLElement>("[data-row-id]"))
    if (row.dataset.rowId === id) return row;
  return null;
}

/** Close, or in a planet view Back: the panel then gives its place back to the planet's list. */
function CloseButton() {
  const [state, dispatch] = useAppState();
  const back = state.focus.kind !== "system" && state.webgl && state.sheet === null;
  return (
    <button
      type="button"
      className={controls.icon}
      aria-label={back ? "Back to the list" : "Close"}
      // A new memory with text asks first (app-state).
      onClick={() => dispatch({ type: "selectMemory", id: null })}
    >
      {back ? <BackIcon /> : <ClearIcon />}
    </button>
  );
}

function ExistingMemory({
  id,
  view,
  setView,
}: {
  id: string;
  view: View;
  setView(view: View): void;
}) {
  const [state, dispatch] = useAppState();
  const scroll = useRef<HTMLDivElement>(null);
  const query = useMemory(id);
  const editing = state.editing === "existing";
  useContentChange(scroll, editing ? "edit" : view);
  // Once while this memory is open, whichever view shows: its pull requests are checked again.
  useRefreshReferences(id);

  // Text left unsaved last time (the panel closed, the back end restarted) opens as it was.
  useEffect(() => {
    if (loadDraft(id)) dispatch({ type: "editMemory" });
  }, [id, dispatch]);

  // Editing happens on the memory itself, so E from History or Merge goes back to it.
  useEffect(() => {
    if (editing) setView("memory");
  }, [editing, setView]);

  // While the host restarts the last answer stays on screen; only a first load shows a state.
  const detail = query.data;
  if (!detail) {
    const gone = query.error instanceof RpcError && query.error.code === "not_found";
    return (
      <>
        <header className={styles.header} data-caption="">
          <div className={styles.meta} />
          <div className={styles.tools}>
            <CloseButton />
          </div>
        </header>
        <p className={styles.state}>
          {gone
            ? "This memory is gone. It may have been deleted forever."
            : query.isError
              ? `Couldn't open this memory. ${query.error.message}`
              : "Opening…"}
        </p>
      </>
    );
  }

  const { memory, project } = detail;
  const openProject = () => project && dispatch({ type: "focusProject", id: project.id });

  return (
    <>
      <header className={styles.header} data-caption="">
        <div className={styles.meta}>
          {project ? (
            <button type="button" className={styles.project} onClick={openProject}>
              {project.name}
            </button>
          ) : (
            <span className={styles.projectName}>About me</span>
          )}
          <span className={styles.saved}>
            {`Saved by ${BY[memory.source]}, ${formatDay(memory.createdAt)}`}
          </span>
        </div>
        <div className={styles.tools}>
          {!editing && view === "memory" && (
            <button
              type="button"
              className={controls.icon}
              aria-label="Edit"
              title="Edit (E)"
              onClick={() => dispatch({ type: "editMemory" })}
            >
              <EditIcon />
            </button>
          )}
          {!editing && view !== "merge" && (
            <button
              type="button"
              className={controls.icon}
              aria-label="History"
              aria-pressed={view === "history"}
              onClick={() => setView(view === "history" ? "memory" : "history")}
            >
              <HistoryIcon />
            </button>
          )}
          {!editing && view === "memory" && (
            <MoreMenu memory={memory} onMerge={() => setView("merge")} />
          )}
          <CloseButton />
        </div>
      </header>
      <div className={styles.scroll} ref={scroll}>
        {view === "history" && !editing && (
          <>
            <button type="button" className={controls.button} onClick={() => setView("memory")}>
              <BackIcon />
              Back to the memory
            </button>
            <h2 className={styles.historyTitle}>{memory.title}</h2>
            <History memory={memory} />
          </>
        )}
        {view === "merge" && !editing && (
          <MergeFlow memory={memory} onDone={() => setView("memory")} />
        )}
        {(view === "memory" || editing) &&
          (editing ? <MemoryEditor memory={memory} /> : <Reading detail={detail} />)}
      </div>
    </>
  );
}

/** Reading mode. A click on the text edits it, unless the click was selecting some of it. */
function Reading({ detail }: { detail: MemoryDetail }) {
  const [, dispatch] = useAppState();
  const { memory } = detail;

  const editOnClick = (event: MouseEvent) => {
    if (event.button !== 0) return;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed) return;
    dispatch({ type: "editMemory" });
  };

  return (
    <>
      {memory.archived && (
        <p className={styles.notice}>Archived. It's hidden from the space, search and briefings.</p>
      )}
      <SupersedesNotice links={detail.links} />
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: the Edit button and E are the keyboard way in; a click on the text is a shortcut */}
      <article className={styles.text} onClick={editOnClick}>
        <h2 className={styles.title}>{memory.title}</h2>
        {memory.failedWhy && <FailedWhy why={memory.failedWhy} tag />}
        <MemoryBody className={styles.body} body={memory.body} />
      </article>
      <Details detail={detail} />
      <FromSession detail={detail} />
      <Connections detail={detail} />
    </>
  );
}

type TracedSession = NonNullable<MemoryTrace["sessions"]>[number];
type SkillUse = TracedSession["skills"][number];

/** The session that wrote the newest of the memory's versions that has one. */
function newestSession(trace: MemoryTrace | null | undefined): TracedSession | undefined {
  let newest: TracedSession | undefined;
  for (const s of trace?.sessions ?? [])
    if (!newest || Math.max(...s.versions) > Math.max(...newest.versions)) newest = s;
  return newest;
}

/** Each skill once, in the order the session first used it. */
function distinctSkills(skills: SkillUse[]): SkillUse[] {
  const seen = new Set<string>();
  return skills.filter((s) => {
    const key = `${s.name}\u0000${s.version ?? ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Where the memory came from: the session it was saved in (as before), or else the session that
 * wrote its newest version. When that session used skills, a disclosure lists them, each with the
 * version it loaded.
 */
export function FromSession({
  detail,
  openSession,
}: {
  detail: MemoryDetail;
  openSession?: (id: string) => boolean;
}) {
  const [, dispatch] = useAppState();
  const trace = useMemoryTrace(detail.memory.id);
  const [open, setOpen] = useState(false);
  const listId = useId();
  const traced = detail.session
    ? trace.data?.sessions?.find((s) => s.id === detail.session?.id)
    : newestSession(trace.data);
  const session = detail.session ?? (traced && { id: traced.id, title: traced.title });
  if (!session) return null;
  const skills = distinctSkills(traced?.skills ?? []);
  return (
    <div className={styles.session}>
      <p className={styles.from}>
        From the session{" "}
        <button
          type="button"
          className={styles.inlineLink}
          onClick={() => {
            if (!openSession?.(session.id))
              dispatch({ type: "openSheet", sheet: "sessions", target: session.id });
          }}
        >
          {session.title ?? "Untitled session"}
        </button>
      </p>
      {skills.length > 0 && (
        <button
          type="button"
          className={styles.skillsToggle}
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          onClick={() => setOpen((was) => !was)}
        >
          <span className={styles.chevron} data-open={open ? "" : undefined}>
            <ChevronIcon />
          </span>
          Skills used, <span className={styles.count}>{skills.length}</span>
        </button>
      )}
      {open && skills.length > 0 && (
        <ul id={listId} className={styles.skills} aria-label="Skills used">
          {skills.map((s) => (
            <li key={`${s.name}-${s.version ?? "unknown"}`}>
              {s.version === null
                ? `${s.name}, version unknown`
                : `${s.name}, version ${s.version}`}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Kind, project and pin, each changed as its own version. */
function Details({ detail }: { detail: MemoryDetail }) {
  const { memory } = detail;
  const projects = useProjects();
  const update = useUpdateMemory();
  const updateSession = useUpdateSession();
  const [error, setError] = useState<string | null>(null);
  const summary = memory.kind === "session_summary";
  const pending = update.isPending || updateSession.isPending;

  const change = async (fields: {
    kind?: MemoryKind;
    project?: string | null;
    pinned?: boolean;
  }) => {
    setError(null);
    try {
      // A session summary never moves alone: its session goes, and the host moves the summary
      // with it, so the two can't disagree (UI-51).
      if (summary && fields.project !== undefined && memory.sessionId) {
        await updateSession.mutateAsync({ id: memory.sessionId, project: fields.project });
        return;
      }
      await update.mutateAsync({ id: memory.id, ...fields });
    } catch (err) {
      setError(`Couldn't change it. ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (
    <div className={styles.details}>
      <label className={styles.detail}>
        <span className={styles.detailLabel}>Kind</span>
        <select
          className={controls.select}
          value={memory.kind}
          disabled={summary || pending}
          onChange={(e) => void change({ kind: e.target.value as MemoryKind })}
        >
          {summary && <option value="session_summary">{KIND.session_summary}</option>}
          {CHOOSABLE_KINDS.map((kind) => (
            <option key={kind} value={kind}>
              {KIND[kind]}
            </option>
          ))}
        </select>
      </label>
      <label className={styles.detail}>
        <span className={styles.detailLabel}>Project</span>
        <select
          className={controls.select}
          value={memory.projectId ?? ""}
          disabled={pending || (summary && !memory.sessionId)}
          onChange={(e) => void change({ project: e.target.value || null })}
        >
          <option value="">About me</option>
          {detail.project && !projects.data?.some((p) => p.id === detail.project?.id) && (
            <option value={detail.project.id}>{detail.project.name}</option>
          )}
          {projects.data?.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <label className={styles.detail}>
        <span className={styles.detailLabel}>Pinned</span>
        <input
          type="checkbox"
          className={styles.check}
          checked={memory.pinned}
          disabled={pending}
          onChange={(e) => void change({ pinned: e.target.checked })}
        />
        <span className={styles.detailHint}>Always in the briefing</span>
      </label>
      {error && (
        <p className={controls.error} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
