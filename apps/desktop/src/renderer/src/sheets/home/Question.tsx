import type { AnswerUndo, ProjectSummary } from "@kepler/backend/protocol";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import controls from "../../components/controls.module.css";
import { ChosenIcon } from "../../components/icons";
import { projectIconColor } from "../../components/ProjectIcon";
import { type UndoEntry, useUndo } from "../../data/undo";
import { rpc } from "../../host";
import { errorSentence, type HostResult } from "../../rpc";
import { AgentMark } from "../project/AgentMark";
import { AGENT_NAME, agentOf } from "../project-stats";
import styles from "./HomePage.module.css";

type Page = NonNullable<HostResult<"homeQuestion">>;
type Side = Page["first"];

/** Questions put off with "Not now", kept on this computer only. */
const LATER = "kepler.homeLater";
const POLL_MS = 15_000;
/** Longer text than this is cut in an answer, with a way to read all of it. */
const LONG = 150;

function readLater(): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(LATER) ?? "[]");
    if (Array.isArray(ids)) return ids.filter((id): id is string => typeof id === "string");
  } catch {
    // Without storage "Not now" lasts until the window closes.
  }
  return [];
}

type Settled = { title: string; text: string; entry: UndoEntry };

/**
 * One question at most, when two notes disagree. The answer keeps one note and archives the other.
 * There is no count of what else waits: it is a question, not a queue.
 */
