import type { HomeFeed, ProjectSummary, SessionView } from "@kepler/backend/protocol";
import { useQueryClient } from "@tanstack/react-query";
import { type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import controls from "../../components/controls.module.css";
import { EditIcon } from "../../components/icons";
import { ProjectIcon } from "../../components/ProjectIcon";
import { isChangedElsewhere, useUpdateMemory } from "../../data/mutations";
import { useMemory } from "../../data/queries";
import { type UndoEntry, useUndo } from "../../data/undo";
import { rpc } from "../../host";
import { errorSentence, RpcError } from "../../rpc";
import { useReducedMotion } from "../../space/motion";
import { useAppState } from "../../state/app-state";
import { MemoryBody } from "../docs/MemoryBody";
import { AgentMark } from "../project/AgentMark";
import { AGENT_NAME, agentOf } from "../project-stats";
import styles from "./HomePage.module.css";
import { clockTime, dayKey, dayLabel, MORE, type Note, pickDays } from "./home-data";

type Clients = ReadonlyMap<string, SessionView["client"]>;
/** An archived note's row, and the Undo it offers. */
type Gone = { note: Note; entry: UndoEntry };

/** The newest notes by day. One opens in place: read it, correct it or archive it. */
export function Learned(props: {
  feed: HomeFeed | undefined;
  projects: ReadonlyMap<string, ProjectSummary>;
  clientOf: Clients;
  now: number;
  /** A note to open, from the opening lines. A new object asks again. */
  asked: { id: string } | null;
}) {
  const { feed, projects, clientOf, now, asked } = props;
  const [, dispatch] = useAppState();
  const [open, setOpen] = useState<{ note: Note; editing: boolean } | null>(null);
  const [gone, setGone] = useState<ReadonlyMap<string, Gone>>(new Map());
  const [extra, setExtra] = useState<ReadonlyMap<string, number>>(new Map());
  const section = useRef<HTMLElement>(null);

  const answered = useRef(asked);
  useEffect(() => {
    if (!asked || asked === answered.current) return;
    answered.current = asked;
    const note = feed?.recent.find((m) => m.id === asked.id);
    if (note) setOpen({ note, editing: false });
  }, [asked, feed]);
  // Once its row is there, the note the opening lines named takes the focus.
  const openId = open?.note.id;
  useEffect(() => {
    if (asked && asked.id === openId) {
      const row = section.current?.querySelector<HTMLElement>(`[data-note="${openId}"] button`);
      row?.focus({ preventScroll: true });
      row?.scrollIntoView?.({ block: "nearest" });
    }
  }, [asked, openId]);

  const days = useMemo(() => {
    const rows = new Map((feed?.recent ?? []).map((m) => [m.id, m] as const));
    // A note that is open or was just archived stays where it is, whatever arrives meanwhile.
    const held = [...gone.values()].map((g) => g.note);
    if (open) held.push(open.note);
    for (const note of held) if (!rows.has(note.id)) rows.set(note.id, note);
    const sorted = [...rows.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return pickDays(sorted, feed?.saved ?? [], now, extra, new Set(held.map((n) => n.id)));
  }, [feed, now, extra, gone, open]);

  const setBack = (id: string) =>
    setGone((all) => {
      const next = new Map(all);
      next.delete(id);
      return next;
    });

  return (
    <section ref={section} className={styles.card} aria-labelledby="home-learned">
      <header className={styles.cardHead}>
        <h2 id="home-learned">Learned recently</h2>
        <button
          type="button"
          className={styles.link}
          onClick={() => dispatch({ type: "openPalette" })}
        >
          Search memories
        </button>
      </header>
      {feed && days.length === 0 && (
        <p className={styles.quiet}>
          Nothing yet. Facts, decisions and preferences your agents save appear here, and you can
          correct them.
        </p>
      )}
      {days.map(({ ago, notes, more }) => (
        <section key={dayKey(ago, now)} className={styles.day}>
          <h3>
            {dayLabel(ago, now)}
            {more > 0 && (
              <button
                type="button"
                aria-label={`Show more from ${dayLabel(ago, now)}, ${more} left`}
                onClick={() =>
                  setExtra((all) => {
                    const day = dayKey(ago, now);
                    return new Map(all).set(day, (all.get(day) ?? 0) + MORE);
                  })
                }
              >
                {more.toLocaleString()} more
              </button>
            )}
          </h3>
          <ol>
            {notes.map((note) => (
              <Row
                key={note.id}
                note={note}
                project={note.projectId ? projects.get(note.projectId) : undefined}
                clientOf={clientOf}
                open={open?.note.id === note.id ? open : null}
                gone={gone.get(note.id)}
                setOpen={(editing) => setOpen(editing === null ? null : { note, editing })}
                onArchived={(entry) => {
                  setOpen(null);
                  setGone((all) => new Map(all).set(note.id, { note, entry }));
                }}
                onRestored={() => setBack(note.id)}
              />
            ))}
          </ol>
        </section>
      ))}
    </section>
  );
}

function Row(props: {
  note: Note;
  project?: ProjectSummary;
  clientOf: Clients;
  open: { editing: boolean } | null;
  gone?: Gone;
  /** null closes it. */
  setOpen: (editing: boolean | null) => void;
  onArchived: (entry: UndoEntry) => void;
  onRestored: () => void;
}) {
  const { note, project, open, gone, setOpen } = props;
  const [, dispatch] = useAppState();
  const cache = useQueryClient();
  const { push, undoEntry } = useUndo();
  const row = useRef<HTMLLIElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Only a pointer gets the movement: from the keyboard it would be in the way. */
  const pointer = useRef(false);
  const memory = useMemory(open ? note.id : null).data?.memory;
  const agent = agentOf(note, props.clientOf);
  const editing = !!open?.editing;
  useHeightMotion(row, `${!!open}${editing}${!!gone}${memory?.id}`, pointer);

  // Focus follows what replaced the control that was used.
  const wasIn = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the row changes shape
  useLayoutEffect(() => {
    if (!wasIn.current) return;
    wasIn.current = false;
    if (!editing) row.current?.querySelector("button")?.focus({ preventScroll: true });
  }, [!!open, editing, !!gone]);
  const change = (to: boolean | null, event?: { detail: number }) => {
    pointer.current = !!event && event.detail > 0;
    wasIn.current = true;
    setError(null);
    setOpen(to);
  };

  async function archive(event: { detail: number }) {
    if (busy) return;
    setBusy(true);
    setError(null);
    pointer.current = event.detail > 0;
    try {
      await rpc.call("archiveMemory", { id: note.id });
      const entry: UndoEntry = {
        label: `Archived “${note.title}”`,
        quiet: true,
        undo: async () => {
          await rpc.call("restoreMemory", { id: note.id });
          // The list has it again before the row lets go, so it never blinks out.
          await cache.invalidateQueries({ queryKey: ["home"] });
          props.onRestored();
        },
      };
      push(entry);
      wasIn.current = true;
      props.onArchived(entry);
    } catch (e) {
      // The back end's sentence is written for agents; this is the one refusal a person can meet.
      setError(
        e instanceof RpcError && e.code === "invalid"
          ? "This note disagrees with another one. Answer that question first, then archive it."
          : errorSentence(e),
      );
    } finally {
      setBusy(false);
    }
  }

  if (gone)
    return (
      <li ref={row} className={styles.note} data-note={note.id}>
        <ProjectIcon project={project ?? null} />
        <div className={styles.gone}>
          <span role="status">
            Archived<span className={controls.hidden}> {note.title}</span>
          </span>
          <button
            type="button"
            className={styles.plain}
            onClick={() => {
              wasIn.current = true;
              void undoEntry(gone.entry);
            }}
          >
            Undo
          </button>
        </div>
      </li>
    );

  return (
    <li
      ref={row}
      className={styles.note}
      data-note={note.id}
      data-open={open ? "" : undefined}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        // Its own Esc: the text first, then the row. Nothing behind it closes.
        event.stopPropagation();
        change(editing ? false : null);
      }}
    >
      <ProjectIcon project={project ?? null} />
      <button
        type="button"
        className={styles.noteHead}
        aria-expanded={!!open}
        onClick={(e) => change(open ? null : false, e)}
      >
        <strong>{note.title}</strong>
        {!open && (
          <span>
            <b>{project?.name ?? "General"}</b> {note.snippet}
          </span>
        )}
      </button>
      {!open && (
        <>
          <time dateTime={note.createdAt}>
            <AgentMark agent={agent} size={14} />
            {clockTime(note.createdAt)}
          </time>
          <button
            type="button"
            className={styles.pen}
            title="Correct"
            aria-label={`Correct ${note.title}`}
            onClick={(e) => change(true, e)}
          >
            <EditIcon />
          </button>
        </>
      )}
      {open && (
        <div className={styles.noteBody}>
          {editing && memory ? (
            <Edit memory={memory} close={() => change(false)} />
          ) : (
            <>
              {memory ? (
                <MemoryBody body={memory.body} className={styles.text} />
              ) : (
                <p className={styles.text}>{note.snippet}</p>
              )}
              <p className={styles.by}>
                {project?.name ?? "General"}. Saved by {agent === "you" ? "you" : AGENT_NAME[agent]}{" "}
                at {clockTime(note.createdAt)}
              </p>
              <div className={styles.actions}>
                <button
                  type="button"
                  className={controls.secondary}
                  onClick={(e) => change(true, e)}
                >
                  Correct
                </button>
                <button
                  type="button"
                  className={controls.secondary}
                  aria-disabled={busy}
                  onClick={archive}
                >
                  Archive
                </button>
                <button
                  type="button"
                  className={controls.button}
                  onClick={() => dispatch({ type: "selectMemory", id: note.id })}
                >
                  Details
                </button>
              </div>
              {error && (
                <p className={controls.error} role="alert">
                  {error}
                </p>
              )}
            </>
          )}
        </div>
      )}
    </li>
  );
}

