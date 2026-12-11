import type { DocListEntry } from "@kepler/backend/protocol";
import { useEffect, useId, useState } from "react";
import controls from "../../components/controls.module.css";
import { EditIcon, HistoryIcon } from "../../components/icons";
import { useDeleteDoc } from "../../data/mutations";
import { useDoc } from "../../data/queries";
import { rpc } from "../../host";
import { formatDay } from "../../panel/labels";
import { DocEditor } from "./DocEditor";
import { DocHistory } from "./DocHistory";
import styles from "./DocPane.module.css";
import { getDocDraft } from "./doc-drafts";
import { DOC_BY } from "./labels";
import { Markdown } from "./Markdown";
import { baseName, parentOf, resolveDocLink, withoutMd } from "./tree-model";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

type Mode = "read" | "edit" | "history";

interface Props {
  project: string;
  entry: DocListEntry;
  /** Every document of the project, for links between documents. */
  docs: DocListEntry[];
  /** Folders a document can be moved to; "" is the top of the project. */
  folders: string[];
  /** Start in the editor: the document was just made. */
  startEditing?: boolean;
  onOpen(path: string): void;
  onRename(): void;
  onMove(folder: string): void;
  onDeleted(): void;
}

/**
 * One document: its name, who last changed it, and the text, read (rendered), edited (Markdown,
 * saved as you type) or as its history. Rename, move, delete and Open in editor are here too.
 */
export function DocPane({
  project,
  entry,
  docs,
  folders,
  startEditing = false,
  onOpen,
  onRename,
  onMove,
  onDeleted,
}: Props) {
  const { path } = entry;
  // Unsaved text kept for this document opens straight in the editor (doc-drafts).
  const editing = startEditing || getDocDraft(project, path) !== undefined;
  const [mode, setMode] = useState<Mode>(editing ? "edit" : "read");
  const [note, setNote] = useState<string | null>(null);
  const doc = useDoc(project, entry.missing ? null : path);
  const remove = useDeleteDoc();
  const moveId = useId();

  // Another document: back to reading, unless it was just made, moved while being edited, or
  // has unsaved text kept.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the path is the trigger
  useEffect(() => {
    setMode(editing ? "edit" : "read");
    setNote(null);
  }, [path, startEditing]);

  const deleteIt = () => {
    setNote(null);
    remove.mutate(
      { project, path },
      { onSuccess: onDeleted, onError: (e) => setNote(`Couldn't delete it. ${e.message}`) },
    );
  };

  const openOutside = async () => {
    setNote(null);
    if (!doc.data) return;
    try {
      await window.kepler.openDocument(doc.data.file);
    } catch (error) {
      setNote(message(error));
    }
  };

  const folder = parentOf(path);

  return (
    <article className={styles.pane} aria-label={path}>
      <header className={styles.head}>
        <div className={styles.titles}>
          <h2 className={styles.name}>{withoutMd(baseName(path))}</h2>
          <p className={styles.meta}>
            {folder !== "" && <span className={styles.where}>{`In ${folder}. `}</span>}
            {doc.data &&
              `Last edited by ${DOC_BY[doc.data.changedBy]}, ${formatDay(doc.data.changedAt)}`}
          </p>
        </div>
        <div className={styles.actions}>
          {!entry.missing && mode !== "edit" && (
            <button
              type="button"
              className={controls.secondary}
              disabled={!doc.data}
              onClick={() => setMode("edit")}
            >
              <EditIcon />
              Edit
            </button>
          )}
          {!entry.missing && (
            <button
              type="button"
              className={controls.button}
              aria-pressed={mode === "history"}
              disabled={mode === "edit"}
              onClick={() => setMode(mode === "history" ? "read" : "history")}
            >
              <HistoryIcon />
              History
            </button>
          )}
          {!entry.missing && (
            <button
              type="button"
              className={controls.button}
              disabled={!doc.data}
              onClick={() => void openOutside()}
            >
              Open in editor
            </button>
          )}
          <button type="button" className={controls.button} onClick={onRename}>
            Rename
          </button>
          <label className={styles.move} htmlFor={moveId}>
            <span className={controls.hidden}>Move to</span>
            <select
              id={moveId}
              className={controls.select}
              value={folder}
              onChange={(event) => onMove(event.target.value)}
            >
              {folders.map((f) => (
                <option key={f} value={f}>
                  {f === "" ? "Top of the project" : f}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className={controls.button}
            disabled={remove.isPending}
            onClick={deleteIt}
          >
            Delete
          </button>
        </div>
      </header>
      {note && (
        <p className={controls.error} role="alert">
          {note}
        </p>
      )}

      {entry.missing ? (
        <Missing project={project} path={path} />
      ) : doc.isError ? (
        <p className={styles.state} role="alert">{`Couldn't open it. ${doc.error.message}`}</p>
      ) : !doc.data ? (
        <p className={styles.state}>Loading…</p>
      ) : mode === "edit" ? (
        <DocEditor key={path} project={project} doc={doc.data} onDone={() => setMode("read")} />
      ) : mode === "history" ? (
        <div className={styles.scroll}>
          <DocHistory project={project} path={path} />
        </div>
      ) : (
        <div className={styles.scroll}>
          {doc.data.content.trim() === "" ? (
            <p className={styles.state}>This document is empty. Edit it to add text.</p>
          ) : (
            <Markdown
              content={doc.data.content}
              resolve={(href) => resolveDocLink(path, href, docs)}
              onOpen={onOpen}
            />
          )}
        </div>
      )}
    </article>
  );
}

/** The file was removed outside Kepler. The history is still here, so the file can come back. */
function Missing({ project, path }: { project: string; path: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const putBack = async () => {
    setBusy(true);
    setError(null);
    try {
      const versions = await rpc.call("docHistory", { project, path });
      const newest = versions.reduce((n, v) => Math.max(n, v.version), 0);
      const last = await rpc.call("readDoc", { project, path, version: newest });
      await rpc.call("writeDoc", {
        project,
        path,
        content: last.content,
        reason: "put back after the file was removed",
      });
    } catch (err) {
      setError(`Couldn't put it back. ${message(err)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.missing}>
      <p className={styles.state}>
        This document's file is gone from the project's folder: something outside Kepler removed or
        renamed it. Kepler still has its text and history.
      </p>
      <div className={controls.row}>
        <button
          type="button"
          className={controls.secondary}
          disabled={busy}
          onClick={() => void putBack()}
        >
          Put the file back
        </button>
      </div>
      {error && (
        <p className={controls.error} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
