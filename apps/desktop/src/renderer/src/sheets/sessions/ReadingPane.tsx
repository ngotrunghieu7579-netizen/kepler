import type { Memory, ProjectRamp, SessionRowView } from "@kepler/backend/protocol";
import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import controls from "../../components/controls.module.css";
import { ProjectIcon } from "../../components/ProjectIcon";
import { SelectionGlide } from "../../components/SelectionGlide";
import { useContentChange } from "../../components/useContentChange";
import { agentName } from "../../data/agents";
import { useBulk } from "../../data/bulk";
import { useArchiveSession, useRestoreSession } from "../../data/mutations";
import { currentPlatform } from "../../data/platform";
import { useSession } from "../../data/queries";
import { useUndo } from "../../data/undo";
import { rpc } from "../../host";
import { KIND, quoted } from "../../panel/labels";
import { useAppState } from "../../state/app-state";

import { formatLength, STATUS_LABEL, sessionStatus, shortDay } from "../timeline";
import { AgentGlyph } from "./AgentGlyph";
import { modelName } from "./families";
import styles from "./ReadingPane.module.css";
import { TranscriptView } from "./TranscriptView";

export type PaneTab = "summary" | "transcript" | "memories";

/** How long a session stays chosen before anything that may queue its summary is asked for. */
const REST_MS = 350;

const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const firstLine = (text: string) => text.split("\n").find((line) => line.trim() !== "") ?? "";

/** The agents whose transcripts Kepler keeps: their sessions have a Transcript tab. */
const TRANSCRIPT_CLIENTS = new Set<SessionRowView["client"]>(["claude-code", "codex"]);

/**
 * The command that reopens a session in its agent, or null. Only for a session Kepler captured
 * from the agent's own files (it has a working folder): its id is then the agent's session id. A
 * session saved through Kepler's tools has an id of Kepler's own, which the agent wouldn't know.
 */
export function resumeCommand(
  s: Pick<SessionRowView, "id" | "client" | "cwd" | "parentSessionId" | "delegated">,
): string | null {
  if (!s.cwd || (s.client === "claude-code" && s.parentSessionId && !s.delegated)) return null;
  if (s.client === "claude-code") return `claude --resume ${s.id}`;
  if (s.client === "codex") return `codex resume ${s.id}`;
  return null;
}

/** What to do next, where the state's own label doesn't already say it. */
const PENDING_TEXT: Partial<Record<ReturnType<typeof sessionStatus>, string>> = {
  failed: "Open the session to retry.",
  waiting_for_claude: "Starts when Claude is available.",
  not_summarized: "Open the session for summary options.",
};

export interface PaneProject {
  name: string;
  ramp: ProjectRamp;
  surface?: string | null;
}

/**
 * The reading pane: one session's title, facts and actions, then Summary, Transcript and Memories
 * saved. The parent keys it by session id, so nothing of one session (scroll, find, what is open)
 * is carried to the next; the chosen tab and "Open all tool steps" are the sheet's and stay.
 */
