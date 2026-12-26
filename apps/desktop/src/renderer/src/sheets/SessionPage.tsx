// biome-ignore-all lint/a11y/useKeyWithClickEvents: the Edit summary button is the keyboard way in; a click on the text is a shortcut
// biome-ignore-all lint/a11y/noStaticElementInteractions: same: the click on the summary text is a shortcut

import type { Memory, SessionDetailView, SessionView } from "@kepler/backend/protocol";
import { type MouseEvent, type ReactNode, useEffect, useRef, useState } from "react";
import controls from "../components/controls.module.css";
import { BackIcon, EditIcon } from "../components/icons";
import { contextMenu } from "../components/native";
import { useMemoryMenu } from "../data/memory-menu";
import {
  useArchiveMemory,
  useArchiveSession,
  useRestoreMemory,
  useRestoreSession,
  useRetrySummary,
  useSummarizeAgain,
  useUpdateSession,
} from "../data/mutations";
import { useProjects, useSession, useSessions } from "../data/queries";
import { formatMoment, KIND, quoted, WHO } from "../panel/labels";
import { RpcError } from "../rpc";
import { useBackStep } from "../shell/back-steps";
import { useAppState } from "../state/app-state";
import styles from "./SessionPage.module.css";
import { modelName } from "./sessions/families";
import { Transcript } from "./Transcript";
import { formatLength, type SessionStatus, sessionStatus } from "./timeline";

/** The Settings section for "Claude isn't ready": the one the status chip opens for it. */
export const CLAUDE_NOT_READY_SECTION = "summaries";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const firstLine = (text: string) => text.split("\n").find((line) => line.trim() !== "") ?? "";

/**
 * One session: its summary (edited in the reading panel, like any memory), the memories taken
 * from it, and for Claude Code the transcript. The summary's state is said at the top; Retry,
 * Summarize again, the project picker, Open folder and Archive are here.
 */
