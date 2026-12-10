import type { Memory, MemoryVersion } from "@kepler/backend/protocol";
import { Fragment, useState } from "react";
import controls from "../components/controls.module.css";
import { useRestoreMemoryVersion } from "../data/mutations";
import { useMemoryHistory, useProjects } from "../data/queries";
import { useUndo } from "../data/undo";
import { rpc } from "../host";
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
  return lines;
}

/**
 * Every version, newest first: who changed it, when and why. Compare shows what changed from the
 * version before; Restore makes an old version current as a new version, so nothing is lost.
 */
export function History({ memory }: { memory: Memory }) {
  const history = useMemoryHistory(memory.id);
  const projects = useProjects();
  const restore = useRestoreMemoryVersion();
  const { push } = useUndo();
  const [open, setOpen] = useState<Set<number>>(() => new Set());
  const [error, setError] = useState<string | null>(null);

  if (history.isError) {
    return <p className={styles.state}>Couldn't load the history. {history.error.message}</p>;
  }
  if (!history.data) return <p className={styles.state}>Loading the history…</p>;

  const versions = [...history.data].sort((a, b) => b.version - a.version);
  const byNumber = new Map(versions.map((v) => [v.version, v]));
  const current = versions[0]?.version;
  const projectName = (id: string | null) =>
    id === null ? "About me" : (projects.data?.find((p) => p.id === id)?.name ?? "another project");

  const toggle = (version: number) =>
    setOpen((was) => {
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

  return (
    <section className={styles.history} aria-label="History">
      {error && (
        <p className={controls.error} role="alert">
          {error}
        </p>
      )}
      <ol className={styles.list} aria-label="Versions">
        {versions.map((v) => {
          const before = byNumber.get(v.version - 1);
          const comparing = open.has(v.version);
          const fields = before ? fieldChanges(before, v, projectName) : [];
          const textChanged = before && (before.title !== v.title || before.body !== v.body);
          return (
            <li key={v.version} className={styles.version}>
              <div className={styles.versionHead}>
                <h3 className={styles.number}>{`Version ${v.version}`}</h3>
                {v.version === current && <span className={styles.current}>Current</span>}
              </div>
              <p className={styles.who}>{`${WHO[v.changedBy]}, ${formatMoment(v.createdAt)}`}</p>
              {v.reason && <p className={styles.reason}>{v.reason}</p>}
              <div className={controls.row}>
                {before && (
                  <button
                    type="button"
                    className={controls.button}
                    aria-expanded={comparing}
                    onClick={() => toggle(v.version)}
                  >
                    Compare
                  </button>
                )}
                {v.version !== current && (
                  <button
                    type="button"
                    className={controls.button}
                    disabled={restore.isPending}
                    onClick={() => void restoreVersion(v.version)}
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
            </li>
          );
        })}
      </ol>
    </section>
  );
}