export function Question({
  projects,
  now,
}: {
  projects: ReadonlyMap<string, ProjectSummary>;
  now: number;
}) {
  const cache = useQueryClient();
  const { push, undoEntry } = useUndo();
  const [later, setLater] = useState(readLater);
  const query = useQuery({
    queryKey: ["conflicts", "question", later],
    queryFn: () => rpc.call("homeQuestion", { skip: later }),
    refetchInterval: POLL_MS,
    refetchOnMount: "always",
  });
  /** The question on screen. It never changes under the pointer or the focus. */
  const [held, setHeld] = useState<Page | null>(null);
  const [settled, setSettled] = useState<Settled | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [full, setFull] = useState(false);
  const card = useRef<HTMLElement>(null);
  const title = useRef<HTMLHeadingElement>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: looked at again with each answer from the host
  useEffect(() => {
    if (query.isFetching || query.data === undefined || settled || busy) return;
    if (held && card.current?.matches(":hover, :focus-within")) return;
    if (held?.row.id !== query.data?.row.id) setFull(false);
    setHeld(query.data);
  }, [query.data, query.dataUpdatedAt, query.isFetching, settled]);

  const saveLater = (ids: string[]) => {
    setLater(ids);
    try {
      localStorage.setItem(LATER, JSON.stringify(ids));
    } catch {
      /* This window only. */
    }
  };
  const refresh = () => void cache.invalidateQueries({ queryKey: ["conflicts"] });
  const settle = (page: Page, result: Omit<Settled, "entry">, undo: () => Promise<void>) => {
    const entry: UndoEntry = {
      label: result.title,
      quiet: true,
      undo: async () => {
        await undo();
        setHeld(page);
        setSettled(null);
        refresh();
      },
    };
    push(entry);
    setSettled({ ...result, entry });
    refresh();
  };
  // The buttons that were used are gone: the answer takes the focus, and is read out.
  useEffect(() => {
    if (settled) title.current?.focus({ preventScroll: true });
  }, [settled]);

  async function answer(page: Page, keep: Side | null) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const undo: AnswerUndo = await rpc.call("answerQuestion", {
        id: page.row.id,
        expected: page.row.state,
        keep: keep?.memory.id ?? null,
      });
      const other = keep === page.first ? page.second : page.first;
      settle(
        page,
        keep
          ? {
              title: `Agents will use “${keep.memory.title}”`,
              text: `“${other.memory.title}” is in the archive.`,
            }
          : { title: "Both notes are kept", text: "Agents won’t treat them as a disagreement." },
        async () => void (await rpc.call("undoAnswer", undo)),
      );
    } catch (e) {
      setError(errorSentence(e));
      refresh();
    } finally {
      setBusy(false);
    }
  }

  if (settled) {
    const next = query.data && !query.isFetching ? query.data : null;
    return (
      <section className={styles.card} aria-label="Question">
        <div className={styles.settled}>
          <ChosenIcon />
          <div>
            <h2 ref={title} tabIndex={-1}>
              {settled.title}
            </h2>
            <p>{settled.text}</p>
          </div>
          <button
            type="button"
            className={styles.plain}
            onClick={() => void undoEntry(settled.entry)}
          >
            Undo
          </button>
        </div>
        {next && (
          <div className={styles.more}>
            <button
              type="button"
              className={styles.plain}
              onClick={() => {
                setHeld(next);
                setFull(false);
                setSettled(null);
              }}
            >
              Next question
            </button>
          </div>
        )}
      </section>
    );
  }
  if (!held) return null;

  const { first, second } = held;
  const project = projects.get(first.memory.projectId ?? "");
  const shared = first.memory.projectId === second.memory.projectId;
  const subject = !shared
    ? "There are"
    : project
      ? `${project.name} has`
      : "Your general notes have";
  const long = [first, second].some((s) => s.memory.body.length > LONG);
  return (
    <section
      ref={card}
      className={styles.card}
      aria-labelledby="home-question"
      style={
        {
          "--fork": project && shared ? projectIconColor(project.color) : "var(--tertiary)",
        } as React.CSSProperties
      }
    >
      <h2 id="home-question" className={styles.ask}>
        {held.row.point || "Two notes disagree"}
      </h2>
      <p className={styles.askText}>{subject} two different answers. Which is right?</p>
      <div className={styles.fork}>
        <svg viewBox="0 0 32 100" preserveAspectRatio="none" aria-hidden="true">
          <path data-to="first" d="M8 50C22 50 12 25 26 25H32" vectorEffect="non-scaling-stroke" />
          <path data-to="second" d="M8 50C22 50 12 75 26 75H32" vectorEffect="non-scaling-stroke" />
        </svg>
        <div className={styles.options}>
          {[first, second].map((side, i) => (
            <Option
              key={side.memory.id}
              side={side}
              place={i ? "second" : "first"}
              named={!shared}
              full={full}
              busy={busy}
              now={now}
              choose={() => void answer(held, side)}
            />
          ))}
        </div>
      </div>
      <div className={styles.more}>
        <button
          type="button"
          className={styles.plain}
          aria-disabled={busy}
          onClick={() => void answer(held, null)}
        >
          Both are true
        </button>
        <button
          type="button"
          className={styles.plain}
          aria-disabled={busy}
          onClick={() => {
            if (busy) return;
            const { id } = held.row;
            const before = later.filter((x) => x !== id);
            saveLater([...before, id].slice(-500));
            settle(held, { title: "Left for later", text: "Neither note was changed." }, async () =>
              saveLater(before),
            );
          }}
        >
          Not now
        </button>
        {long && (
          <button type="button" className={styles.plain} onClick={() => setFull(!full)}>
            {full ? "Show less" : "Read both in full"}
          </button>
        )}
      </div>
      {error && (
        <p className={controls.error} role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

function Option(props: {
  side: Side;
  place: "first" | "second";
  /** The two are from different projects, so each says which. */
  named: boolean;
  full: boolean;
  busy: boolean;
  now: number;
  choose: () => void;
}) {
  const { memory, project } = props.side;
  const agent = agentOf(memory, new Map());
  const at = new Date(memory.createdAt);
  const year = at.getFullYear() !== new Date(props.now).getFullYear();
  return (
    <button
      type="button"
      className={styles.option}
      data-place={props.place}
      aria-disabled={props.busy}
      onClick={props.choose}
    >
      <strong>{memory.title}</strong>
      {memory.body.trim() !== memory.title.trim() && (
        <span className={styles.claim} data-full={props.full || undefined}>
          {memory.body}
        </span>
      )}
      <span className={styles.meta}>
        <AgentMark agent={agent} size={14} />
        {agent === "you" ? "You" : AGENT_NAME[agent]},{" "}
        {at.toLocaleDateString(undefined, {
          month: "short",
          day: "numeric",
          ...(year ? { year: "numeric" } : {}),
        })}
        {props.named && ` · ${project}`}
      </span>
    </button>
  );
}