function Edit(props: {
  memory: { id: string; title: string; body: string; updatedAt: string };
  close: () => void;
}) {
  // What the edit began from, so a change made meanwhile is never written over.
  const [from] = useState(props.memory);
  const [body, setBody] = useState(from.body);
  const update = useUpdateMemory();
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => field.current?.focus({ preventScroll: true }), []);
  const text = body.trim();
  const save = () => {
    if (!text || update.isPending) return;
    if (body === from.body) return props.close();
    update.mutate(
      { id: from.id, body, expected_updated_at: from.updatedAt },
      { onSuccess: props.close },
    );
  };
  return (
    <>
      <textarea
        ref={field}
        className={`${controls.field} ${styles.edit}`}
        aria-label={`Text of ${from.title}`}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) save();
        }}
      />
      <div className={styles.actions}>
        <button
          type="button"
          className={controls.primary}
          disabled={!text}
          aria-disabled={update.isPending}
          onClick={save}
        >
          Save
        </button>
        <button type="button" className={controls.secondary} onClick={props.close}>
          Cancel
        </button>
      </div>
      {update.isError && (
        <p className={controls.error} role="alert">
          {isChangedElsewhere(update.error)
            ? "This note was changed elsewhere since you opened it. Copy your text, cancel and open it again."
            : errorSentence(update.error)}
        </p>
      )}
    </>
  );
}

/** Eases the row to its new height when `shape` changes: 200 ms to open, 150 ms to close. */
function useHeightMotion(
  row: RefObject<HTMLElement | null>,
  shape: string,
  wanted: RefObject<boolean>,
) {
  const reduced = useReducedMotion();
  const height = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: measured again when the shape changes
  useLayoutEffect(() => {
    const el = row.current;
    if (!el) return;
    const before = height.current;
    const after = el.offsetHeight;
    height.current = after;
    if (reduced || !wanted.current || !before || before === after || !el.animate) return;
    el.animate(
      [
        { height: `${before}px`, overflow: "hidden" },
        { height: `${after}px`, overflow: "hidden" },
      ],
      { duration: after > before ? 200 : 150, easing: "cubic-bezier(.23,1,.32,1)" },
    );
  }, [shape, reduced]);
}
