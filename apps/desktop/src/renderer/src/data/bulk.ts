// Changes to several memories (or sessions) at once: the List sheet's bulk bar, and Sessions'
// "Archive all". They call the host directly so the whole bulk is ONE undo entry (and one toast),
// not one per row: the single hooks in mutations.ts each push their own. The host reports every
// write as a change; while a bulk runs those are held and refresh the screen once at its end
// (holdLiveUpdates), and the run says how far it is (`progress`). UI-19, UI-20.
import type { MemoryListRow } from "@kepler/backend/protocol";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef, useState } from "react";
import { rpc } from "../host";
import { quoted } from "../panel/labels";
import { holdLiveUpdates } from "./queries";
import { alsoMoved, moveSession, type SessionMove } from "./session-move";
import { useUndo } from "./undo";

type Row = Pick<MemoryListRow, "id" | "title">;

/** What happened to a bulk: how many rows changed, how many didn't, and the first reason. */
export interface BulkResult {
  changed: number;
  failed: number;
  error?: string;
}

/** How far the running bulk is: `done` of `total` rows tried. */
export interface BulkProgress {
  done: number;
  total: number;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** "“Title”" for one memory, "3 memories" for several. */
const what = (rows: readonly Row[]) =>
  rows.length === 1 ? quoted(rows[0]?.title ?? "") : `${rows.length} memories`;

export interface BulkEntry<R> {
  /** The toast's words for the rows that changed. */
  label(done: readonly R[]): string;
  undoOne(row: R): Promise<unknown>;
}

/**
 * The bulk runner. `run` changes each row in turn, then pushes one undo entry for the rows that
 * changed. A second run while one is going does nothing (it says so: `changed` and `failed` 0,
 * `busy` true).
 */
export function useBulk() {
  const { push } = useUndo();
  const client = useQueryClient();
  const [progress, setProgress] = useState<BulkProgress | null>(null);
  const running = useRef(false);

  const run = useCallback(
    async <R>(
      rows: readonly R[],
      change: (row: R) => Promise<unknown>,
      entry?: BulkEntry<R>,
    ): Promise<BulkResult & { busy?: true }> => {
      if (running.current) return { changed: 0, failed: 0, busy: true };
      running.current = true;
      const release = holdLiveUpdates(client);
      const done: R[] = [];
      let failed = 0;
      let error: string | undefined;
      try {
        setProgress({ done: 0, total: rows.length });
        for (const [i, row] of rows.entries()) {
          try {
            await change(row);
            done.push(row);
          } catch (err) {
            failed += 1;
            error ??= message(err);
          }
          setProgress({ done: i + 1, total: rows.length });
        }
      } finally {
        running.current = false;
        setProgress(null);
        release();
      }
      if (entry && done.length > 0) {
        push({
          label: entry.label(done),
          undo: async () => {
            const hold = holdLiveUpdates(client);
            // Every one is tried; the first failure is reported once all have been.
            let first: unknown;
            try {
              // Last change first: a change that depended on an earlier one is undone before it.
              for (const row of [...done].reverse()) {
                try {
                  await entry.undoOne(row);
                } catch (err) {
                  first ??= err;
                }
              }
            } finally {
              hold();
            }
            if (first !== undefined) throw first;
          },
        });
      }
      return { changed: done.length, failed, error };
    },
    [client, push],
  );

  return { run, progress };
}

export interface BulkActions {
  /** Moves them into a project (null: About me). Memories already there are left alone. */
  move(
    rows: readonly MemoryListRow[],
    project: { id: string | null; name: string },
  ): Promise<BulkResult>;
  /** Pins or unpins them. Memories already that way are left alone. */
  setPinned(rows: readonly MemoryListRow[], pinned: boolean): Promise<BulkResult>;
  archive(rows: readonly Row[]): Promise<BulkResult>;
  restore(rows: readonly Row[]): Promise<BulkResult>;
  /** App only. Cannot be undone: nothing is pushed. */
  deleteForever(rows: readonly Row[]): Promise<BulkResult>;
  /** Folds `other` into `keep` (it is archived). Cannot be undone: nothing is pushed. */
  merge(keep: string, other: string): Promise<BulkResult>;
  /** How far the running bulk is, or null. */
  progress: BulkProgress | null;
}

export function useBulkMemories(): BulkActions {
  const { run, progress } = useBulk();
  const label = (text: string) => (done: readonly Row[]) =>
    text.replace("{what}", () => what(done));

  return {
    progress,
    move: (rows, project) => {
      // A session summary moves with its session, and the host moves the memories taken from the
      // session too (UI-51). What each such move did is kept, for the toast and for the undo.
      const sessionMoves = new Map<string, SessionMove>();
      const selected = new Set(rows.map((row) => row.id));
      const moveRow = async (row: MemoryListRow) => {
        if (row.kind !== "session_summary") {
          return rpc.call("updateMemory", { id: row.id, project: project.id });
        }
        if (!row.sessionId) {
          throw new Error("This summary isn't tied to a session, so it can't move.");
        }
        const { move } = await moveSession({ id: row.sessionId, project: project.id });
        if (move) sessionMoves.set(row.id, move);
      };
      const others = (done: readonly MemoryListRow[]) =>
        new Set(
          done
            .flatMap((row) => sessionMoves.get(row.id)?.movedIds ?? [])
            .filter((id) => !selected.has(id)),
        ).size;
      return run<MemoryListRow>(
        rows.filter((row) => row.projectId !== project.id),
        moveRow,
        {
          label: (done) =>
            `Moved ${what(done)} to ${project.id === null ? project.name : quoted(project.name)}${alsoMoved(others(done))}`,
          undoOne: async (row) => {
            if (row.kind !== "session_summary") {
              return rpc.call("updateMemory", { id: row.id, project: row.projectId });
            }
            // A summary that made no move of its own (its memories couldn't be read first) goes
            // back with its session as a whole.
            const move = sessionMoves.get(row.id);
            if (move) return move.undo();
            if (!row.sessionId) return undefined;
            return rpc.call("updateSession", { id: row.sessionId, project: row.projectId });
          },
        },
      );
    },
    setPinned: (rows, pinned) =>
      run<MemoryListRow>(
        rows.filter((row) => row.pinned !== pinned),
        (row) => rpc.call("updateMemory", { id: row.id, pinned }),
        {
          label: label(`${pinned ? "Pinned" : "Unpinned"} {what}`),
          undoOne: (row) => rpc.call("updateMemory", { id: row.id, pinned: row.pinned }),
        },
      ),
    archive: (rows) =>
      run(rows, (row) => rpc.call("archiveMemory", { id: row.id }), {
        label: label("Archived {what}"),
        undoOne: (row) => rpc.call("restoreMemory", { id: row.id }),
      }),
    restore: (rows) =>
      run(rows, (row) => rpc.call("restoreMemory", { id: row.id }), {
        label: label("Restored {what}"),
        undoOne: (row) => rpc.call("archiveMemory", { id: row.id }),
      }),
    deleteForever: (rows) => run(rows, (row) => rpc.call("deleteMemoryForever", { id: row.id })),
    merge: (keep, other) => run([other], () => rpc.call("mergeMemories", { keep, other })),
  };
}
