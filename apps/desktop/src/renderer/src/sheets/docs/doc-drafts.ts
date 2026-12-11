// Text typed into a document that isn't saved yet, kept outside the editor so that no way of
// leaving it loses the text: a save refused because Claude changed the document, a failed save,
// a move or a rename while editing. Cleared only by a save that took the text, or by choosing
// to load the other version. Also the open editors, so a move can save them first.
import { isWithin } from "./tree-model";

export interface DocDraft {
  text: string;
  /** The version the text was written against: the next save names it, so nothing is overwritten. */
  base: number;
  baseContent: string;
}

const key = (project: string, path: string) => `${project}\n${path}`;
const drafts = new Map<string, DocDraft>();
const flushers = new Map<string, () => Promise<boolean>>();

export function getDocDraft(project: string, path: string): DocDraft | undefined {
  return drafts.get(key(project, path));
}

export function setDocDraft(project: string, path: string, draft: DocDraft): void {
  drafts.set(key(project, path), { ...draft });
}

export function clearDocDraft(project: string, path: string): void {
  drafts.delete(key(project, path));
}

/** A document (or a folder of them) moved: its unsaved text goes with it. */
export function moveDocDrafts(project: string, from: string, to: string): void {
  const prefix = `${project}\n`;
  for (const [k, draft] of [...drafts]) {
    if (!k.startsWith(prefix)) continue;
    const path = k.slice(prefix.length);
    if (!isWithin(path, from)) continue;
    drafts.delete(k);
    drafts.set(key(project, to + path.slice(from.length)), draft);
  }
}

/** An editor is open on this document; `flush` saves what is typed and says whether all of it is saved. */
export function registerDocEditor(
  project: string,
  path: string,
  flush: () => Promise<boolean>,
): () => void {
  const k = key(project, path);
  flushers.set(k, flush);
  return () => {
    if (flushers.get(k) === flush) flushers.delete(k);
  };
}

/**
 * Saves every open editor on `path` or inside it, before a move. Returns the paths that had an
 * editor open (they reopen in the editor at their new place).
 */
export async function flushDocEditors(project: string, path: string): Promise<string[]> {
  const prefix = `${project}\n`;
  const open = [...flushers].filter(
    ([k]) => k.startsWith(prefix) && isWithin(k.slice(prefix.length), path),
  );
  await Promise.all(open.map(([, flush]) => flush()));
  return open.map(([k]) => k.slice(prefix.length));
}

/** For tests: module state would leak from one test to the next. */
export function clearAllDocDrafts(): void {
  drafts.clear();
  flushers.clear();
}