export function SessionPage({
  id,
  onBack,
  embedded = false,
}: {
  id: string;
  onBack(): void;
  embedded?: boolean;
}) {
  const [, dispatch] = useAppState();

  // Page 1 always: without a page a summarized session sends no transcript, and whether there
  // is one (and how many pages) would be unknown. It is the first page the transcript shows too.
  const query = useSession(id, 1);
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  const detail = query.data;
  const output = useSessions().data?.find((r) => r.id === id);

  if (!detail) {
    const gone = query.error instanceof RpcError && query.error.code === "not_found";
    return (
      <div className={styles.page} data-embedded={embedded || undefined}>
        <div data-caption={embedded ? undefined : ""} className={styles.bar}>
          {!embedded && <BackButton onBack={onBack} />}
        </div>
        <p className={styles.state} role={query.isError ? "alert" : "status"}>
          {gone
            ? "This session is gone."
            : query.isError
              ? `Couldn't open this session. ${query.error.message}`
              : "Opening…"}
        </p>
      </div>
    );
  }

  const { session, summary } = detail;
  const status = sessionStatus(session);
  const transcriptThere = detail.transcript.available;
  // Codex sessions are captured like Claude Code's: a transcript, a folder, a length.
  const code = session.client === "claude-code" || session.client === "codex";

  return (
    <div className={styles.page} data-embedded={embedded || undefined}>
      <div data-caption={embedded ? undefined : ""} className={styles.bar}>
        {!embedded && <BackButton onBack={onBack} />}
        <Actions session={session} status={status} canSummarize={transcriptThere} onBack={onBack} />
      </div>
      <div className={styles.scroller} ref={setScroller} data-session-scroller="">
        <div className={styles.column}>
          <Heading detail={detail} model={modelName(output?.model)} />
          {session.archived && (
            <p className={styles.notice}>Archived. Hidden from the timeline and briefings.</p>
          )}
          <StatusNote
            session={session}
            status={status}
            hasSummary={summary !== null}
            transcriptThere={transcriptThere}
            onSettings={() =>
              dispatch({ type: "openSheet", sheet: "settings", target: CLAUDE_NOT_READY_SECTION })
            }
          />
          {summary && <Summary summary={summary} />}
          <Memories memories={detail.memories} />
          {!!output?.code?.length && (
            <section className={styles.section}>
              <h2 className={styles.sectionTitle}>Code</h2>
              {output.code.map((c) => (
                <p key={c.kind + c.ref}>
                  <code>
                    {c.kind === "pr" ? "#" : ""}
                    {c.ref}
                  </code>{" "}
                  {c.title} {c.repo}
                </p>
              ))}
            </section>
          )}
          {!!output?.skills?.length && (
            <section className={styles.section}>
              <h2 className={styles.sectionTitle}>Skills used</h2>
              <div className={styles.skills}>
                {output.skills.map((skill) => (
                  <button
                    type="button"
                    className={controls.secondary}
                    key={skill.name + skill.skillId}
                    onClick={() =>
                      dispatch({
                        type: "openSheet",
                        sheet: "skills",
                        target: skill.skillId ?? undefined,
                      })
                    }
                  >
                    {skill.name}
                  </button>
                ))}
              </div>
            </section>
          )}
          <details className={styles.briefing}>
            <summary>What it knew</summary>
            {detail.briefings?.length ? (
              detail.briefings.map((b) => (
                <section key={b.at + b.source}>
                  <small>{formatMoment(b.at)}</small>
                  <pre>{b.text}</pre>
                </section>
              ))
            ) : (
              <p>No briefing was recorded for this session.</p>
            )}
          </details>
          {code && (
            <section className={styles.section} aria-labelledby={`${id}-transcript`}>
              <h2 className={styles.sectionTitle} id={`${id}-transcript`}>
                Transcript
              </h2>
              <Transcript sessionId={id} scroller={scroller} />
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

/** Focus lands on it when the page opens: the row that was clicked is gone. */
function BackButton({ onBack }: { onBack(): void }) {
  useBackStep(onBack);
  const [{ sessionParent }] = useAppState();
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => button.current?.focus(), []);
  return (
    <button ref={button} type="button" className={controls.button} onClick={onBack}>
      <BackIcon />
      {sessionParent ? "Project sessions" : "All sessions"}
    </button>
  );
}

/** The title, who and when, and the project picker. */
function Heading({ detail, model }: { detail: SessionDetailView; model: string }) {
  const { session } = detail;
  const length = formatLength(session.startedAt, session.endedAt);
  return (
    <header className={styles.heading}>
      <h2 className={styles.title}>{session.title}</h2>
      <div className={styles.facts}>
        <span>{model || WHO[session.client]}</span>
        <time dateTime={session.startedAt}>{formatMoment(session.startedAt)}</time>
        {length && <span>{length}</span>}
        <ProjectPicker session={session} />
      </div>
    </header>
  );
}

/** Moving the session moves the memories taken from it too (the host does both). */
function ProjectPicker({ session }: { session: SessionView }) {
  const projects = useProjects(true);
  const update = useUpdateSession();
  const [error, setError] = useState<string | null>(null);
  const list = projects.data ?? [];
  const here = list.find((p) => p.id === session.projectId);

  const move = async (value: string) => {
    setError(null);
    try {
      await update.mutateAsync({ id: session.id, project: value === "" ? null : value });
    } catch (err) {
      setError(`Couldn't move it. ${message(err)}`);
    }
  };

  return (
    <>
      <label className={styles.picker}>
        <span>Project</span>
        <select
          className={controls.select}
          value={session.projectId ?? ""}
          disabled={update.isPending}
          onChange={(event) => void move(event.target.value)}
        >
          <option value="">About me</option>
          {list
            .filter((p) => !p.archived || p.id === here?.id)
            .map((p) => (
              <option key={p.id} value={p.id}>
                {p.archived ? `${p.name} (archived)` : p.name}
              </option>
            ))}
        </select>
      </label>
      {error && (
        <p className={`${controls.error} ${styles.wide}`} role="alert">
          {error}
        </p>
      )}
    </>
  );
}

/** Summarize again, Open folder, and Archive or Restore. */
function Actions({
  session,
  status,
  canSummarize,
  onBack,
}: {
  session: SessionView;
  status: SessionStatus;
  canSummarize: boolean;
  onBack(): void;
}) {
  const again = useSummarizeAgain();
  const archive = useArchiveSession();
  const restore = useRestoreSession();
  const [error, setError] = useState<string | null>(null);

  const run = async (work: () => Promise<unknown>, failed: string) => {
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(`${failed} ${message(err)}`);
    }
  };

  const openFolder = async (cwd: string) => {
    setError(null);
    try {
      await window.kepler.openFolder(cwd);
    } catch (err) {
      setError(`Couldn't open the folder. ${message(err)}`);
    }
  };

  return (
    <div className={styles.actions}>
      {error && (
        <p className={controls.error} role="alert">
          {error}
        </p>
      )}
      {canSummarize && session.summarized && status === "summarized" && (
        <button
          type="button"
          className={controls.button}
          disabled={again.isPending}
          onClick={() =>
            void run(() => again.mutateAsync({ session_id: session.id }), "Couldn't start it.")
          }
        >
          Summarize again
        </button>
      )}
      {session.client !== "claude-desktop" && session.cwd && (
        <button
          type="button"
          className={controls.button}
          onClick={() => void openFolder(session.cwd as string)}
        >
          Open folder
        </button>
      )}
      {session.archived ? (
        <button
          type="button"
          className={controls.button}
          disabled={restore.isPending}
          onClick={() =>
            void run(() => restore.mutateAsync({ id: session.id }), "Couldn't restore it.")
          }
        >
          Restore
        </button>
      ) : (
        <button
          type="button"
          className={controls.button}
          disabled={archive.isPending}
          onClick={() =>
            void run(async () => {
              await archive.mutateAsync({ id: session.id });
              onBack();
            }, "Couldn't archive it.")
          }
        >
          Archive session
        </button>
      )}
    </div>
  );
}

/** Where the summary stands, when there is something to say, and what can be done about it. */
function StatusNote({
  session,
  status,
  hasSummary,
  transcriptThere,
  onSettings,
}: {
  session: SessionView;
  status: SessionStatus;
  hasSummary: boolean;
  transcriptThere: boolean;
  onSettings(): void;
}) {
  const retry = useRetrySummary();
  const [error, setError] = useState<string | null>(null);
  const tryAgain = async () => {
    setError(null);
    try {
      await retry.mutateAsync({ session_id: session.id });
    } catch (err) {
      setError(`Couldn't start it. ${message(err)}`);
    }
  };
  const button = (label: string) => (
    <button
      type="button"
      className={controls.secondary}
      disabled={retry.isPending}
      onClick={() => void tryAgain()}
    >
      {label}
    </button>
  );

  let body: { title: string; text?: string; action?: ReactNode } | null = null;
  if (status === "queued") {
    body = {
      title: "Summarizing…",
      text: hasSummary
        ? "The summary below stays until the new one is ready."
        : "Appears here when done.",
    };
  } else if (status === "waiting_for_claude") {
    body = {
      title: "Waiting for Claude",
      text: "Claude Code may be signed out or at its limit. Memento retries within a few hours. To start now, sign in, then choose Retry in Settings.",
      action: (
        <button type="button" className={controls.secondary} onClick={onSettings}>
          Open Settings
        </button>
      ),
    };
  } else if (status === "failed") {
    body = {
      title: "Summary failed",
      action: transcriptThere ? button("Retry") : undefined,
    };
  } else if (status === "not_summarized" && !hasSummary) {
    if (!transcriptThere) {
      body = {
        title: "No summary yet",
        text:
          session.client === "claude-desktop"
            ? "Ask Claude to save one from the chat."
            : "No transcript captured.",
      };
    } else if (session.endedAt === null) {
      body = {
        title: "Still open",
        text: "Written when it ends.",
      };
    } else {
      body = {
        title: "Not summarized yet",
        action: button("Summarize now"),
      };
    }
  }
  if (!body) return null;

  return (
    <div className={styles.status} data-status={status} role="status">
      <p className={styles.statusTitle}>{body.title}</p>
      {body.text && <p className={styles.statusText}>{body.text}</p>}
      {body.action}
      {error && (
        <p className={controls.error} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** The summary in the memory type. Editing happens in the reading panel, like any memory: a click on the text, or the button. */
function Summary({ summary }: { summary: Memory }) {
  const [, dispatch] = useAppState();
  const edit = () => {
    dispatch({ type: "selectMemory", id: summary.id, intent: "edit" });
  };
  const editOnClick = (event: MouseEvent) => {
    if (event.button !== 0) return;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed) return;
    edit();
  };
  return (
    <section className={styles.section} aria-labelledby={`${summary.id}-heading`}>
      <div className={styles.sectionHead}>
        <h2 className={styles.sectionTitle} id={`${summary.id}-heading`}>
          Summary
        </h2>
        <button type="button" className={controls.button} onClick={edit}>
          <EditIcon />
          Edit summary
        </button>
      </div>
      <div className={styles.summary} onClick={editOnClick}>
        {summary.body}
      </div>
    </section>
  );
}

/** The facts and decisions taken from the session. Click one to open it; archive any that are wrong. */
function Memories({ memories }: { memories: Memory[] }) {
  const [, dispatch] = useAppState();
  const memoryMenu = useMemoryMenu();
  const archive = useArchiveMemory();
  const restore = useRestoreMemory();
  const [error, setError] = useState<string | null>(null);

  const change = async (work: () => Promise<unknown>) => {
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(`Couldn't change it. ${message(err)}`);
    }
  };

  return (
    <section className={styles.section} aria-labelledby="session-memories">
      <h2 className={styles.sectionTitle} id="session-memories">
        Memories
      </h2>
      {memories.length === 0 ? (
        <p className={styles.quiet}>No memories saved.</p>
      ) : (
        <ul className={styles.memories}>
          {memories.map((memory) => (
            <li
              key={memory.id}
              className={styles.memory}
              data-archived={memory.archived || undefined}
            >
              <button
                type="button"
                className={styles.memoryOpen}
                onClick={() => dispatch({ type: "selectMemory", id: memory.id })}
                {...contextMenu(() => memoryMenu(memory))}
              >
                <span className={styles.memoryTitle}>{memory.title}</span>
                <span className={styles.memoryLine}>{firstLine(memory.body)}</span>
              </button>
              <span className={styles.memoryKind}>
                {memory.archived ? `${KIND[memory.kind]}, archived` : KIND[memory.kind]}
              </span>
              <button
                type="button"
                className={controls.button}
                aria-label={`${memory.archived ? "Restore" : "Archive"} ${quoted(memory.title)}`}
                onClick={() =>
                  void change(() =>
                    memory.archived
                      ? restore.mutateAsync({ id: memory.id })
                      : archive.mutateAsync({ id: memory.id }),
                  )
                }
              >
                {memory.archived ? "Restore" : "Archive"}
              </button>
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p className={controls.error} role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
