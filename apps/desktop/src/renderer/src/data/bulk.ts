// Changes to several memories at once, for the List sheet's bulk bar. They call the host
// directly so the whole bulk is ONE undo entry (and one toast), not one per memory: the single-
// memory hooks in mutations.ts each push their own. The host reports every write as a change,
// which refreshes the queries (queries.ts), so nothing here touches the cache.
import type { MemoryListRow } from "@kepler/backend/protocol";
import { rpc } from "../host";
import { quoted } from "../panel/labels";
import { useUndo } from "./undo";

type Row = Pick<MemoryListRow, "id" | "title">;

/** What happened to a bulk: how many memories changed, how many didn't, and the first reason. */
export interface BulkResult {
  changed: number;
  failed: number;
  error?: string;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** "“Title”" for one memory, "3 memories" for several. */
const what = (rows: readonly Row[]) =>
  rows.length === 1 ? quoted(rows[0]?.title ?? "") : `${rows.length} memories`;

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
}

export function useBulkMemories(): BulkActions {
  const { push } = useUndo();

  /** Runs `change` on each row in turn, then pushes one undo entry for the rows that changed. */
  async function run<R extends Row>(
    rows: readonly R[],
    change: (row: R) => Promise<unknown>,
    entry?: { label: string; undoOne: (row: R) => Promise<unknown> },
  ): Promise<BulkResult> {
    const done: R[] = [];
    let failed = 0;
    let error: string | undefined;
    for (const row of rows) {
      try {
        await change(row);
        done.push(row);
      } catch (err) {
        failed += 1;
        error ??= message(err);
      }
    }
    if (entry && done.length > 0) {
      push({
        label: entry.label.replace("{what}", () => what(done)),
        undo: async () => {
          // Every one is tried; the first failure is reported once all have been.
          let first: unknown;
          for (const row of done) {
            try {
              await entry.undoOne(row);
            } catch (err) {
              first ??= err;
            }
          }
          if (first !== undefined) throw first;
        },
      });
    }
    return { changed: done.length, failed, error };
  }

  return {
    move: (rows, project) =>
      run(
        rows.filter((row) => row.projectId !== project.id),
        (row) => rpc.call("updateMemory", { id: row.id, project: project.id }),
        {
          label: `Moved {what} to ${project.id === null ? project.name : quoted(project.name)}`,
          undoOne: (row) => rpc.call("updateMemory", { id: row.id, project: row.projectId }),
        },
      ),
    setPinned: (rows, pinned) =>
      run(
        rows.filter((row) => row.pinned !== pinned),
        (row) => rpc.call("updateMemory", { id: row.id, pinned }),
        {
          label: `${pinned ? "Pinned" : "Unpinned"} {what}`,
          undoOne: (row) => rpc.call("updateMemory", { id: row.id, pinned: row.pinned }),
        },
      ),
    archive: (rows) =>
      run(rows, (row) => rpc.call("archiveMemory", { id: row.id }), {
        label: "Archived {what}",
        undoOne: (row) => rpc.call("restoreMemory", { id: row.id }),
      }),
    restore: (rows) =>
      run(rows, (row) => rpc.call("restoreMemory", { id: row.id }), {
        label: "Restored {what}",
        undoOne: (row) => rpc.call("archiveMemory", { id: row.id }),
      }),
    deleteForever: (rows) => run(rows, (row) => rpc.call("deleteMemoryForever", { id: row.id })),
    merge: (keep, other) =>
      run([{ id: other, title: "" }], () => rpc.call("mergeMemories", { keep, other })),
  };
}
