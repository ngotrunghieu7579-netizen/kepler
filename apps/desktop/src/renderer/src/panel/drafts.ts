// Unsaved text in the reading panel. Kept in the renderer's memory, outside React and outside
// the query cache, so neither the panel closing nor the back end restarting (a new port, every
// query fetched again) loses it. Cleared only by a save that worked or a discard the user chose.
import type { Memory, MemoryVersion } from "@kepler/backend/protocol";

export interface Draft {
  title: string;
  body: string;
  /** The memory's `updatedAt` when editing began: the save sends it as `expected_updated_at`. */
  baseUpdatedAt?: string;
  /** The "why" for the version: optional for better wording, needed when the answer changed. */
  reason?: string;
  /** An edit's kind of change; better wording (a revision) when not chosen. */
  change?: MemoryVersion["change"];
  /** A new memory's own fields. */
  kind?: Memory["kind"];
  project?: string | null;
  pinned?: boolean;
}

/** Keyed by memory id, or "new" for the new memory. */
const drafts = new Map<string, Draft>();

export function saveDraft(id: string, draft: Draft): void {
  drafts.set(id, { ...draft });
}

export function loadDraft(id: string): Draft | undefined {
  const draft = drafts.get(id);
  return draft ? { ...draft } : undefined;
}

export function clearDraft(id: string): void {
  drafts.delete(id);
}

/** For tests: the map is module state and would leak from one test to the next. */
export function clearAllDrafts(): void {
  drafts.clear();
}
