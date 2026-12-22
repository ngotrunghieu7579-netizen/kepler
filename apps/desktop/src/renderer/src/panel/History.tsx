import type { Memory, MemoryTrace, MemoryVersion } from "@kepler/backend/protocol";
import { Fragment, type ReactNode, useId, useState } from "react";
import controls from "../components/controls.module.css";
import { ChevronIcon } from "../components/icons";
import { useRestoreMemoryVersion } from "../data/mutations";
import { useMemory, useMemoryHistory, useMemoryTrace, useProjects } from "../data/queries";
import { useUndo } from "../data/undo";
import { rpc } from "../host";
import { useAppState } from "../state/app-state";
import { type DiffOp, diffWords } from "./diff";
import styles from "./History.module.css";
import { formatMoment, KIND, quoted, WHO } from "./labels";

/** A word diff as running text: removed words struck through, added ones underlined. */
export function DiffText({ ops, className }: { ops: DiffOp[]; className?: string }) {
  return (
    <p className={className}>
      {ops.map((op, i) => {
        const key = `${i}-${op.op}`;
        if (op.op === "add") {
          // A replacement is a removed run right before an added one: a space keeps the two
          // from reading as one word ("withoutEdited").
          const prev = ops[i - 1];
          const gap = prev?.op === "del" && !/\s$/.test(prev.text) && !/^\s/.test(op.text);
          return (
            <Fragment key={key}>
              {gap && " "}
              <ins className={styles.added}>{op.text}</ins>
            </Fragment>
          );
        }
        if (op.op === "del") {
          return (
            <del key={key} className={styles.removed}>
              {op.text}
            </del>
          );
        }
        return <span key={key}>{op.text}</span>;
      })}
    </p>
  );
}

/** The changes besides the text, as short sentences: "Kind: note to decision", "Pinned". */
function fieldChanges(
  before: MemoryVersion,
  after: MemoryVersion,
  projectName: (id: string | null) => string,
): string[] {
  const lines: string[] = [];
  if (before.kind !== after.kind) {
    lines.push(`Kind: ${KIND[before.kind].toLowerCase()} to ${KIND[after.kind].toLowerCase()}`);
  }
  if (before.projectId !== after.projectId) lines.push(`Moved to ${projectName(after.projectId)}`);
  if (before.pinned !== after.pinned) lines.push(after.pinned ? "Pinned" : "Unpinned");
  if (before.archived !== after.archived) lines.push(after.archived ? "Archived" : "Restored");
  if (before.failedWhy !== after.failedWhy) {
    if (!after.failedWhy) lines.push("Failed approach marker removed");
    else if (!before.failedWhy) lines.push("Marked as a failed approach");
    else lines.push("Why it failed changed");
  }
  return lines;
}

/** One point on the timeline, and the revisions that led up to it from the point before. */
export interface TimelineEntry {
  version: MemoryVersion;
  /** Newest first. */
  revisions: MemoryVersion[];
}

/**
 * The timeline of a memory that has evolved, newest first: version 1, each evolution and, when the
 * newest version is a revision, the current version. Every other version is a revision folded into
 * the entry after it. Null when nothing evolved: History is then the flat list of every version.
 */
export function timeline(versions: MemoryVersion[]): TimelineEntry[] | null {
  const ordered = [...versions].sort((a, b) => a.version - b.version);
  if (!ordered.some((v) => v.version > 1 && v.change === "evolution")) return null;
  const entries: TimelineEntry[] = [];
  let pending: MemoryVersion[] = [];
  ordered.forEach((v, i) => {
    const current = i === ordered.length - 1;
    if (v.version === 1 || v.change === "evolution" || current) {
      entries.push({ version: v, revisions: pending.reverse() });
      pending = [];
    } else pending.push(v);
  });
  return entries.reverse();
}

const revisionCount = (n: number) => (n === 1 ? "1 revision" : `${n} revisions`);
const referenceCount = (n: number) => (n === 1 ? "1 reference added" : `${n} references added`);

/**
 * Every version, newest first: who changed it, when and why. Compare shows what changed from the
 * version before; Restore makes an old version current as a new version, so nothing is lost. Once
 * the answer itself has changed (an evolution), History is a timeline of those changes, with the
 * revisions in between folded into the change they led to.
 */
