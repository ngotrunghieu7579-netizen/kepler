import { useState } from "react";
import controls from "../../components/controls.module.css";
import { useRestoreDocVersion } from "../../data/mutations";
import { useDoc, useDocHistory } from "../../data/queries";
import { useUndo } from "../../data/undo";
import { rpc } from "../../host";
import { type DiffOp, diffWords } from "../../panel/diff";
import { DiffText } from "../../panel/History";
import history from "../../panel/History.module.css";
import { formatMoment, quoted } from "../../panel/labels";
import { DOC_WHO } from "./labels";

/** Unchanged text longer than this is cut to its two ends, so the changes can be found. */
const KEEP = 160;

/** The diff with long unchanged stretches shortened to what surrounds a change. */
export function aroundChanges(ops: DiffOp[]): DiffOp[] {
  return ops.map((op, i) => {
    if (op.op !== "same" || op.text.length <= KEEP * 2 + 40) return op;
    const head = i === 0 ? "" : op.text.slice(0, KEEP);
    const tail = i === ops.length - 1 ? "" : op.text.slice(-KEEP);
    return {
      op: "same",
      text: `${head}\n[…]\n${tail}`,
    };
  });
}

/** What changed from the version before, word by word. Both texts are fetched when asked for. */
function Compare({ project, path, version }: { project: string; path: string; version: number }) {
  const before = useDoc(project, path, version - 1);
  const after = useDoc(project, path, version);
  if (before.isError || after.isError) {
    return <p className={history.field}>Couldn't load the two versions.</p>;
  }
  if (!before.data || !after.data) return <p className={history.field}>Comparing…</p>;
  if (before.data.content === after.data.content) {
    return <p className={history.field}>The text didn't change.</p>;
  }
  return (
    <DiffText
      className={history.diffBody}
      ops={aroundChanges(diffWords(before.data.content, after.data.content))}
    />
  );
}

/**
 * Every version of a document, newest first: who changed it, when and why. Compare shows what
 * changed from the version before; Restore makes an old version current as a new version, so
 * nothing is lost.
 */
export function DocHistory({ project, path }: { project: string; path: string }) {
  const versions = useDocHistory(project, path);
  const restore = useRestoreDocVersion();
  const { push } = useUndo();
  const [open, setOpen] = useState<Set<number>>(() => new Set());
  const [error, setError] = useState<string | null>(null);

  if (versions.isError) {
    return <p className={history.state}>Couldn't load the history. {versions.error.message}</p>;
  }
  if (!versions.data) return <p className={history.state}>Loading the history…</p>;

  const list = [...versions.data].sort((a, b) => b.version - a.version);
  const current = list[0]?.version;

  const toggle = (version: number) =>
    setOpen((was) => {
      const next = new Set(was);
      if (!next.delete(version)) next.add(version);
      return next;
    });

  const restoreVersion = async (version: number) => {
    setError(null);
    try {
      await restore.mutateAsync({ project, path, version });
      if (current !== undefined) {
        push({
          label: `Restored version ${version} of ${quoted(path)}`,
          undo: async () =>
            void (await rpc.call("restoreDocVersion", { project, path, version: current })),
        });
      }
    } catch (err) {
      setError(`Couldn't restore it. ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (
    <section className={history.history} aria-label="History">
      {error && (
        <p className={controls.error} role="alert">
          {error}
        </p>
      )}
      <ol className={history.list} aria-label="Versions">
        {list.map((v) => {
          const comparing = open.has(v.version);
          return (
            <li key={v.version} className={history.version}>
              <div className={history.versionHead}>
                <h3 className={history.number}>{`Version ${v.version}`}</h3>
                {v.version === current && <span className={history.current}>Current</span>}
              </div>
              <p className={history.who}>
                {`${DOC_WHO[v.changedBy]}, ${formatMoment(v.createdAt)}`}
              </p>
              {v.reason && <p className={history.reason}>{v.reason}</p>}
              <div className={controls.row}>
                {v.version > 1 && (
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
              {comparing && (
                <div className={history.compare}>
                  <Compare project={project} path={path} version={v.version} />
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
