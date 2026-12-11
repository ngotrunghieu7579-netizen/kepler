import type { DocCurrent, DocView } from "@kepler/backend/protocol";
import { type KeyboardEvent, useCallback, useEffect, useRef, useState } from "react";
import controls from "../../components/controls.module.css";
import { isDocChangedElsewhere } from "../../data/mutations";
import { useUndo } from "../../data/undo";
import { rpc } from "../../host";
import { formatMoment } from "../../panel/labels";
import styles from "./DocEditor.module.css";
import { clearDocDraft, getDocDraft, registerDocEditor, setDocDraft } from "./doc-drafts";
import { DOC_WHO } from "./labels";
import { baseName, withoutMd } from "./tree-model";

/** A pause in typing this long saves. Each save is a version in the document's history. */
export const AUTOSAVE_MS = 1500;

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

type Status = "saved" | "unsaved" | "saving";

/**
 * The document as Markdown text, saved by itself while you type. What is typed here is the
 * truth while editing: a refreshed copy from the back end never replaces unsaved text. Every
 * save names the version it started from, so a change made meanwhile by Claude or another
 * program is not overwritten: saving stops and the editor asks which text to keep.
 */
export function DocEditor({
  project,
  doc,
  onDone,
}: {
  project: string;
  /** The document as the back end has it now; it may be newer than what editing began from. */
  doc: DocView;
  onDone(): void;
}) {
  const { path } = doc;
  // Text left unsaved here before (the editor was left, the document moved) comes back as it was,
  // against the version it was written on.
  const [kept] = useState(() => getDocDraft(project, path));
  const [text, setText] = useState(kept?.text ?? doc.content);
  const [status, setStatus] = useState<Status>(kept ? "unsaved" : "saved");
  const [error, setError] = useState<string | null>(null);
  /** Set when a save was refused: what the document is now (null: it is gone). */
  const [conflict, setConflict] = useState<{ current: DocCurrent | null } | null>(null);
  const latest = useRef(text);
  const base = useRef(
    kept
      ? { version: kept.base, content: kept.baseContent }
      : { version: doc.version, content: doc.content },
  );
  const inFlight = useRef<Promise<boolean> | null>(null);
  const stopped = useRef(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const { notify } = useUndo();

  /** Keeps what is typed outside the editor until a save takes it (doc-drafts). */
  const keep = useCallback(() => {
    if (latest.current === base.current.content) clearDocDraft(project, path);
    else
      setDocDraft(project, path, {
        text: latest.current,
        base: base.current.version,
        baseContent: base.current.content,
      });
  }, [project, path]);

  useEffect(() => {
    const area = field.current;
    area?.focus();
    area?.setSelectionRange(0, 0);
  }, []);

  /** Saves what is typed, after any save already on its way. True when nothing is left unsaved. */
  const save = useCallback(
    (expected?: number): Promise<boolean> => {
      const run = async (): Promise<boolean> => {
        if (inFlight.current) await inFlight.current;
        const content = latest.current;
        if (content === base.current.content && expected === undefined) return true;
        setStatus("saving");
        try {
          const result = await rpc.call("writeDoc", {
            project,
            path,
            content,
            expected_version: expected ?? base.current.version,
          });
          base.current = { version: result.version, content };
          keep();
          stopped.current = false;
          setError(null);
          setConflict(null);
          setStatus(latest.current === content ? "saved" : "unsaved");
          return latest.current === content;
        } catch (err) {
          stopped.current = true;
          setStatus("unsaved");
          if (isDocChangedElsewhere(err)) setConflict({ current: err.details.current });
          else setError(`Couldn't save. ${message(err)}`);
          return false;
        }
      };
      const done = run().finally(() => {
        if (inFlight.current === done) inFlight.current = null;
      });
      inFlight.current = done;
      return done;
    },
    [project, path, keep],
  );

  // Save after a pause in typing, unless a refused or failed save is waiting for an answer.
  useEffect(() => {
    if (text === base.current.content || stopped.current) return;
    const timer = setTimeout(() => void save(), AUTOSAVE_MS);
    return () => clearTimeout(timer);
  }, [text, save]);

  // A move or rename of this document saves what is typed first (DocumentsPage).
  useEffect(() => registerDocEditor(project, path, () => save()), [project, path, save]);

  // Leaving the editor any other way than Done still saves what was typed. What can't be saved
  // stays in doc-drafts, and opening the document again brings it back; the toast says so.
  useEffect(
    () => () => {
      const left = (saved: boolean) => {
        // Moved with the document: it is still being edited, at its new place.
        if (saved || !getDocDraft(project, path)) return;
        notify(
          `Your changes to ${withoutMd(baseName(path))} aren't saved yet. They're kept: open the document to finish.`,
        );
      };
      if (stopped.current) left(false);
      else void save().then(left);
    },
    [save, project, path, notify],
  );

  // Someone else's newer version, while nothing here is unsaved: show it.
  useEffect(() => {
    if (doc.version <= base.current.version) return;
    if (latest.current !== base.current.content || inFlight.current) return;
    base.current = { version: doc.version, content: doc.content };
    latest.current = doc.content;
    setText(doc.content);
  }, [doc.version, doc.content]);

  const change = (next: string) => {
    latest.current = next;
    keep();
    setText(next);
    setStatus(next === base.current.content ? "saved" : "unsaved");
    if (error) {
      // A failed save (not a refused one) is tried again as the typing goes on.
      stopped.current = false;
      setError(null);
    }
  };

  const finish = async () => {
    if (stopped.current && conflict) return; // the question comes first
    if (await save()) onDone();
  };

  /** The version the document is at now, re-indexed; 0 when it is gone. */
  const currentVersion = async (): Promise<DocView | null> => {
    try {
      return await rpc.call("readDoc", { project, path });
    } catch {
      return null;
    }
  };

  const keepMine = async () => {
    const now = await currentVersion();
    await save(now?.version ?? 0);
  };

  const loadTheirs = async () => {
    const now = await currentVersion();
    if (!now) return onDone();
    base.current = { version: now.version, content: now.content };
    latest.current = now.content;
    clearDocDraft(project, path);
    stopped.current = false;
    setText(now.content);
    setConflict(null);
    setStatus("saved");
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      // Esc ends the edit; it is not also the window's Esc.
      event.stopPropagation();
      void finish();
    }
  };

  const said = { saved: "Saved", unsaved: "Not saved yet", saving: "Saving…" }[status];

  return (
    <div className={styles.editor}>
      {kept && !conflict && status !== "saved" && (
        <p className={styles.conflictHelp} role="status">
          Your unsaved changes from before are back. They save as you go on typing.
        </p>
      )}
      {conflict && (
        <div className={styles.conflict} role="alert">
          <p className={styles.conflictText}>
            {conflict.current
              ? `${DOC_WHO[conflict.current.changedBy]} changed this document at ${formatMoment(conflict.current.changedAt)}, after you started editing. Nothing of yours was saved over it.`
              : "This document was deleted while you were editing. Your text is still here."}
          </p>
          <div className={controls.row}>
            <button type="button" className={controls.secondary} onClick={() => void keepMine()}>
              Save my text
            </button>
            {conflict.current && (
              <button type="button" className={controls.button} onClick={() => void loadTheirs()}>
                Drop my text and load theirs
              </button>
            )}
          </div>
          <p className={styles.conflictHelp}>
            Either way both texts stay in the history, except the one you drop.
          </p>
        </div>
      )}
      <textarea
        ref={field}
        className={styles.text}
        aria-label={`Markdown of ${path}`}
        spellCheck
        value={text}
        onChange={(event) => change(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <div className={styles.foot}>
        <span className={styles.status} role="status">
          {said}
        </span>
        {error && (
          <span className={controls.error} role="alert">
            {error}
          </span>
        )}
        <button type="button" className={controls.primary} onClick={() => void finish()}>
          Done
        </button>
      </div>
    </div>
  );
}