export function History({ memory }: { memory: Memory }) {
  const [, dispatch] = useAppState();
  const history = useMemoryHistory(memory.id);
  const trace = useMemoryTrace(memory.id);
  const decisions = useMemory(memory.id).data?.reviewHistory;
  const projects = useProjects();
  const restore = useRestoreMemoryVersion();
  const { push } = useUndo();
  const [open, setOpen] = useState<Set<number>>(() => new Set());
  const [unfolded, setUnfolded] = useState<Set<number>>(() => new Set());
  const [error, setError] = useState<string | null>(null);

  if (history.isError) {
    return <p className={styles.state}>Couldn't load the history. {history.error.message}</p>;
  }
  if (!history.data) return <p className={styles.state}>Loading the history…</p>;

  const versions = [...history.data].sort((a, b) => b.version - a.version);
  const byNumber = new Map(versions.map((v) => [v.version, v]));
  const current = versions[0]?.version;
  const entries = timeline(versions);
  const projectName = (id: string | null) =>
    id === null ? "About me" : (projects.data?.find((p) => p.id === id)?.name ?? "another project");

  const flip = (set: typeof setOpen, version: number) =>
    set((was) => {
      const next = new Set(was);
      if (!next.delete(version)) next.add(version);
      return next;
    });

  const restoreVersion = async (version: number) => {
    setError(null);
    try {
      await restore.mutateAsync({ id: memory.id, version });
      if (current !== undefined) {
        push({
          label: `Restored version ${version} of ${quoted(memory.title)}`,
          undo: async () =>
            void (await rpc.call("restoreMemoryVersion", {
              id: memory.id,
              version: current,
              reason: "undo",
            })),
        });
      }
    } catch (err) {
      setError(`Couldn't restore it. ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  /** One version as a list item: today's row, with what a timeline entry adds. */
  const row = (v: MemoryVersion, level: "h3" | "h4", entry?: TimelineEntry) => (
    <VersionRow
      key={v.version}
      version={v}
      before={byNumber.get(v.version - 1)}
      current={v.version === current}
      comparing={open.has(v.version)}
      onCompare={() => flip(setOpen, v.version)}
      onRestore={() => void restoreVersion(v.version)}
      restoring={restore.isPending}
      projectName={projectName}
      level={level}
      context={
        entry && (
          <EntryContext
            version={entry.version}
            trace={trace.data}
            openSession={(id) => dispatch({ type: "openSheet", sheet: "sessions", target: id })}
          />
        )
      }
      folded={
        entry && entry.revisions.length > 0 ? (
          <Fold
            count={entry.revisions.length}
            unfolded={unfolded.has(v.version)}
            onFold={() => flip(setUnfolded, v.version)}
          >
            {entry.revisions.map((r) => row(r, "h4"))}
          </Fold>
        ) : null
      }
    />
  );

  return (
    <section className={styles.history} aria-label="History">
      {error && (
        <p className={controls.error} role="alert">
          {error}
        </p>
      )}
      {!!decisions?.length && (
        <details>
          <summary>
            {decisions.length === 10 ? "Latest 10 conflict decisions" : "Conflict decisions"}
          </summary>
          {decisions.map((d) => (
            <div key={d.event} className={styles.version}>
              <p className={styles.who}>
                {formatMoment(d.at)} by {d.caller}
              </p>
              <p className={styles.reason}>
                {d.first} / {d.second}
              </p>
              <strong>{d.action.replace(d.a, d.first).replace(d.b, d.second)}</strong>
              <p className={styles.reason}>{d.reason}</p>
            </div>
          ))}
        </details>
      )}
      <ol className={styles.list} aria-label="Versions">
        {entries
          ? entries.map((entry) => row(entry.version, "h3", entry))
          : versions.map((v) => row(v, "h3"))}
      </ol>
    </section>
  );
}

/** A version: its number, who and when, why, Compare with the version before, and Restore. */
function VersionRow({
  version: v,
  before,
  current,
  comparing,
  onCompare,
  onRestore,
  restoring,
  projectName,
  level: Heading,
  context,
  folded,
}: {
  version: MemoryVersion;
  before: MemoryVersion | undefined;
  current: boolean;
  comparing: boolean;
  onCompare(): void;
  onRestore(): void;
  restoring: boolean;
  projectName(id: string | null): string;
  level: "h3" | "h4";
  /** A timeline entry's session and references, under its reason. */
  context?: ReactNode;
  /** The revisions folded into a timeline entry, after its own controls. */
  folded?: ReactNode;
}) {
  const fields = before ? fieldChanges(before, v, projectName) : [];
  const textChanged = before && (before.title !== v.title || before.body !== v.body);
  const evolution = v.version > 1 && v.change === "evolution";
  return (
    <li className={styles.version}>
      <div className={styles.versionHead}>
        <Heading className={styles.number}>{`Version ${v.version}`}</Heading>
        {evolution && (
          <span className={styles.changed}>
            <span className={styles.dot} aria-hidden="true" />
            Changed
          </span>
        )}
        {current && <span className={styles.current}>Current</span>}
      </div>
      <p className={styles.who}>{`${WHO[v.changedBy]}, ${formatMoment(v.createdAt)}`}</p>
      {v.reason && <p className={styles.reason}>{v.reason}</p>}
      {context}
      <div className={`${controls.row} ${styles.actions}`}>
        {before && (
          <button
            type="button"
            className={controls.button}
            aria-expanded={comparing}
            onClick={onCompare}
          >
            Compare
          </button>
        )}
        {!current && (
          <button
            type="button"
            className={controls.button}
            disabled={restoring}
            onClick={onRestore}
          >
            Restore this version
          </button>
        )}
      </div>
      {comparing && before && (
        <div className={styles.compare}>
          {fields.map((line) => (
            <p key={line} className={styles.field}>
              {line}
            </p>
          ))}
          {before.title !== v.title && (
            <DiffText className={styles.diffTitle} ops={diffWords(before.title, v.title)} />
          )}
          {before.body !== v.body && (
            <DiffText className={styles.diffBody} ops={diffWords(before.body, v.body)} />
          )}
          {!textChanged && fields.length === 0 && (
            <p className={styles.field}>Nothing changed but the time.</p>
          )}
          {!textChanged && fields.length > 0 && (
            <p className={styles.field}>The text didn't change.</p>
          )}
        </div>
      )}
      {folded}
    </li>
  );
}

/** What a timeline entry adds: the session it came from (when known), and how many references
 * arrived with an evolution. */
function EntryContext({
  version: v,
  trace,
  openSession,
}: {
  version: MemoryVersion;
  trace: MemoryTrace | null | undefined;
  openSession(id: string): void;
}) {
  const session = v.sessionId ? trace?.sessions?.find((s) => s.id === v.sessionId) : undefined;
  const added =
    trace?.evolutions?.find((e) => e.version === v.version)?.referencesAdded.length ?? 0;
  return (
    <>
      {session && (
        <p className={styles.context}>
          From the session{" "}
          <button
            type="button"
            className={styles.inlineLink}
            onClick={() => openSession(session.id)}
          >
            {session.title ?? "Untitled session"}
          </button>
        </p>
      )}
      {added > 0 && <p className={styles.context}>{referenceCount(added)}</p>}
    </>
  );
}

/**
 * The revisions between two timeline entries, folded into the later one: a button that says how
 * many, opening a list of them with their own Compare and Restore. Not a list item itself.
 */
function Fold({
  count,
  unfolded,
  onFold,
  children,
}: {
  count: number;
  unfolded: boolean;
  onFold(): void;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div className={styles.fold}>
      <button
        type="button"
        id={id}
        className={styles.foldButton}
        aria-expanded={unfolded}
        aria-controls={unfolded ? `${id}-revisions` : undefined}
        onClick={onFold}
      >
        <span className={styles.chevron} data-open={unfolded ? "" : undefined}>
          <ChevronIcon />
        </span>
        {revisionCount(count)}
      </button>
      {unfolded && (
        <ol id={`${id}-revisions`} className={styles.revisions} aria-labelledby={id}>
          {children}
        </ol>
      )}
    </div>
  );
}
