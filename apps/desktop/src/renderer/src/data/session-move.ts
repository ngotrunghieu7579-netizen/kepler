// Moving a session into a project. The host moves every memory taken from the session with it
// (the summary, and the others, archived ones too), so a move reads those memories first: the
// undo can then put each one back in its own project, not all in the session's old one, and the
// words in the toast can say how many more than the one on screen moved (UI-51).
import { rpc } from "../host";
import type { HostParams, HostResult } from "../rpc";

export interface SessionMove {
  /** The memories that changed project, the summary included. */
  movedIds: readonly string[];
  /** How many of them are not the summary: the "more" the person didn't ask for by name. */
  others: number;
  /** The session back where it was, and every memory taken from it back in its own project. */
  undo(): Promise<void>;
}

/**
 * Moves a session (null: About me). `move` is null when the memories couldn't be read first, or
 * nothing changed: there is nothing to undo exactly then, so no undo is offered.
 */
export async function moveSession(
  params: HostParams<"updateSession"> & { project: string | null },
): Promise<{ result: HostResult<"updateSession">; move: SessionMove | null }> {
  const { id } = params;
  let before: HostResult<"getSession"> | undefined;
  try {
    before = await rpc.call("getSession", { id });
  } catch {
    before = undefined;
  }
  const result = await rpc.call("updateSession", params);
  if (!before) return { result, move: null };

  const from = before.session.projectId;
  const to = result.session.projectId;
  // The summary follows its session whatever its own row says, and the host refuses to move it
  // alone, so only the other memories are put back one by one.
  const taken = before.memories.filter((m) => m.id !== before.summary?.id);
  const everyone = before.summary ? [before.summary, ...taken] : taken;
  const movedIds = everyone.filter((m) => m.projectId !== to).map((m) => m.id);
  if (from === to && movedIds.length === 0) return { result, move: null };

  return {
    result,
    move: {
      movedIds,
      others: movedIds.filter((memoryId) => memoryId !== before.summary?.id).length,
      undo: async () => {
        await rpc.call("updateSession", { id, project: from });
        let first: unknown;
        for (const m of taken) {
          if (m.projectId === from) continue;
          try {
            await rpc.call("updateMemory", { id: m.id, project: m.projectId });
          } catch (err) {
            first ??= err;
          }
        }
        if (first !== undefined) throw first;
      },
    },
  };
}

/** ", and 4 more from the same session": what the toast adds when more than asked moved. */
export const alsoMoved = (others: number) =>
  others > 0 ? `, and ${others} more from the same session` : "";
