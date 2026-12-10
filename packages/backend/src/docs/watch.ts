// Watches the projects folder for files changed outside Kepler. No zod, no ops: it only says
// which project's folder changed, and the host re-indexes it.
import { type FSWatcher, mkdirSync, watch } from "node:fs";
import { join } from "node:path";

export interface DocWatchOptions {
  /** A project folder (its slug) changed; `null` when the system didn't say which. */
  onChange: (slug: string | null) => void;
  onError: (error: Error) => void;
  /** Events for one project within this long are reported once. An editor's save is several events. */
  debounceMs?: number;
}

export const DOC_WATCH_DEBOUNCE_MS = 400;

/**
 * The project folder a watch event belongs to, or undefined for one to ignore: a name that
 * starts with a dot anywhere in the path (`.recycle`, the temporary file of an atomic write).
 */
export function slugOfEvent(filename: string): string | undefined {
  const parts = filename.split(/[\\/]/).filter(Boolean);
  if (parts.length === 0 || parts.some((part) => part.startsWith("."))) return undefined;
  return parts[0];
}

/**
 * Starts watching `<dataDir>/projects`, creating it if needed. Never throws: a watch that can't
 * start, or fails later, goes to `onError`, and the scans at start and on listing still run.
 * Returns a function that stops it.
 */
export function watchDocs(dataDir: string, options: DocWatchOptions): () => void {
  const { onChange, onError, debounceMs = DOC_WATCH_DEBOUNCE_MS } = options;
  const timers = new Map<string | null, ReturnType<typeof setTimeout>>();
  const schedule = (slug: string | null) => {
    clearTimeout(timers.get(slug));
    timers.set(
      slug,
      setTimeout(() => {
        timers.delete(slug);
        try {
          onChange(slug);
        } catch (error) {
          onError(error as Error);
        }
      }, debounceMs),
    );
  };

  let watcher: FSWatcher | undefined;
  try {
    const root = join(dataDir, "projects");
    mkdirSync(root, { recursive: true });
    watcher = watch(root, { recursive: true, persistent: false }, (_event, filename) => {
      if (filename === null) return schedule(null);
      const slug = slugOfEvent(String(filename));
      if (slug !== undefined) schedule(slug);
    });
    watcher.on("error", (error) => onError(error));
  } catch (error) {
    onError(error as Error);
  }

  return () => {
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    watcher?.close();
  };
}
