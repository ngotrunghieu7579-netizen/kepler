// What the memory browser does to several memories at once: the bulk bar's actions, the two
// questions it asks first (Merge, Delete forever) and the line that says what went wrong. Each
// bulk is ONE undo entry (data/bulk.ts).

import type { MemoryListRow, ProjectSummary } from "@kepler/backend/protocol";
import { type ReactNode, useRef, useState } from "react";
import { ConfirmDialog } from "../components/ConfirmDialog";
import controls from "../components/controls.module.css";
import { type BulkResult, useBulkMemories } from "../data/bulk";
import { platformWords } from "../data/platform";
import { quoted } from "../panel/labels";
import { useAppState } from "../state/app-state";
import { ABOUT_ME, BulkBar } from "./BulkBar";
import styles from "./MemoryBrowser.module.css";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** What is asked before something that can't be taken back. */
type Question =
  | { type: "merge"; pair: [MemoryListRow, MemoryListRow]; keep: string }
  | { type: "delete"; rows: MemoryListRow[] };

interface Options {
  /** The ticked memories that are in view: only what is shown is ever changed. */
  chosen: readonly MemoryListRow[];
  /** The Archived place offers Restore and Delete forever instead of the rest. */
  archived: boolean;
  projects: readonly ProjectSummary[];
  /** Unticks everything once a bulk has changed something. */
  clear(): void;
}

