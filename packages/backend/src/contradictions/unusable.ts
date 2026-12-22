// Replies that are the content's fault: retrying the same request would meet the same end, so the
// conflict and sorting jobs ask for less until they find the memory that causes it.
import type { AskResult } from "../ai/types.js";
import type { Db } from "../db/connection.js";
import { clearMeta, getMeta, setMeta } from "../db/meta.js";

type Task = "conflicts" | "sorting";

/** 'failed' and 'not_ready' say nothing about the content. */
export const unusable = (result: AskResult): boolean =>
  result.kind === "refused" || result.kind === "cut_off" || result.kind === "invalid";

/**
 * This many unusable replies with no usable one between them means the model or the request is
 * broken, not the memories.
 */
const BROKEN_AFTER = 24;
/** An old run of them says nothing about today. */
const FORGET_AFTER = 86_400_000;

/**
 * Counts one unusable reply. True while it can still be the content. When the run of them gets too
 * long, `takeBack` undoes what it wrote off, once. Call inside a writeTx.
 */
export function blameContent(db: Db, task: Task, takeBack: (since: string) => void): boolean {
  const stored = getMeta(db, `${task}_unusable`);
  let run = stored ? (JSON.parse(stored) as { n: number; since: string }) : undefined;
  if (!run || Date.now() - Date.parse(run.since) > FORGET_AFTER)
    run = { n: 0, since: new Date().toISOString() };
  run.n++;
  setMeta(db, `${task}_unusable`, JSON.stringify(run));
  if (run.n === BROKEN_AFTER + 1) takeBack(run.since);
  return run.n <= BROKEN_AFTER;
}

/**
 * True when one more unusable reply would call the model broken. Many bad memories side by side get
 * here too, so the job first sends a harmless sample through the same request: an answer to that
 * means the memories are the cause, and the count starts again.
 */
export function doubtful(db: Db, task: Task): boolean {
  const stored = getMeta(db, `${task}_unusable`);
  if (!stored) return false;
  const run = JSON.parse(stored) as { n: number; since: string };
  return run.n === BROKEN_AFTER && Date.now() - Date.parse(run.since) <= FORGET_AFTER;
}

/** A usable reply. Call inside a writeTx. */
export function usableReply(db: Db, task: Task): void {
  clearMeta(db, `${task}_unusable`);
}

/** The two halves of a list of two or more. */
export function halves<T>(list: T[]): [T[], T[]] {
  const middle = Math.ceil(list.length / 2);
  return [list.slice(0, middle), list.slice(middle)];
}
