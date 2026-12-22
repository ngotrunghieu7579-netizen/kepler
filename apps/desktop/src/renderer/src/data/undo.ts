// The undo stack. Each app mutation pushes the call that reverses it; Ctrl+Z and the toast's
// Undo button run the newest one. The stack belongs to the QueryClient, so every component in
// the window shares it and each test has its own.
import type { QueryClient } from "@tanstack/react-query";
import { useQueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";

export interface UndoEntry {
  /** What the toast says it will undo, e.g. "Archived “Title”". */
  label: string;
  /** Calls the host directly. It must not push: undoing is not itself undoable. */
  undo: () => Promise<void>;
  /** The place it was made shows its own Undo, so no toast does. Ctrl+Z still reaches it. */
  quiet?: boolean;
}

export interface UndoApi {
  push(entry: UndoEntry): void;
  /** Runs the newest entry. It leaves the stack first, so a failure is not retried by the next press. */
  undoLast(): Promise<void>;
  /** Undoes this entry, wherever it is on the stack: an Undo shown in place. */
  undoEntry(entry: UndoEntry): Promise<void>;
  /** The newest entry's label, or null when there is nothing to undo. */
  lastLabel: string | null;
  /** Why the last undo failed, until the next push or undo. */
  error: string | null;
  /** How many entries were ever pushed: a new push changes it, an undo doesn't (the toast shows on push). */
  pushes: number;
  /** The label of the last undo that worked, so the toast can say what was undone. */
  undoneLabel: string | null;
  /** How many undos ever worked: each one changes it, even two with the same label. */
  undos: number;
  /** Says something with no Undo: a change that can't be undone, text kept but not saved. */
  notify(text: string): void;
  /** The last thing said with `notify`, and how many were said (each one shows, even a repeat). */
  notice: string | null;
  notices: number;
}

const MAX_ENTRIES = 30;

interface Snapshot {
  lastLabel: string | null;
  error: string | null;
  pushes: number;
  undoneLabel: string | null;
  undos: number;
  notice: string | null;
  notices: number;
}

class UndoStore {
  private entries: UndoEntry[] = [];
  private snapshot: Snapshot = {
    lastLabel: null,
    error: null,
    pushes: 0,
    undoneLabel: null,
    undos: 0,
    notice: null,
    notices: 0,
  };
  private pushes = 0;
  private notice: string | null = null;
  private notices = 0;
  private undos = 0;
  private undoneLabel: string | null = null;
  private listeners = new Set<() => void>();

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): Snapshot => this.snapshot;

  push = (entry: UndoEntry): void => {
    this.entries.push(entry);
    if (this.entries.length > MAX_ENTRIES) this.entries.shift();
    if (!entry.quiet) this.pushes += 1;
    this.publish(null);
  };

  notify = (text: string): void => {
    this.notice = text;
    this.notices += 1;
    this.publish(this.snapshot.error);
  };

  undoLast = async (): Promise<void> => {
    const entry = this.entries.at(-1);
    if (entry) await this.undoEntry(entry);
  };

  undoEntry = async (entry: UndoEntry): Promise<void> => {
    const at = this.entries.indexOf(entry);
    if (at < 0) return;
    this.entries.splice(at, 1);
    this.publish(null);
    try {
      await entry.undo();
    } catch (error) {
      this.publish(error instanceof Error ? error.message : String(error));
      return;
    }
    // Only once it worked: a failure says "Couldn't undo it" instead.
    this.undos += 1;
    this.undoneLabel = entry.label;
    this.publish(null);
  };

  private publish(error: string | null): void {
    this.snapshot = {
      lastLabel: this.entries.at(-1)?.label ?? null,
      error,
      pushes: this.pushes,
      undoneLabel: this.undoneLabel,
      undos: this.undos,
      notice: this.notice,
      notices: this.notices,
    };
    for (const listener of this.listeners) listener();
  }
}

const stores = new WeakMap<QueryClient, UndoStore>();

function storeFor(client: QueryClient): UndoStore {
  let store = stores.get(client);
  if (!store) {
    store = new UndoStore();
    stores.set(client, store);
  }
  return store;
}

export function useUndo(): UndoApi {
  const store = storeFor(useQueryClient());
  const { lastLabel, error, pushes, undoneLabel, undos, notice, notices } = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
  );
  return {
    push: store.push,
    undoLast: store.undoLast,
    undoEntry: store.undoEntry,
    notify: store.notify,
    notice,
    notices,
    lastLabel,
    error,
    pushes,
    undoneLabel,
    undos,
  };
}