export function useBulkWork({ chosen, archived, projects, clear }: Options) {
  const [{ selectedMemoryId }, dispatch] = useAppState();
  const bulk = useBulkMemories();
  const [busy, setBusy] = useState(false);
  // Set at once, before the state shows it: a second click in the same frame starts nothing.
  const acting = useRef(false);
  /** What the running bulk is doing, for its "n of N" line: "Archiving", "Moving". */
  const [doing, setDoing] = useState("Working on");
  const [feedback, setFeedback] = useState<{ text: string; failed: boolean } | null>(null);
  const [question, setQuestion] = useState<Question | null>(null);
  const [questionError, setQuestionError] = useState<string | null>(null);

  const askDelete = (rows: MemoryListRow[]) => {
    setQuestionError(null);
    setQuestion({ type: "delete", rows });
  };

  /** Runs a bulk; what it couldn't do is said once, in the sheet. One at a time (UI-20). */
  const act = async (
    run: () => Promise<BulkResult>,
    failed: string,
    unchanged = "",
    doing = "Working on",
  ) => {
    if (acting.current) return;
    acting.current = true;
    setBusy(true);
    setDoing(doing);
    setFeedback(null);
    let result: BulkResult;
    try {
      result = await run();
    } catch (error) {
      result = { changed: 0, failed: 1, error: message(error) };
    }
    acting.current = false;
    setBusy(false);
    if (result.failed > 0) {
      setFeedback({ text: `${failed} ${result.error ?? ""}`.trim(), failed: true });
    } else if (result.changed === 0 && unchanged) {
      setFeedback({ text: unchanged, failed: false });
    }
    if (result.changed > 0) clear();
  };

  const moveTo = (value: string) => {
    const target =
      value === ABOUT_ME
        ? { id: null, name: "About me" }
        : { id: value, name: projects.find((p) => p.id === value)?.name ?? "that project" };
    void act(
      () => bulk.move(chosen, target),
      "Couldn't move them all.",
      `Already in ${target.id === null ? target.name : quoted(target.name)}.`,
      "Moving",
    );
  };

  const startMerge = () => {
    const [a, b] = chosen;
    if (chosen.length !== 2 || !a || !b) return;
    // The more recently changed one is kept unless you say otherwise.
    setQuestionError(null);
    setQuestion({ type: "merge", pair: [a, b], keep: a.updatedAt >= b.updatedAt ? a.id : b.id });
  };

  const answer = async (question: Question | null) => {
    if (!question) return;
    setBusy(true);
    setQuestionError(null);
    try {
      if (question.type === "merge") {
        const kept = question.pair.find((row) => row.id === question.keep);
        const other = question.pair.find((row) => row.id !== question.keep);
        if (!kept || !other) return;
        const result = await bulk.merge(kept.id, other.id);
        if (result.failed > 0) throw new Error(result.error);
        setFeedback({
          text: `Merged ${quoted(other.title)} into ${quoted(kept.title)}. It's in Archived.`,
          failed: false,
        });
      } else {
        const doomed = question.rows;
        const result = await bulk.deleteForever(doomed);
        if (result.failed > 0) {
          setFeedback({
            text: `Couldn't delete ${result.failed} of ${doomed.length}. ${result.error ?? ""}`.trim(),
            failed: true,
          });
        } else {
          const what =
            doomed.length === 1 ? quoted(doomed[0]?.title ?? "") : `${doomed.length} memories`;
          setFeedback({ text: `Deleted ${what} forever.`, failed: false });
        }
        // The reading panel must not stay open on a memory that is gone.
        if (selectedMemoryId && doomed.some((row) => row.id === selectedMemoryId)) {
          dispatch({ type: "selectMemory", id: null });
        }
      }
      clear();
      setQuestion(null);
    } catch (error) {
      setQuestionError(`Couldn't do it. ${message(error)}`);
    } finally {
      setBusy(false);
    }
  };

  const restore = (rows: readonly MemoryListRow[]) =>
    void act(() => bulk.restore(rows), "Couldn't restore them all.", "", "Restoring");

  const bar: ReactNode = (
    <BulkBar
      chosen={chosen}
      archived={archived}
      busy={busy}
      projects={projects}
      onMove={moveTo}
      onPin={(pinned) =>
        void act(
          () => bulk.setPinned(chosen, pinned),
          "Couldn't change them all.",
          "",
          pinned ? "Pinning" : "Unpinning",
        )
      }
      onArchive={() =>
        void act(() => bulk.archive(chosen), "Couldn't archive them all.", "", "Archiving")
      }
      onMerge={startMerge}
      onRestore={() => restore(chosen)}
      onDelete={() => askDelete([...chosen])}
      onClear={clear}
    />
  );

  // A long bulk says how far it is; the list refreshes once, when it ends (data/bulk.ts).
  const progress = bulk.progress;
  const note: ReactNode =
    progress && progress.total > 1 ? (
      <p className={`${controls.error} ${styles.feedback}`} role="status">
        {`${doing} ${progress.done.toLocaleString()} of ${progress.total.toLocaleString()}…`}
      </p>
    ) : (
      feedback && (
        <p
          className={`${controls.error} ${styles.feedback}`}
          role={feedback.failed ? "alert" : "status"}
        >
          {feedback.text}
        </p>
      )
    );

  const dialogs: ReactNode = (
    <>
      {question?.type === "delete" && (
        <ConfirmDialog
          title={
            question.rows.length === 1
              ? `Delete ${quoted(question.rows[0]?.title ?? "")} forever?`
              : `Delete ${question.rows.length.toLocaleString()} memories forever?`
          }
          destructive
          confirmLabel="Delete forever"
          busy={busy}
          error={questionError}
          onCancel={() => setQuestion(null)}
          onConfirm={() => void answer(question)}
        >
          <p>
            {question.rows.length === 1
              ? `It and all its versions are removed from ${platformWords().machine}. This can't be undone.`
              : `They and all their versions are removed from ${platformWords().machine}. This can't be undone.`}
          </p>
        </ConfirmDialog>
      )}
      {question?.type === "merge" && (
        <ConfirmDialog
          title="Merge these two memories?"
          confirmLabel="Merge"
          busy={busy}
          error={questionError}
          onCancel={() => setQuestion(null)}
          onConfirm={() => void answer(question)}
          alternatives={question.pair.map((row) => ({
            label: `Keep ${quoted(row.title)}`,
            run: () => void answer({ ...question, keep: row.id }),
          }))}
        >
          <p>Choose the one that stays. The other is archived and marked as replaced by it.</p>
          <div className={controls.row}>
            {question.pair.map((row) => (
              <button
                key={row.id}
                type="button"
                className={`${controls.button} ${styles.toggle} ${styles.namesMemory}`}
                title={`Keep ${quoted(row.title)}`}
                aria-pressed={question.keep === row.id}
                onClick={() => setQuestion({ ...question, keep: row.id })}
              >
                {`Keep ${quoted(row.title)}`}
              </button>
            ))}
          </div>
          <p>Its links move to the one you keep. Both histories stay.</p>
        </ConfirmDialog>
      )}
    </>
  );

  return { bar, note, dialogs, askDelete, restore, busy };
}