export function ReadingPane({
  session: s,
  project,
  tab,
  onTab,
  openAll,
  onOpenAll,
  onOpenPage,
  onGone,
}: {
  session: SessionRowView;
  /** Its project, null for About me, undefined while the projects load. */
  project: PaneProject | null | undefined;
  tab: PaneTab;
  onTab(t: PaneTab, focusPanel: boolean): void;
  openAll: boolean;
  onOpenAll(open: boolean): void;
  onOpenPage(id: string): void;
  /** It was archived or restored, so it leaves this list: the list takes the focus back. */
  onGone(): void;
}) {
  const [, dispatch] = useAppState();
  const { notify } = useUndo();
  const titleId = useId();
  const panelId = useId();
  const tabsId = useId();
  const [rested, setRested] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setRested(true), REST_MS);
    return () => clearTimeout(timer);
  }, []);
  const hasTranscript = TRANSCRIPT_CLIENTS.has(s.client);
  const shownTab: PaneTab = tab === "transcript" && !hasTranscript ? "summary" : tab;

  // A summarized session is read at once (that never queues anything). One without a summary is
  // read only when Memories saved is asked for and the choice has rested: reading it queues its
  // summary, as opening its page does.
  const wantDetail = s.summarized || (shownTab === "memories" && rested);
  const detail = useSession(wantDetail ? s.id : null);
  const status = sessionStatus(s);
  const length = s.client !== "claude-desktop" ? formatLength(s.startedAt, s.endedAt) : null;
  const memories = detail.data?.memories;
  const resume = resumeCommand(s);

  const archive = useArchiveSession();
  const restore = useRestoreSession();
  const [error, setError] = useState<string | null>(null);
  const act = async (what: "archive" | "restore") => {
    setError(null);
    try {
      await (what === "archive" ? archive : restore).mutateAsync({ id: s.id });
      onGone();
    } catch (err) {
      setError(`Couldn't ${what} it. ${message(err)}`);
    }
  };
  const copyResume = async (command: string) => {
    try {
      await navigator.clipboard.writeText(command);
      notify(`Copied: ${command}`);
    } catch {
      notify(`Couldn't copy. The command is ${command}`);
    }
  };

  const [panel, setPanel] = useState<HTMLDivElement | null>(null);
  // On Mac only the panel fades as the tab changes, below a tab strip that stays bright.
  const fading = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    fading.current = panel;
  });
  useContentChange(fading, currentPlatform() === "darwin" ? shownTab : null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each tab starts at its top
  useLayoutEffect(() => {
    if (panel) panel.scrollTop = 0;
  }, [shownTab, panel]);

  const tabs: { id: PaneTab; label: ReactNode; count?: number }[] = [
    { id: "summary", label: "Summary" },
    ...(hasTranscript ? [{ id: "transcript" as const, label: "Transcript" }] : []),
    {
      id: "memories",
      label: (
        <>
          <span className={styles.long}>Memories saved</span>
          <span className={styles.short}>Memories</span>
        </>
      ),
      count: memories?.length,
    },
  ];

  return (
    <section className={styles.pane} aria-labelledby={titleId}>
      <header className={styles.head}>
        <h2 className={styles.title} id={titleId}>
          {s.title}
        </h2>
        <div className={styles.factsRow}>
          <div className={styles.facts}>
            <span className={styles.fact}>
              <AgentGlyph client={s.client} />
              {modelName(s.model) || agentName(s.client)}
            </span>
            <span className={styles.fact}>
              <ProjectIcon
                project={
                  project
                    ? { ...project, color: project.ramp, surface: project.surface ?? null }
                    : null
                }
              />
              {/* A session of a project whose name hasn't loaded yet is not "About me". */}
              {project === null ? "About me" : (project?.name ?? "")}
            </span>
            <span className={styles.fact}>
              <span className={styles.label}>Started</span>
              <time dateTime={s.startedAt}>
                {shortDay(new Date(s.startedAt), new Date())}, {clock.format(new Date(s.startedAt))}
              </time>
            </span>
            {length && (
              <span className={styles.fact}>
                <span className={styles.label}>Length</span>
                <span className={styles.num}>{length}</span>
              </span>
            )}
          </div>
          <div className={styles.actions}>
            {resume && (
              <button
                type="button"
                className={styles.button}
                title={resume}
                onClick={() => void copyResume(resume)}
              >
                Copy resume command
              </button>
            )}
            <button type="button" className={styles.button} onClick={() => onOpenPage(s.id)}>
              Open session
            </button>
            {s.archived ? (
              <button
                type="button"
                className={styles.button}
                aria-label={`Restore ${quoted(s.title)}`}
                disabled={restore.isPending}
                onClick={() => void act("restore")}
              >
                Restore
              </button>
            ) : (
              <button
                type="button"
                className={styles.button}
                disabled={archive.isPending}
                onClick={() => void act("archive")}
              >
                Archive
              </button>
            )}
          </div>
        </div>
        {error && (
          <p className={controls.error} role="alert">
            {error}
          </p>
        )}
      </header>

      <Tabs
        id={tabsId}
        panelId={panelId}
        tabs={tabs}
        value={shownTab}
        onChange={(t, fromKeys) => onTab(t, fromKeys)}
      />

      <div
        ref={setPanel}
        id={panelId}
        className={styles.panel}
        role="tabpanel"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a tab panel is a Tab stop (APG), and it scrolls by keyboard
        tabIndex={0}
        aria-labelledby={`${tabsId}-${shownTab}`}
        data-pane-panel=""
      >
        {shownTab === "summary" && (
          <Summary
            session={s}
            status={status}
            summary={detail.data?.summary ?? null}
            loading={s.summarized && detail.isPending}
            error={detail.isError ? detail.error.message : null}
            onEdit={(id) => dispatch({ type: "selectMemory", id, intent: "edit" })}
          />
        )}
        {shownTab === "memories" && (
          <Memories
            memories={memories}
            loading={!wantDetail || detail.isPending}
            error={detail.isError ? detail.error.message : null}
            onOpen={(id) => dispatch({ type: "selectMemory", id })}
          />
        )}
        {shownTab === "transcript" &&
          (rested ? (
            <TranscriptView
              sessionId={s.id}
              client={s.client}
              scroller={panel}
              openAll={openAll}
              onOpenAll={onOpenAll}
            />
          ) : (
            <p className={styles.note} role="status">
              Loading the transcript…
            </p>
          ))}
      </div>
    </section>
  );
}

/** The tabs: a sunken track with a raised thumb that slides to the chosen one. */
function Tabs({
  id,
  panelId,
  tabs,
  value,
  onChange,
}: {
  id: string;
  panelId: string;
  tabs: { id: PaneTab; label: ReactNode; count?: number }[];
  value: PaneTab;
  onChange(t: PaneTab, fromKeys: boolean): void;
}) {
  const mac = currentPlatform() === "darwin";
  const track = useRef<HTMLDivElement>(null);
  const [thumb, setThumb] = useState<{ x: number; w: number } | null>(null);
  const at = Math.max(
    0,
    tabs.findIndex((t) => t.id === value),
  );
  const counts = tabs.map((t) => t.count ?? "").join();
  // biome-ignore lint/correctness/useExhaustiveDependencies: a count arriving changes the widths
  useLayoutEffect(() => {
    if (mac) return;
    const measure = () => {
      const el = track.current?.querySelectorAll<HTMLElement>('[role="tab"]')[at];
      // offsetLeft is from the track's padding edge, where the thumb's left: 0 is too.
      if (el) setThumb({ x: el.offsetLeft, w: el.offsetWidth });
    };
    measure();
    const box = track.current;
    if (!box || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, [at, counts, mac]);

  const onKey = (event: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[event.key];
    if (to === undefined || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    const at = (to + tabs.length) % tabs.length;
    const next = tabs[at];
    if (!next) return;
    onChange(next.id, false);
    track.current?.querySelectorAll<HTMLElement>('[role="tab"]')[at]?.focus();
  };

  return (
    <div ref={track} className={styles.tabs} role="tablist" aria-label="Session views">
      {mac && <SelectionGlide />}
      {thumb && (
        <span
          className={styles.thumb}
          style={{ "--x": `${thumb.x}px`, width: thumb.w } as CSSProperties}
          aria-hidden="true"
        />
      )}
      {tabs.map((t, i) => (
        <button
          key={t.id}
          id={`${id}-${t.id}`}
          type="button"
          role="tab"
          aria-selected={t.id === value}
          aria-controls={panelId}
          tabIndex={t.id === value ? 0 : -1}
          className={styles.tab}
          onClick={() => onChange(t.id, false)}
          onKeyDown={(e) => onKey(e, i)}
        >
          {t.label}
          {t.count !== undefined && <span className={styles.num}>{t.count.toLocaleString()}</span>}
        </button>
      ))}
    </div>
  );
}

function Summary({
  session,
  status,
  summary,
  loading,
  error,
  onEdit,
}: {
  session: SessionRowView;
  status: ReturnType<typeof sessionStatus>;
  summary: Memory | null;
  loading: boolean;
  error: string | null;
  onEdit(id: string): void;
}) {
  return (
    <div className={styles.summary}>
      {summary ? (
        <>
          <p className={styles.summaryText}>{summary.body}</p>
          <button type="button" className={styles.button} onClick={() => onEdit(summary.id)}>
            Edit summary
          </button>
        </>
      ) : status !== "summarized" ? (
        <div className={styles.pending}>
          <span className={styles.state} data-status={status}>
            {STATUS_LABEL[status]}
          </span>
          {PENDING_TEXT[status] && <p className={styles.note}>{PENDING_TEXT[status]}</p>}
        </div>
      ) : error ? (
        <p className={styles.note} role="alert">
          Couldn't load the summary. {error}
        </p>
      ) : loading ? (
        <p className={styles.note} role="status">
          Loading the summary…
        </p>
      ) : (
        <p className={styles.note}>{session.gist ?? ""}</p>
      )}
    </div>
  );
}

/** The memories saved during the session: the kind in words, never a colour (space spec §10.2). */
function Memories({
  memories,
  loading,
  error,
  onOpen,
}: {
  memories: Memory[] | undefined;
  loading: boolean;
  error: string | null;
  onOpen(id: string): void;
}) {
  if (error) {
    return (
      <div className={styles.summary}>
        <p className={styles.note} role="alert">
          Couldn't load them. {error}
        </p>
      </div>
    );
  }
  if (!memories) {
    return (
      <div className={styles.summary}>
        <p className={styles.note} role="status">
          {loading ? "Loading…" : ""}
        </p>
      </div>
    );
  }
  return (
    <div className={styles.summary}>
      {memories.length === 0 ? (
        <p className={styles.note}>No memories saved.</p>
      ) : (
        <ul className={styles.memories}>
          {memories.map((m) => (
            <li key={m.id}>
              <button type="button" className={styles.memory} onClick={() => onOpen(m.id)}>
                <span className={styles.memoryText}>
                  <span className={styles.memoryTitle}>{m.title}</span>
                  <span className={styles.memoryLine}>{firstLine(m.body)}</span>
                </span>
                <span className={styles.memoryKind}>
                  {m.archived ? `${KIND[m.kind]}, archived` : KIND[m.kind]}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const plural = (n: number, one: string, many: string) =>
  `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** A fold of short sessions: what they are, and Archive all as one bulk with one Undo (UI-19). */
export function FoldPane({
  title,
  sessions,
  onGone,
}: {
  title: string;
  sessions: SessionRowView[];
  onGone(): void;
}) {
  const { run, progress } = useBulk();
  const [error, setError] = useState<string | null>(null);
  const titleId = useId();
  const archiveAll = async () => {
    setError(null);
    const result = await run(sessions, (s) => rpc.call("archiveSession", { id: s.id }), {
      label: (done) =>
        done.length === 1
          ? `Archived ${quoted(done[0]?.title ?? "")}`
          : `Archived ${done.length} sessions`,
      undoOne: (s) => rpc.call("restoreSession", { id: s.id }),
    });
    if (result.failed > 0) {
      setError(
        `Couldn't archive ${result.failed} of ${sessions.length}. ${result.error ?? ""}`.trim(),
      );
    } else onGone();
  };
  return (
    <section className={styles.pane} aria-labelledby={titleId}>
      <header className={styles.head}>
        <p className={styles.kicker}>
          {plural(sessions.length, "short session", "short sessions")}
        </p>
        <h2 className={styles.title} id={titleId}>
          {title}
        </h2>
        <div className={styles.summary} data-flush="">
          <p className={styles.note}>Each under five minutes, never summarized.</p>
          {error && (
            <p className={controls.error} role="alert">
              {error}
            </p>
          )}
          <button
            type="button"
            className={styles.button}
            disabled={progress !== null}
            onClick={() => void archiveAll()}
          >
            {progress
              ? `Archiving ${progress.done} of ${progress.total}…`
              : `Archive all ${sessions.length}`}
          </button>
        </div>
      </header>
    </section>
  );
}

/** Nothing to read: no session matches, or the list is empty. */
export function BlankPane({ text }: { text: string }) {
  return (
    <section className={styles.pane} aria-label="Session">
      <p className={styles.blank}>{text}</p>
    </section>
  );
}
